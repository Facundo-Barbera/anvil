// When a page of production takes a click, and what a click before that does. See .github/workflows/hydration.yml, with
// which it goes away.
import { createRequire } from "node:module";
import { e2eToken, ORIGIN, signInAs } from "./production.mjs";

const { chromium } = createRequire(`${process.env.NODE_PATH}/`)("playwright");
const cookies = (await signInAs(1, e2eToken())).map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), url: ORIGIN }));
const browser = await chromium.launch();

// What the step "Measuring" of browse.mjs does: open, wait until the link is live, click, and wait for the address.
const threads = await (async () => {
  const response = await fetch(`${ORIGIN}/api/threads`, { headers: { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join("; ") } });
  const text = await response.text();
  return [...new Set(text.match(/thr_[0-9a-f]{32}/g))].slice(0, 2).map((id) => `/threads/${id}`);
})();
console.log(`threads to open: ${threads.length}`);
const ways = [["/threads", "/settings"], [threads[0], "/threads"], [threads[1], "/flows"], ["/flows", "/threads"], ["/settings", "/threads"]];
const counts = { clicks: 0, reloads: 0, missing: 0 };
async function once(from, to, idle) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(cookies);
  const page = await context.newPage();
  const log = [];
  page.on("request", (request) => request.isNavigationRequest() && log.push(`load ${new URL(request.url()).pathname}`));
  page.on("response", (response) => {
    const { pathname, search } = new URL(response.url());
    if (!pathname.startsWith("/_next/") && (response.status() >= 300 || search.includes("_rsc"))) log.push(`${response.status()} ${pathname} ${response.headers()["content-type"] ?? ""} ${response.headers()["x-matched-path"] ?? ""}`);
  });
  await page.goto(`${ORIGIN}${from}`, { waitUntil: "commit" });
  const live = await page
    .waitForFunction((href) => [...document.querySelectorAll(`a[href="${href}"]`)].some((link) => link.offsetParent && Object.keys(link).some((key) => key.startsWith("__reactProps$"))), to, { timeout: 10_000 })
    .then(() => true, () => false);
  if (!live) counts.missing += 1;
  else {
    if (idle) await page.waitForTimeout(1500);
    counts.clicks += 1;
    await page.evaluate((href) => [...document.querySelectorAll(`a[href="${href}"]`)].find((link) => link.offsetParent).click(), to);
    await page.waitForURL(`**${to}**`, { timeout: 20_000 }).catch(() => log.push("no address"));
    await page.waitForTimeout(400);
    if (log.filter((line) => line.startsWith("load")).length > 1 || log.includes("no address")) {
      counts.reloads += 1;
      console.log(`RELOAD ${from.slice(0, 16)} to ${to.slice(0, 16)}, idle ${idle}: ${log.join(" | ").replace(/thr_[0-9a-f]+/g, "thr")}`);
    }
  }
  await context.close();
}
for (let round = 0; round < 10; round += 1) await Promise.all(ways.map(([from, to]) => once(from, to, round % 2 === 1)));
console.log(JSON.stringify(counts));
await browser.close();
