import { z } from "zod";
import { discard, enqueue, mergeQueue, pushed } from "../actions.js";
import { recipe } from "../tools.js";

const target = z.string().optional().describe("Branch the queue goes to: the default branch if not given");

const FOCUS = {
  correctness: "correctness: does it do everything the specification asks, and does it work",
  security: "security: does it expose secrets, trust input it should not, or weaken a check",
};

export const blindBuild = recipe({
  name: "blind-build",
  version: 1,
  description: "Two threads build the same specification without seeing each other, one picks, two review it blind, and the result joins the queue that land empties.",
  input: z.strictObject({
    spec: z.string().trim().min(1).describe("What to build"),
    target,
    model: z.enum(["sonnet", "opus"]).default("sonnet"),
  }),
  jobs: {
    build: {
      async run({ input, thread }) {
        const built = await Promise.all(
          ["a", "b"].map((id) =>
            thread(`build-${id}`, { access: "write", model: input.model, prompt: input.spec }).then(pushed),
          ),
        );
        const commits = built.map(({ commit }) => commit);
        const pick = await thread("pick", {
          access: "read",
          model: input.model,
          prompt: `Two people built the same specification. Compare both commits with the point where they left the default branch, and pick the better one. Change nothing.

Commits, both already in this clone:
${commits.map((commit) => `- ${commit}`).join("\n")}

Specification:
${input.spec}

Call set_outputs with "commit", the full id of the one you pick. Then say why in a few sentences.`,
        });
        const { commit } = pick.outputs;
        if (typeof commit !== "string" || !commits.includes(commit)) {
          throw new Error(`The pick is not one of the candidates: ${commit}`);
        }
        return { outputs: { commit, candidates: commits, branches: built.map(({ branch }) => branch) } };
      },
    },
    review: {
      needs: ["build"],
      async run({ input, needs, thread }) {
        const reviews = await Promise.all(
          Object.entries(FOCUS).map(async ([focus, question]) => {
            const { outputs, thread_id, response } = await thread(`review-${focus}`, {
              access: "read",
              model: input.model,
              prompt: `Review commit ${needs.build!.commit}, which is already in this clone, against the point where it left the default branch. You do not know who wrote it. Look only at ${question}. Change nothing.

Specification:
${input.spec}

Call set_outputs with "verdict", "pass" or "fail". Fail it only for a real defect, not for taste. Then give your reasons.`,
            });
            return { focus, verdict: outputs.verdict, thread_id, response };
          }),
        );
        const refused = reviews.filter(({ verdict }) => verdict !== "pass");
        if (refused.length) {
          throw new Error(refused.map(({ focus, thread_id, response }) => `The ${focus} review (${thread_id}) did not pass it: ${response}`).join("\n"));
        }
        return { outputs: { reviews: reviews.map(({ focus, verdict, thread_id }) => ({ focus, verdict, thread_id })) } };
      },
    },
    queue: {
      needs: ["build", "review"],
      permissions: { github: ["contents:write"] },
      async run({ input, needs, step }) {
        const queued = await enqueue({ step }, { commit: String(needs.build!.commit), target: input.target });
        await discard({ step }, { branches: needs.build!.branches as string[] });
        return queued;
      },
    },
  },
});

export const land = recipe({
  name: "land",
  version: 1,
  description: "Empties the queue, one run at a time: merges up to max commits together, waits for CI, and moves the target to what passed. Starts by itself after blind-build.",
  input: z.strictObject({ target, max: z.int().positive().default(3).describe("Commits checked together") }),
  on: { recipe: "blind-build", state: "done" },
  concurrency: { group: "land", limit: 1 },
  jobs: {
    land: {
      permissions: { github: ["contents:write", "pull_requests:write"] },
      run({ input, event, step, wait }) {
        const target = z.object({ queue: z.object({ target: z.string() }) }).safeParse(event?.outputs);
        return mergeQueue({ step, wait }, { target: target.data?.queue.target ?? input.target, max: input.max });
      },
    },
  },
});
