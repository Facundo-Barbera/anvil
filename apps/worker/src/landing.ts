import type { DeliveryConflict, FinishReport } from "@anvil/protocol";
import type { Stop } from "../repo/catch-up.js";
import type { ThreadSession } from "./session.js";

// How the agent says that both changes cannot be kept.
const GAVE_UP = /^\W*CANNOT RESOLVE\b[\s:*]*/;

const solve = (branch: string, { files, replayed, theirs, shown }: Stop) => `Your work is done but not delivered yet: ${branch} moved, and your commits conflict with it. anvil is putting them on top of the latest ${branch} and stopped at this one:

${replayed}

Files in conflict:
${files.map((file) => `- ${file}`).join("\n")}

Commits of ${branch} that changed them:
${theirs || "(none by that name, so look for a file that was moved or deleted)"}

Both sides, as git status and git diff show them. Between <<<<<<< and ||||||| is what ${branch} has now, between ||||||| and ======= what both started from, and between ======= and >>>>>>> your commit. In the status, the first letter is ${branch} and the second is your commit.

${shown}

Solve the conflict in every one of these files so that both changes keep working. Read the commits of ${branch} to know what they are for. Never drop a change of somebody else to make yours fit. Leave no conflict markers, and delete a file that should be gone.

- Do not run git add, commit, merge or rebase: anvil goes on by itself when you answer, and another of your commits can conflict after this one.
- Change package.json, lockfiles, scripts/ and .github/ with Edit or Write, as always. A lockfile is best made again from its solved package.json.
- Do not run the checks yet. You are asked for them when all commits are in place.

Answer with one sentence about what you kept. Only if both changes truly cannot work together, start your answer with CANNOT RESOLVE and say why.`;

const check = (branch: string) => `Your commits are now on top of the latest ${branch}, with the conflicts solved, and the dependencies are installed again if the lockfile changed. Run the checks again that this can have broken: at least those of every package where a conflict was, or that uses what changed there. Fix what fails and commit it. anvil delivers when you answer, so do not push.

Your answer is added below the one you gave before. Say in a few sentences what was in conflict, how you kept both changes and which checks passed. Only if both changes truly cannot work together, start your answer with CANNOT RESOLVE and say why.`;

type Landing = {
  conflict: DeliveryConflict;
  session: ThreadSession;
  ask(prompt: string): Promise<FinishReport>;
  installDependencies(): Promise<void>;
};

// said is what the agent added about the conflicts. After unresolved or failed the commits are again as they were.
type Landed = { said: string } | { unresolved: string } | { failed: FinishReport };

// Puts the commits on top of a default branch that moved. The agent that wrote them solves what conflicts.
export async function land({ conflict, session, ask, installDependencies }: Landing): Promise<Landed> {
  const { branch } = conflict;
  const work = await session.startCatchUp(conflict);

  const answerTo = async (prompt: string): Promise<Landed> => {
    const report = await ask(prompt);
    if (report.outcome === "done") {
      return GAVE_UP.test(report.response) ? { unresolved: report.response.replace(GAVE_UP, "") } : { said: report.response };
    }
    // The limit of Claude holds back every thread, so it has to be told as such.
    if (report.outcome === "failed" && report.failure.code !== "rate_limited") return { unresolved: report.failure.message };
    return { failed: report };
  };

  let landed: Landed = { said: "" };
  try {
    let solved = false;
    while ("said" in landed) {
      const stop = await work.next();
      if (!stop) break;
      console.log(`The commits conflict with ${branch} in ${stop.files.join(", ")}`);
      landed = await answerTo(solve(branch, stop));
      solved = true;
    }
    if (solved && "said" in landed) {
      await installDependencies();
      landed = await answerTo(check(branch));
    }
  } catch (error) {
    landed = { unresolved: error instanceof Error ? error.message : "Unknown error" };
  }
  if ("said" in landed) await work.end();
  else await work.restore();
  return landed;
}
