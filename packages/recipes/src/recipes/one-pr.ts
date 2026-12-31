import { z } from "zod";
import { mergePr, openPr, pushed } from "../actions.js";
import { base, model, pullRequestTitle } from "../fields.js";
import { recipe } from "../tools.js";

const input = z.strictObject({
  request: z.string().trim().min(1).meta({ title: "What should change?", description: "What to change", long: true }),
  title: z.string().optional().meta(pullRequestTitle),
  base: z.string().optional().meta(base),
  model: z.enum(["sonnet", "opus"]).default("sonnet").meta(model),
  rounds: z.int().positive().default(3).meta({ title: "How often it can go back", description: "Times CI or the reviewer can send it back" }),
});

export const onePr = recipe({
  name: "one-pr",
  version: 1,
  title: "One pull request",
  description: "One thread makes the change, GitHub checks its pull request, and whoever started it merges it, sends it back or leaves it open.",
  asked: ({ request }) => request,
  steps: [
    { names: { "change/implement": "Make the change" } },
    { names: { "change/open-pr": "Open the pull request" } },
    { names: { "change/fix": "Work on what came back" }, sometimes: true },
    { names: { "change/ci": "Checks on GitHub" } },
    { names: { "change/review": "Review" } },
    { names: { "change/merge-pr": "Merge it" } },
  ],
  input,
  jobs: {
    change: {
      permissions: { github: ["contents:write", "pull_requests:write"] },
      async run({ input, thread, step, wait }) {
        let work = await thread("implement", { access: "write", model: input.model, prompt: input.request });
        const pr = await openPr({ step }, {
          branch: pushed(work).branch,
          base: input.base,
          title: input.title ?? input.request.split("\n")[0]!.slice(0, 72),
          body: input.request,
        });
        for (let round = 1; round <= input.rounds; round++) {
          const { commit } = pushed(work);
          const ci = await wait(`ci-${round}`, { event: "github.checks", match: { sha: commit } });
          let notes = `CI failed on ${commit}. Find out why and fix it.\n${ci.outputs.summary}`;
          if (ci.outputs.conclusion === "success") {
            const { outputs: review } = await wait(`review-${round}`, {
              ask: `Merge ${pr.outputs.url} at ${commit}?`,
              choices: ["merge", "change", "leave open"],
              note_for: ["change"],
            });
            if (review.choice === "leave open") return pr;
            if (review.choice === "merge") return mergePr({ step }, { pr, commit });
            notes = String(review.note);
          }
          work = await thread(`fix-${round}`, { continue: work.thread_id, prompt: notes });
          pushed(work);
        }
        return pr;
      },
    },
  },
});
