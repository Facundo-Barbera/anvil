import type { Outcome, Run, Turn } from "./core";
import { fakePlan } from "./plan";

type Script = (run: Run, turn: Turn) => Outcome;

const answer: Script = (_run, turn) => ({
  kind: "finish",
  response:
    turn.kind === "reply"
      ? `Scripted follow-up. You said: ${turn.text}`
      : "Scripted answer. No agent ran and no repository was used.",
});

const scripts: Record<string, Script> = {
  answer,
  question: (_run, turn) =>
    turn.kind === "prompt"
      ? { kind: "ask", question: "Scripted question: which option do you want, A or B?" }
      : answer(_run, turn),
  files: (run, turn) =>
    turn.kind === "prompt"
      ? {
          kind: "finish",
          response: "Scripted answer with outputs and artifacts.",
          outputs: { checked: true, count: 2 },
          artifacts: [
            { name: "log.txt", type: "text/plain", body: "scripted log\n" },
            { name: "result.json", type: "application/json", body: '{"checked":true}\n' },
          ],
        }
      : answer(run, turn),
  failure: (run, turn) =>
    turn.kind === "prompt" ? { kind: "fail", reason: "Scripted failure." } : answer(run, turn),
};

export function play(run: Run): Outcome {
  const turn = run.turns[run.turns.length - 1];
  const approved = run.turns.some(({ kind }) => kind === "approved");

  if (run.thread.askFirst && !approved) {
    return {
      kind: "propose",
      plan: fakePlan(run.thread.title, run.turns.flatMap((item) => (item.kind === "changes" ? item.comments : []))),
    };
  }
  if (turn.kind === "approved") {
    return { kind: "finish", response: "Scripted answer. The approved proposal was carried out." };
  }

  const name = /^script:(\w+)/.exec(run.thread.prompt)?.[1] ?? "answer";
  return (Object.hasOwn(scripts, name) ? scripts[name] : answer)(run, turn);
}
