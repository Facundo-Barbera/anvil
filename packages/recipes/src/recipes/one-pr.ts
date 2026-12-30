import { z } from "zod";
import { mergePr, openPr, pushed } from "../actions.js";
import { recipe } from "../tools.js";

const input = z.strictObject({
  request: z.string().trim().min(1).describe("What to change"),
  title: z.string().optional().describe("Title of the pull request"),
  base: z.string().optional().describe("Branch the pull request goes to: the default branch if not given"),
  model: z.enum(["sonnet", "opus"]).default("sonnet"),
  rounds: z.int().positive().default(3).describe("Times CI or the reviewer can send it back"),
});

export const onePr = recipe({
  name: "one-pr",
  version: 1,
  description: "One thread makes the change, CI checks its pull request, and a person merges it, sends it back or leaves it open.",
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
