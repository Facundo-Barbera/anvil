// Runs inside the container, with Playwright next to it. It gets a clone and a folder for the pictures.
export const CAPTURE_SCRIPT = String.raw`
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chromium } from "playwright";

const [repository, folder] = process.argv.slice(2);
const { before, after, routes, setup, start, url, sizes, highlights } = JSON.parse(readFileSync("options.json", "utf8"));
const START_LIMIT = 5 * 60_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const answers = () => fetch(url, { redirect: "manual" }).then(() => true, () => false);
const slug = (route) => route.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "") || "home";

async function photograph(browser, label, commit) {
  const checkout = "/tmp/" + label;
  mkdirSync(checkout, { recursive: true });
  execFileSync("bash", ["-c", 'set -o pipefail; git -C "$1" archive "$2" | tar -x -C "$3"', "-", repository, commit, checkout]);
  console.log("Preparing " + label + " " + commit);
  execFileSync("bash", ["-c", setup], { cwd: checkout, stdio: ["ignore", "ignore", "inherit"] });

  if (await answers()) throw new Error(url + " already answers before the app started");
  const app = spawn("bash", ["-c", start], { cwd: checkout, detached: true, stdio: ["ignore", "ignore", "inherit"] });
  let ended = null;
  const over = new Promise((resolve) => app.once("exit", (code) => resolve((ended = code ?? "a signal"))));
  try {
    for (const from = Date.now(); !(await answers()); await pause(1000)) {
      if (ended !== null) throw new Error("The app of " + label + " ended with " + ended);
      if (Date.now() - from > START_LIMIT) throw new Error("The app of " + label + " did not answer at " + url);
    }
    const shots = {};
    for (const route of routes) {
      for (const { name, width, height } of sizes) {
        const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", colorScheme: "light", timezoneId: "UTC", locale: "en-US" });
        const page = await context.newPage();
        await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
        const response = await page.goto(new URL(route, url).href, { waitUntil: "load", timeout: 180_000 });
        await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
        await page.addStyleTag({ content: "nextjs-portal{display:none!important}*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}" });
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const found = !response || response.status() < 400;
        shots[slug(route) + "-" + name] = {
          route, width, height,
          picture: found ? (await page.screenshot({ fullPage: true })).toString("base64") : null,
          status: response?.status() ?? null,
        };
        await context.close();
      }
    }
    return shots;
  } finally {
    try {
      process.kill(-app.pid, "SIGKILL");
    } catch {}
    await over;
    for (let look = 0; look < 30 && (await answers()); look++) await pause(500);
  }
}

// Draws BEFORE above AFTER in one picture, with a numbered dashed border around each area that differs.
async function draw({ before, after, title, highlights }) {
  const CELL = 8;
  const load = async (data) => {
    if (!data) return null;
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    return image;
  };
  const [old, now] = [await load(before.picture), await load(after.picture)];
  const width = Math.max(old?.width ?? 0, now?.width ?? 0, 360);
  const height = Math.max(old?.height ?? 0, now?.height ?? 0);
  const pixels = (image) => {
    const canvas = document.createElement("canvas");
    Object.assign(canvas, { width, height });
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (image) context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, width, height).data;
  };

  const boxes = [];
  let changed = 0;
  if (old && now) {
    const [a, b] = [pixels(old), pixels(now)];
    const [columns, rows] = [Math.ceil(width / CELL), Math.ceil(height / CELL)];
    const marked = new Uint8Array(columns * rows);
    for (let i = 0; i < a.length; i += 4) {
      const distance = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]);
      if (distance <= 24) continue;
      changed += 1;
      const pixel = i / 4;
      marked[Math.floor(Math.floor(pixel / width) / CELL) * columns + Math.floor((pixel % width) / CELL)] = 1;
    }
    const REACH = 3;
    for (let first = 0; first < marked.length; first++) {
      if (marked[first] !== 1) continue;
      const box = { left: columns, top: rows, right: 0, bottom: 0 };
      const open = [first];
      marked[first] = 2;
      while (open.length) {
        const cell = open.pop();
        const [x, y] = [cell % columns, Math.floor(cell / columns)];
        Object.assign(box, { left: Math.min(box.left, x), top: Math.min(box.top, y), right: Math.max(box.right, x), bottom: Math.max(box.bottom, y) });
        for (let v = Math.max(0, y - REACH); v <= Math.min(rows - 1, y + REACH); v++) {
          for (let u = Math.max(0, x - REACH); u <= Math.min(columns - 1, x + REACH); u++) {
            const near = v * columns + u;
            if (marked[near] === 1) {
              marked[near] = 2;
              open.push(near);
            }
          }
        }
      }
      boxes.push({ x: box.left * CELL, y: box.top * CELL, width: (box.right - box.left + 1) * CELL, height: (box.bottom - box.top + 1) * CELL });
    }
  }

  const [MARGIN, HEADER] = [24, 56];
  const heights = [old?.height ?? 120, now?.height ?? 120];
  const canvas = document.createElement("canvas");
  canvas.width = width + MARGIN * 2;
  canvas.height = heights[0] + heights[1] + HEADER * 2 + MARGIN * 2;
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  let top = 0;
  for (const [label, image, shot, space] of [["BEFORE", old, before, heights[0]], ["AFTER", now, after, heights[1]]]) {
    context.fillStyle = "#111111";
    context.font = "bold 16px sans-serif";
    context.fillText(label, MARGIN, top + 24);
    context.font = "13px sans-serif";
    context.fillText(title, MARGIN, top + 44);
    top += HEADER;
    if (image) context.drawImage(image, MARGIN, top);
    else context.fillText("This page did not exist: it answered " + shot.status, MARGIN, top + 40);
    context.strokeStyle = "#767676";
    context.setLineDash([]);
    context.lineWidth = 1;
    context.strokeRect(MARGIN - 0.5, top - 0.5, (image?.width ?? width) + 1, space + 1);
    if (highlights) {
      boxes.forEach((box, index) => {
        if (!image || box.y >= image.height) return;
        const [x, y] = [MARGIN + box.x - 3, top + box.y - 3];
        for (const [color, line] of [["#ffffff", 5], ["#b00020", 2]]) {
          context.strokeStyle = color;
          context.lineWidth = line;
          context.setLineDash(color === "#ffffff" ? [] : [7, 4]);
          context.strokeRect(x, y, box.width + 6, Math.min(box.height, image.height - box.y) + 6);
        }
        const text = String(index + 1);
        context.font = "bold 13px sans-serif";
        const wide = context.measureText(text).width + 10;
        const beside = Math.min(x + box.width + 6, canvas.width - wide);
        context.fillStyle = "#b00020";
        context.fillRect(beside, y, wide, 18);
        context.fillStyle = "#ffffff";
        context.fillText(text, beside + 5, y + 13);
      });
    }
    top += space + MARGIN;
  }
  return { picture: canvas.toDataURL("image/png").split(",")[1], areas: boxes.length, changed };
}

const browser = await chromium.launch();
const shots = { before: await photograph(browser, "before", before), after: await photograph(browser, "after", after) };
const page = await browser.newPage();
const summary = [];
for (const name of Object.keys(shots.after)) {
  const [old, now] = [shots.before[name], shots.after[name]];
  const { picture, areas, changed } = await page.evaluate(draw, {
    before: old, after: now, highlights, title: now.route + ", " + now.width + " x " + now.height,
  });
  for (const [label, data] of [["before", old.picture], ["after", now.picture], ["compared", picture]]) {
    if (data) writeFileSync(folder + "/" + name + "-" + label + ".png", Buffer.from(data, "base64"));
  }
  summary.push({ name, route: now.route, width: now.width, height: now.height, areas, changed_pixels: changed, new_page: !old.picture });
}
await browser.close();
writeFileSync(folder + "/summary.json", JSON.stringify({ before, after, pictures: summary }, null, 2) + "\n");

const text = (value) => String(value).replace(/[&<>"]/g, (sign) => "&#" + sign.charCodeAt(0) + ";");
writeFileSync(folder + "/index.html", "<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Before and after</title>"
  + "<style>body{font:16px/1.5 sans-serif;margin:2rem auto;max-width:96rem;padding:0 1rem}img{max-width:100%;border:1px solid #767676}</style><h1>Before and after</h1><p>" + text(before) + " and " + text(after) + "</p>"
  + summary.map(({ name, route, width, height, areas, new_page: added }) => "<h2>" + text(route) + ", " + width + " x " + height + "</h2><p>"
    + (added ? "This page is new." : areas ? areas + " areas differ." : "Nothing differs.") + "</p><img alt='" + text(route) + " before and after' src='data:image/png;base64,"
    + readFileSync(folder + "/" + name + "-compared.png").toString("base64") + "'>").join("") + "</html>");
console.log(JSON.stringify(summary));
`;
