import { z } from "zod";
import { discard, enqueue, mergeQueue, pushed } from "../actions.js";
import { model } from "../fields.js";
import { recipe } from "../tools.js";

const target = z
  .string()
  .optional()
  .meta({ title: "Branch it goes to", description: "Branch the queue goes to: the default branch if not given", example: "The default branch" });

const FOCUS = {
  correctness: "correctness: does it do everything the specification asks, and does it work",
  security: "security: does it expose secrets, trust input it should not, or weaken a check",
};

export const blindBuild = recipe({
  name: "blind-build",
  version: 1,
  title: "Two builds, one pick",
  description: "Two threads build the same thing without seeing each other, one picks, two review it blind, and the result joins the queue of commits to land.",
  asked: ({ spec }) => spec,
  steps: [
    { names: { "build/build-a": "First build", "build/build-b": "Second build" } },
    { names: { "build/pick": "Pick the better one" } },
    { names: { "review/review-correctness": "Review: does it work", "review/review-security": "Review: is it safe" } },
    { names: { "queue/enqueue": "Join the queue" } },
    { names: { "queue/discard": "Delete the work branches" } },
  ],
  input: z.strictObject({
    spec: z.string().trim().min(1).meta({ title: "What should be built?", description: "What to build", long: true }),
    target,
    model: z.enum(["sonnet", "opus"]).default("sonnet").meta(model),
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
  title: "Land the queue",
  description: "Merges the commits that two builds left in the queue, checks them together and moves the target branch to what passed, by itself after each of those builds.",
  asked: ({ target }) => `Land what waits for ${target ?? "the default branch"}`,
  steps: [
    { names: { "land/stage": "Merge what waits in the queue" } },
    { names: { "land/ci": "Checks on GitHub" } },
    { names: { "land/settle": "Move the branch to what passed" } },
  ],
  input: z.strictObject({ target, max: z.int().positive().default(3).meta({ title: "Commits checked together", description: "Commits checked together" }) }),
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
