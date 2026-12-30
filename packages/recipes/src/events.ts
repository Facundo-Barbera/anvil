import { z } from "zod";
import type { Outputs } from "./engine.js";
import type { GitHub } from "./tools.js";

const checks = z.object({
  check_runs: z.array(
    z.object({ name: z.string(), status: z.string(), conclusion: z.string().nullable(), html_url: z.string().nullable() }),
  ),
});

const PASSED = ["success", "neutral", "skipped"];

// Each event a wait can name. It returns nothing until the event has happened.
export const events: Record<string, (github: GitHub, match: Record<string, string>) => Promise<Outputs | null>> = {
  async "github.checks"(github, { sha }) {
    const { check_runs: runs } = checks.parse(await github.read(`commits/${sha}/check-runs?per_page=100`));
    if (runs.some(({ status }) => status !== "completed")) return null;
    const failed = runs.filter(({ conclusion }) => !PASSED.includes(conclusion ?? ""));
    // A check that was skipped says nothing, and others can still be on their way.
    if (!failed.length && !runs.some(({ conclusion }) => conclusion === "success")) return null;
    return {
      conclusion: failed.length ? "failure" : "success",
      summary: (failed.length ? failed : runs).map((run) => `${run.name}: ${run.conclusion} ${run.html_url ?? ""}`).join("\n"),
      checks: runs.map(({ name, conclusion, html_url: url }) => ({ name, conclusion, url })),
    };
  },
};
