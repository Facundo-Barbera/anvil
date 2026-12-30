import { z } from "zod";
import { checkCommit, discard, openPr, pushed, pushMain } from "../actions.js";
import { recipe } from "../tools.js";

export const tenOneTwoOne = recipe({
  name: "ten-one-two-one",
  version: 1,
  description: "One thread for each part, all at once. One merges them, two test the result on machines of their own, and one integrates it.",
  input: z.strictObject({
    parts: z.array(z.string().trim().min(1)).min(1).describe("One prompt for each part, as many as needed"),
    test: z.string().default("Run the checks of the project.").describe("What the two test threads do"),
    deliver: z.enum(["pr", "main"]).default("pr"),
    title: z.string().default("Merge the parts of one piece of work"),
    base: z.string().optional().describe("Branch the pull request goes to: the default branch if not given"),
    model: z.enum(["sonnet", "opus"]).default("sonnet"),
  }),
  jobs: {
    work: {
      async run({ input, thread }) {
        const done = await Promise.all(
          input.parts.map((prompt, index) =>
            thread(`work-${index + 1}`, { access: "write", model: input.model, prompt }).then(pushed),
          ),
        );
        return { outputs: { commits: done.map(({ commit }) => commit), branches: done.map(({ branch }) => branch) } };
      },
    },
    merge: {
      needs: ["work"],
      async run({ input, needs, thread }) {
        const commits = needs.work!.commits as string[];
        const merged = await thread("merge", {
          access: "write",
          model: input.model,
          prompt: `Merge these commits, which are already in this clone, into your current branch, one after the other. Keep what each one does and resolve the conflicts. Add nothing else, and commit the result.\n${commits.map((commit) => `- ${commit}`).join("\n")}`,
        });
        const { branch, commit } = pushed(merged);
        return { outputs: { branch, commit } };
      },
    },
    test: {
      needs: ["merge"],
      async run({ input, needs, thread }) {
        const tests = await Promise.all(
          ["a", "b"].map((machine) =>
            thread(`test-${machine}`, {
              access: "read",
              model: input.model,
              prompt: `Check out commit ${needs.merge!.commit}, which is already in this clone, and test it on this machine. ${input.test} Change nothing in the repository.\n\nCall set_outputs with "verdict", "pass" or "fail". Then list what you ran and what it answered.`,
            }),
          ),
        );
        const failed = tests.filter(({ outputs }) => outputs.verdict !== "pass");
        if (failed.length) {
          throw new Error(failed.map(({ thread_id, response }) => `The test in ${thread_id} did not pass: ${response}`).join("\n"));
        }
        return { outputs: { notes: tests.map(({ response }) => response ?? "") } };
      },
    },
    integrate: {
      needs: ["work", "merge", "test"],
      permissions: { github: ["contents:write", "pull_requests:write"] },
      async run({ input, needs, thread, step, wait }) {
        const final = await thread("integrate", {
          access: "write",
          model: input.model,
          prompt: `Run "git reset --hard ${needs.merge!.commit}", a commit that is already in this clone. Read what the testers wrote, fix only what they found, and commit it. If there is nothing to fix, leave the commit as it is.\n\n${(needs.test!.notes as string[]).join("\n\n---\n\n")}`,
        });
        const { branch, commit } = pushed(final);
        await checkCommit({ step, wait }, { commit, base: input.base });
        const delivered =
          input.deliver === "main"
            ? await pushMain({ step }, { commit })
            : await openPr({ step }, {
                branch,
                base: input.base,
                title: input.title,
                body: input.parts.map((part) => `- ${part.split("\n")[0]}`).join("\n"),
              });
        const carried = [...(needs.work!.branches as string[]), String(needs.merge!.branch)];
        await discard({ step }, { branches: input.deliver === "main" ? [...carried, branch] : carried });
        return { outputs: { ...delivered.outputs, commit } };
      },
    },
  },
});
