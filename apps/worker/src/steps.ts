import type { AgentUser } from "./environment.js";
import { isolated, type Commands, type Isolated } from "./isolated.js";
import type { FinishReport, GrantedStep } from "@anvil/protocol";

type StepRun = {
  steps: GrantedStep[];
  user: AgentUser;
  commands: Commands;
  signal: AbortSignal;
  begin(index: number): void;
  askAgent(prompt: string, planning: boolean): Promise<FinishReport>;
};

export async function runSteps({ steps, user, commands, signal, begin, askAgent }: StepRun): Promise<FinishReport> {
  const started: Isolated[] = [];
  const stop = () => started.forEach((command) => command.stop());
  signal.addEventListener("abort", stop);

  try {
    let response = "Every step ran.";
    for (const step of steps) {
      signal.throwIfAborted();
      begin(step.index);

      if ("run" in step) {
        const command = isolated(user, ["/bin/bash", "-c", step.run], commands);
        started.push(command);
        if (step.background) continue;
        const { ok, output } = await command.ended;
        if (ok) continue;
        const message = `Step ${step.index + 1} failed: ${step.run.slice(0, 200)}\n${output}`;
        return { outcome: "failed", failure: { code: "step_failed", message } };
      }

      const planning = "approval" in step;
      const report = await askAgent(planning ? step.approval : step.agent, planning);
      if (report.outcome !== "done") return report;
      response = report.response;
    }
    return { outcome: "done", response };
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
