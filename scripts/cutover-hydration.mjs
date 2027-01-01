// When a page of production takes a click, and what a click before that does. See .github/workflows/hydration.yml, with
// which it goes away.
import { createRequire } from "node:module";
import { e2eToken, ORIGIN, signInAs } from "./production.mjs";

const { chromium } = createRequire(`${process.env.NODE_PATH}/`)("playwright");
const cookies = (await signInAs(1, e2eToken())).map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), url: ORIGIN }));
const browser = await chromium.launch();

// React marks each element when it takes it over.
const watch = () => {
  const from = performance.now();
  const look = () => {
    const link = document.querySelector('a[href^="/threads/thr_"], a[href^="/settings"]');
    window.seen ??= link && performance.now() - from;
    if (link && Object.keys(link).some((key) => key.startsWith("__reactProps"))) return void (window.live = performance.now() - from);
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};

for (const [path, plain] of [["/threads", false], ["/threads", true], ["/settings/servers", false], ["/settings/servers", true]]) {
  const rows = [];
  for (let run = 0; run < 8; run += 1) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies(cookies);
    const page = await context.newPage();
    await page.addInitScript(watch);
    // The same answer without the script that looks up the theme, which is what the change put into every page.
    if (plain) {
      await page.route(`${ORIGIN}${path}`, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace(/<script>\{const theme=.*?<\/script>/, "") });
      });
    }
    await page.goto(`${ORIGIN}${path}`, { waitUntil: "commit" });
    await page.waitForFunction(() => window.live, null, { timeout: 30_000 });
    rows.push(await page.evaluate(() => [Math.round(window.seen), Math.round(window.live - window.seen)]));
    await context.close();
  }
  const sorted = rows.map(([, gap]) => gap).sort((a, b) => a - b);
  console.log(`${path}${plain ? " without the script" : ""}: seen and then live after (ms): ${rows.map((row) => row.join("+")).join(" ")}; median gap ${sorted[4]}`);
}

// A click as soon as the link is there, as the check does.
let native = 0;
for (let run = 0; run < 12; run += 1) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(cookies);
  const page = await context.newPage();
  let loads = 0;
  page.on("request", (request) => request.isNavigationRequest() && (loads += 1));
  await page.goto(`${ORIGIN}/threads`, { waitUntil: "commit" });
  await page.locator('a[href="/settings"], a[href^="/settings/"]').first().click();
  await page.waitForURL("**/settings**");
  await page.waitForTimeout(300);
  if (loads > 1) native += 1;
  await context.close();
}
console.log(`Clicks at once that loaded the whole page, because they came before the page was live: ${native} of 12`);
await browser.close();
