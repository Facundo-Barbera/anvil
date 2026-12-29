import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = join(import.meta.dirname, "../../..");
const plans = join(import.meta.dirname, "specs");
const work = mkdtempSync(join(tmpdir(), "anvil-plan-"));

after(() => rmSync(work, { recursive: true, force: true }));

const run = (source: string, target: string, env = {}) =>
  spawnSync(process.execPath, ["--import", "tsx", "lib/plans/cli.ts", source, target], { cwd: root, encoding: "utf8", env: { ...process.env, ...env } });

const reverseKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseKeys(item)]));
};

const load = (name: string) => JSON.parse(readFileSync(join(plans, name), "utf8"));

for (const name of readdirSync(plans)) {
  test(`${name} always gives the same file`, () => {
    const first = join(work, "first.html");
    const second = join(work, "second.html");
    const shuffled = join(work, "shuffled.json");
    writeFileSync(shuffled, JSON.stringify(reverseKeys(load(name))));
    const one = run(join(plans, name), first, { TZ: "UTC", LANG: "C" });
    const two = run(shuffled, second, { TZ: "Asia/Tokyo", LANG: "tr_TR.UTF-8" });
    assert.equal(one.status, 0, one.stderr);
    assert.equal(two.status, 0, two.stderr);
    assert.equal(one.stdout, two.stdout);
    const html = readFileSync(first, "utf8");
    assert.equal(html, readFileSync(second, "utf8"));
    assert.doesNotMatch(html, /<script|<link|<img|<iframe|\son\w+=|https?:|@import/i);
  });
}

const rejected: [string, string, (spec: ReturnType<typeof load>) => void, RegExp][] = [
  ["an arrow to nowhere", "feature.json", (spec) => spec.diagram.edges.push(["A", "Z"]), /diagram\.edges\.5\.1: No node/],
  ["a circle", "feature.json", (spec) => spec.diagram.edges.push(["D", "A"]), /circle/],
  ["an emoji", "feature.json", (spec) => (spec.title = "Export \u{1F680}"), /title: Emojis/],
  ["an unexplained layout", "feature.json", (spec) => (spec.plan_type = "fix"), /layout_reason/],
  ["a missing way back", "migration.json", (spec) => delete spec.risks[0].way_back, /risks\.0\.way_back/],
  ["a bar past the end", "migration.json", (spec) => (spec.diagram.length = 5), /timeline ends at 5/],
  ["two boxes in one place", "infrastructure.json", (spec) => (spec.diagram.nodes[1].col = 0), /already taken/],
  ["raw HTML", "infrastructure.json", (spec) => (spec.html = "<p>"), /Unrecognized key/],
];

for (const [title, name, change, message] of rejected) {
  test(`${title} is rejected and writes nothing`, () => {
    const spec = load(name);
    change(spec);
    const source = join(work, "rejected.json");
    writeFileSync(source, JSON.stringify(spec));
    const result = run(source, join(work, "rejected.html"));
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.ok(!readdirSync(work).includes("rejected.html"));
  });
}
