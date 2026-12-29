import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright-core";

const PICTURE_LIMIT = 30 * 1024 * 1024;

const { port, readyPath, waitSeconds, routes, sizes, fullPage } = JSON.parse(await text(process.stdin));
const origin = `http://localhost:${port}`;

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const log = (line) => process.stderr.write(`${new Date().toISOString()} ${line}\n`);

async function untilReady() {
  const deadline = Date.now() + waitSeconds * 1000;
  let last = "no answer";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(origin + readyPath, { redirect: "manual", signal: AbortSignal.timeout(5000) });
      await response.body?.cancel();
      if (response.status < 500) return;
      last = `status ${response.status}`;
    } catch (error) {
      last = error.cause?.code ?? error.name;
    }
    await sleep(500);
  }
  throw new Error(`The app was not ready after ${waitSeconds} seconds: ${last}`);
}

async function photograph(context, route, size) {
  const page = await context.newPage();
  const label = `${route} ${size.name}`;
  page.on("console", (message) => log(`${label} console ${message.type()}: ${message.text()}`));
  page.on("pageerror", (error) => log(`${label} error: ${error.message}`));
  page.on("requestfailed", (request) => log(`${label} failed: ${request.url()} ${request.failure()?.errorText}`));
  page.on("response", (response) => {
    if (response.status() >= 400) log(`${label} status ${response.status()}: ${response.url()}`);
  });

  try {
    const response = await page.goto(origin + route, { waitUntil: "load", timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    const picture = await page.screenshot({ fullPage, animations: "disabled", caret: "hide" });
    if (picture.length > PICTURE_LIMIT) throw new Error("the picture is too large");
    const status = response?.status() ?? null;
    send({ route, size: size.name, status, url: page.url(), data: picture.toString("base64") });
    log(`${label} photographed, status ${status}`);
  } catch (error) {
    send({ problem: `${label} was not photographed: ${error.message.split("\n")[0]}` });
  } finally {
    await page.close();
  }
}

try {
  await untilReady();
  const browser = await chromium.launch();
  for (const size of sizes) {
    const context = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      reducedMotion: "reduce",
    });
    for (const route of routes) await photograph(context, route, size);
    await context.close();
  }
  await browser.close();
} catch (error) {
  send({ problem: error.message.split("\n")[0] });
}
