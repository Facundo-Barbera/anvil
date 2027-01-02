import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8" }).trim();
const list = (...args) => run("git", "tag", "--list", ...args).split("\n").filter(Boolean);

const { FORCE_ALL, WORKER_VERSION = "", INFRA_FROM = "", CI_COMMIT = "" } = process.env;
const [last] = list("release-*", "--sort=-version:refname");
const goingBack = Boolean(WORKER_VERSION || INFRA_FROM);
const head = run("git", "rev-parse", "HEAD");
const superseded = Boolean(CI_COMMIT) && CI_COMMIT !== head;

for (const [tag, pattern] of /** @type {[string, RegExp][]} */ ([
  [WORKER_VERSION, /^worker-v\d{8}-\d+$/],
  [INFRA_FROM, /^release-\d{8}-\d+$/],
])) {
  if (tag && !(pattern.test(tag) && list(tag).length)) throw new Error(`There is no version named ${tag}`);
}
if (goingBack && FORCE_ALL === "true") throw new Error("force_all deploys main, so it cannot go back to an earlier version");
if (goingBack && !last) throw new Error("There is no earlier release to go back to");

function changedPackages() {
  const plan = run("npx", "turbo", "run", "build", `--filter=...[${last}]`, "--dry=json");
  return new Set(JSON.parse(plan).packages);
}

function changedParts() {
  if (superseded) return { migrations: false, worker: false, infra: false, settings: false };
  if (goingBack) return { migrations: false, worker: false, infra: Boolean(INFRA_FROM), settings: true };
  if (!last || FORCE_ALL === "true") return { migrations: true, worker: true, infra: true, settings: true };
  const packages = changedPackages();
  const [worker, infra] = [packages.has("worker"), packages.has("infra")];
  const changed = (path) => Boolean(run("git", "diff", "--name-only", last, "HEAD", "--", path));
  return {
    migrations: changed("database/migrations"),
    worker,
    infra,
    // The workflow has values of some of them.
    settings: worker || infra || changed(".github/workflows/release.yml"),
  };
}

function nextVersion() {
  const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const used = [...list(`release-${day}-*`), ...list(`worker-v${day}-*`)].map((tag) => Number(tag.split("-").at(-1)));
  return `${day}-${Math.max(0, ...used) + 1}`;
}

const parts = changedParts();
const outputs = {
  ...parts,
  any: Object.values(parts).some(Boolean),
  going_back: goingBack,
  source: goingBack ? run("git", "rev-parse", `${last}^{commit}`) : head,
  version: nextVersion(),
};

const summary = [
  `### Release ${goingBack ? "to go back" : outputs.version}`,
  superseded
    ? `Nothing runs: main already has a commit newer than ${CI_COMMIT}.`
    : `Compared with ${last ?? "nothing, because this is the first release"}.`,
  "",
  "| Step | |",
  "| --- | --- |",
  ...Object.entries(parts).map(([part, runs]) => `| ${part} | ${runs ? "**Runs**" : "Skipped"} |`),
  ...(WORKER_VERSION ? ["", `Machines will use ${WORKER_VERSION}.`] : []),
  ...(INFRA_FROM ? ["", `Infra will return to ${INFRA_FROM}.`] : []),
].join("\n");

console.log(summary);
const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${summary}\n`);
const lines = Object.entries(outputs).map(([name, value]) => `${name}=${value}\n`).join("");
if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, lines);
else console.log(`\n${lines}`);
