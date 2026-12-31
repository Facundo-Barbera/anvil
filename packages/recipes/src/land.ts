import type { RepositoryChanged } from "@anvil/protocol";
import type { Result } from "./engine.js";
import type { ThreadOptions } from "./shape.js";
import type { GitHub } from "./tools.js";

// The thread of a round: null while it works. It exists once it was asked for.
export type Resolver = {
  // Of the step that lands.
  step: string;
  exists(name: string): boolean;
  run(name: string, options: ThreadOptions): Promise<Result | null>;
};

type Forward = { kind: "forward-branch" | "merge-into-branch"; branch: string; commit: string };

const holder = (commit: string) => `anvil-land/${commit.slice(0, 12)}`;

const prompt = ({ branch, commit }: Omit<Forward, "kind">) =>
  [
    `You put a commit on top of ${branch}, which moved and now conflicts with it, as one step of a flow.`,
    `Your branch starts at the newest ${branch}. Merge commit ${commit} into it. It is in this clone, on origin/${holder(commit)}.`,
    "Resolve the conflicts so that what both sides meant to do still works. Then run the checks of the project, fix only what the merge broke, and commit.",
    "Do not push and do not open a pull request. The flow does that.",
  ].join("\n\n");

// The land step of a flow, for a branch that others move too. It runs here and not in the helpers, so it also works for
// the recipes that were saved with older ones. When the branch moved, the commit is merged with its newest head, which
// cannot lose a race. On a conflict a thread does the merge, and its commit lands the same way, however often that
// takes. With merge-into-branch it is always merged. Returns null while such a thread works.
export async function land(github: GitHub, { kind, branch, commit }: Forward, resolver: Resolver): Promise<RepositoryChanged | null> {
  const used: string[] = [];
  let candidate = commit;
  for (let round = 1; ; round++) {
    const name = `${resolver.step}-resolve-${round}`;
    // A commit that a thread was already asked to merge is not tried again.
    if (!resolver.exists(name)) {
      let landed = await github.change({ kind, branch, commit: candidate });
      if (landed.refused && kind === "forward-branch") {
        // Anything else would only come again.
        if (!/not a fast forward/i.test(landed.refused)) return landed;
        landed = await github.change({ kind: "merge-into-branch", branch, commit: candidate });
      }
      if (!landed.refused) {
        for (const done of used) await github.change({ kind: "delete-branch", branch: done });
        return landed;
      }
      // Keeps the commit in the clone of the thread, whatever happens to the branch it came from.
      await github.change({ kind: "create-branch", branch: holder(candidate), commit: candidate });
    }
    used.push(holder(candidate));
    const resolved = await resolver.run(name, { title: `Resolve conflicts with ${branch}`, access: "write", prompt: prompt({ branch, commit: candidate }) });
    if (!resolved) return null;
    const delivery = (resolved.outputs.delivery ?? {}) as { status?: string; branch?: string; commit?: string; message?: string };
    if (delivery.status !== "published" || !delivery.branch || !delivery.commit) {
      throw new Error(`Thread ${resolved.thread_id} pushed nothing: ${delivery.message ?? "it made no commit"}`);
    }
    used.push(delivery.branch);
    candidate = delivery.commit;
  }
}
