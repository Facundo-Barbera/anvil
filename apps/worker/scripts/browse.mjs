// browse <address>: opens the address in Chromium and runs the Playwright code from its input, with `page` and `context`.
import console from "node:console";
import { createRequire } from "node:module";
import process from "node:process";
import { text } from "node:stream/consumers";

// Installed next to this file by browser.sh. It is a tool of the machine and not a dependency of the worker.
const library = "playwright-core";
const { chromium } = createRequire(import.meta.url)(library);

const [address] = process.argv.slice(2);
if (!address) {
  console.error("Usage: browse <address>, with Playwright code that uses `page` as its input");
  process.exit(2);
}
const code = process.stdin.isTTY ? "" : await text(process.stdin);
const run = new (async () => {}).constructor("page", "context", code);

const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (error) => console.log(`Page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`Console error: ${message.text()}`);
  });
  await page.goto(address);
  await run(page, context);
  console.log(`Ended at ${page.url()} "${await page.title()}"`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
