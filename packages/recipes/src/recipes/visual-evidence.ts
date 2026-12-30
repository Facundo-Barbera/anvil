import { z } from "zod";
import { openPr, pushed } from "../actions.js";
import { captureChange } from "../capture.js";
import { recipe } from "../tools.js";

const commit = z.string().regex(/^[0-9a-f]{40}$/);

export const visualEvidence = recipe({
  name: "visual-evidence",
  version: 1,
  description: "Photographs the routes of a web app before and after a commit, marks what differs, and opens the pull request with the pictures, after your approval if you want it.",
  input: z.strictObject({
    branch: z.string().describe("Pushed branch with the front-end change"),
    commit: commit.describe("Commit to show, at the head of that branch"),
    before: commit.optional().describe("Commit to compare with: where the branch left its base if not given"),
    thread_id: z.string().optional().describe("Thread that made the change. It gets the note if you ask for a change"),
    title: z.string().min(1),
    base: z.string().optional().describe("Branch the pull request goes to: the default branch if not given"),
    routes: z.array(z.string().startsWith("/")).min(1),
    setup: z.string().default("npm ci").describe("Command that prepares a checkout"),
    start: z.string().default("npm run dev").describe("Command that starts the app and keeps running"),
    url: z.url().default("http://localhost:3000"),
    sizes: z
      .array(z.strictObject({ name: z.string().regex(/^[a-z0-9-]+$/), width: z.int().positive(), height: z.int().positive() }))
      .min(1)
      .default([{ name: "mobile", width: 390, height: 844 }, { name: "desktop", width: 1440, height: 900 }]),
    highlights: z.boolean().default(true).describe("Mark what differs"),
    approval: z.boolean().default(true).describe("Wait for a person before the pull request"),
  }),
  concurrency: { group: "visual-evidence", limit: 1 },
  jobs: {
    evidence: {
      permissions: { github: ["contents:write", "pull_requests:write"] },
      async run({ input, thread, step, wait }) {
        const { outputs: base } = await step("base", async ({ github }) => {
          if (input.before) return { outputs: { commit: input.before } };
          const against = input.base ?? (await github.defaultBranch());
          const compared = z
            .object({ merge_base_commit: z.object({ sha: z.string() }) })
            .parse(await github.read(`compare/${encodeURIComponent(against)}...${input.commit}`));
          return { outputs: { commit: compared.merge_base_commit.sha } };
        });
        let after = input.commit;
        for (let round = 1; ; round++) {
          const evidence = await captureChange({ step }, { ...input, name: `capture-${round}`, before: String(base.commit), after });
          if (input.approval) {
            const { outputs: review } = await wait(`review-${round}`, {
              ask: `Open the pull request for ${after}?`,
              choices: input.thread_id ? ["open", "change", "stop"] : ["open", "stop"],
              show: evidence.artifacts,
            });
            if (review.choice === "stop") return { outputs: { opened: false, evidence: evidence.thread_id } };
            if (review.choice === "change") {
              after = pushed(await thread(`fix-${round}`, { continue: input.thread_id, prompt: String(review.note) })).commit;
              continue;
            }
          }
          const pictures = evidence.artifacts.map(({ name, sha256 }) => `- ${name}, sha256 ${sha256}`).join("\n");
          const pr = await openPr({ step }, {
            branch: input.branch,
            base: input.base,
            title: input.title,
            body: `Pictures of ${after} next to ${base.commit}: https://anvil.bixku.dev/threads/${evidence.thread_id} (sign in to see them)\n\n${pictures}`,
          });
          return { outputs: { ...pr.outputs, opened: true, commit: after, evidence: evidence.thread_id } };
        }
      },
    },
  },
});
