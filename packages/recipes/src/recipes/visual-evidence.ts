import { z } from "zod";
import { openPr, pushed } from "../actions.js";
import { captureChange } from "../capture.js";
import { base, pullRequestTitle } from "../fields.js";
import { recipe } from "../tools.js";

const commit = z.string().regex(/^[0-9a-f]{40}$/);

export const visualEvidence = recipe({
  name: "visual-evidence",
  version: 1,
  title: "Before and after pictures",
  description: "Photographs the routes of a web app before and after a commit, marks what differs, and opens the pull request with the pictures, after your approval if you want it.",
  asked: ({ title, routes }) => `${title}\nPictures of ${routes.join(", ")}`,
  steps: [
    { names: { "evidence/base": "Find what to compare with" } },
    { names: { "evidence/fix": "Work on what came back" }, sometimes: true },
    { names: { "evidence/capture": "Take the pictures" } },
    { names: { "evidence/review": "Your answer" } },
    { names: { "evidence/open-pr": "Open the pull request" } },
  ],
  input: z.strictObject({
    branch: z.string().meta({ title: "Branch with the change", description: "Pushed branch with the front-end change", from: "branch" }),
    commit: commit.meta({ title: "Commit to show", description: "Commit to show, at the head of that branch", from: "commit" }),
    before: commit.optional().meta({ title: "Commit to compare with", description: "Commit to compare with: where the branch left its base if not given", example: "Where the branch began" }),
    thread_id: z
      .string()
      .optional()
      .meta({ title: "Thread that made the change", description: "Thread that made the change. It gets the note if you ask for a change", from: "thread" }),
    title: z.string().min(1).meta({ ...pullRequestTitle, from: "title" }),
    base: z.string().optional().meta(base),
    routes: z.array(z.string().startsWith("/", { error: "a page starts with /" })).min(1).meta({ title: "Page to photograph", description: "Paths of the app, such as /sign-in", example: "/sign-in" }),
    setup: z.string().default("npm ci").meta({ title: "Command that prepares the app", description: "Command that prepares a checkout" }),
    start: z.string().default("npm run dev").meta({ title: "Command that starts the app", description: "Command that starts the app and keeps running" }),
    url: z.url().default("http://localhost:3000").meta({ title: "Address of the app on its machine" }),
    sizes: z
      .array(z.strictObject({ name: z.string().regex(/^[a-z0-9-]+$/), width: z.int().positive(), height: z.int().positive() }))
      .min(1)
      .default([{ name: "mobile", width: 390, height: 844 }, { name: "desktop", width: 1440, height: 900 }]),
    highlights: z.boolean().default(true).meta({ title: "Mark what differs", description: "Mark what differs" }),
    approval: z.boolean().default(true).meta({ title: "Ask me before the pull request", description: "Wait for the owner before the pull request. No bot can answer it" }),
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
              for: "owner",
              choices: input.thread_id ? ["open", "change", "stop"] : ["open", "stop"],
              note_for: input.thread_id ? ["change"] : [],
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
