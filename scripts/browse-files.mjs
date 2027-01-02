// Files in the viewer, from where they are really stored. No agent makes them, so no machine starts for them.
import path from "node:path";

const STORAGE = /^https:\/\/[\w.-]+\.s3\.us-east-1\.amazonaws\.com\//;
const LINES = 200;
const FILES = { image: "viewer-picture.png", other: "viewer-second.png", log: "viewer-build.log", pdf: "viewer-report.pdf" };

// Puts the files where the composer puts them, and returns what a message says about them.
export async function storeFiles({ page, site, headers }) {
  await page.setContent(`<h1>A picture for the viewer</h1>${"<p>A line of it.</p>".repeat(12)}`);
  const picture = await page.screenshot();
  const log = Array.from({ length: LINES }, (_, line) => `12:00:00 INFO line ${line + 1} of a log, long enough to need more than the width of a phone\n`);
  const contents = [
    [FILES.image, "image/png", picture],
    [FILES.other, "image/png", picture],
    [FILES.log, "text/plain", Buffer.from(log.join(""))],
    [FILES.pdf, "application/pdf", await page.pdf({ format: "A4" })],
  ];
  const asked = await fetch(`${site}/api/uploads`, { method: "POST", headers, body: JSON.stringify({ count: contents.length }) });
  if (!asked.ok) throw new Error(`There is no place for the files: ${asked.status}`);
  const places = await asked.json();
  return Promise.all(
    contents.map(async ([name, type, body], index) => {
      const { id, url } = places[index];
      const { status } = await fetch(url, { method: "PUT", body, headers: { "Content-Type": type } });
      if (status !== 200) throw new Error(`${name} was not stored: ${status}`);
      return { id, name, type, size: body.length };
    }),
  );
}

// Opens a picture, a log and a PDF, and follows where their bytes come from.
export async function lookAtFiles({ page, check, folder }) {
  const { width, height } = page.viewportSize();
  const on = `at ${width}x${height}`;
  const viewer = page.getByRole("dialog");
  const title = (name) => viewer.getByRole("heading", { name });
  await page.getByRole("button", { name: FILES.image }).waitFor();
  /** @type {[string[], string[]]} */
  const [stored, asked] = [[], []];
  page.on("request", (request) => {
    if (STORAGE.test(request.url())) stored.push(request.resourceType());
    else if (request.url().includes("/api/")) asked.push(new URL(request.url()).pathname);
  });
  const drawn = {
    image: () => viewer.locator("img").evaluate((image) => image.decode()),
    log: () => viewer.getByText(`line ${LINES} of a log`).waitFor(),
    pdf: () => viewer.locator("canvas").first().waitFor(),
  };
  for (const [kind, ready] of Object.entries(drawn)) {
    await page.getByRole("button", { name: FILES[kind] }).click();
    await title(FILES[kind]).waitFor();
    await ready();
    await page.screenshot({ path: path.join(folder, `viewer-${kind}-${width}x${height}.png`) });
    if (kind === "image") {
      await page.keyboard.press("ArrowRight");
      await title(FILES.other).waitFor();
      await viewer.locator("img").evaluate((image) => image.decode());
    }
    await page.keyboard.press("Escape");
    await viewer.waitFor({ state: "detached" });
  }
  const pages = page.context().pages().length;
  check(`A picture, a log and a PDF open in the viewer, and in no new tab ${on}`, pages === 1, `${pages} page`);
  check(
    `Files come from where they are stored, and anvil is not asked for them ${on}`,
    stored.length === 4 && !asked.some((address) => /artifact|file/.test(address)),
    `${stored.join(", ")}; anvil: ${asked.join(", ") || "nothing"}`,
  );
}
