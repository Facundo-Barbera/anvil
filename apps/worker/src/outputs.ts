import { NOT_ACHIEVED } from "@anvil/protocol";
import { answer, type WorkerTool } from "./tools.js";

type Outputs = Record<string, unknown>;

export function outputsTool(clean: (outputs: Outputs) => Outputs, accept: (outputs: Outputs) => void): WorkerTool {
  return {
    name: "set_outputs",
    description:
      `Return named values next to your answer, for whoever reads this thread by code. Use the names you were asked for. A later call adds to an earlier one and replaces what has the same name. Without being asked for outputs, call this only with "${NOT_ACHIEVED}", the reason why you end without having done what you were asked.`,
    inputSchema: {
      type: "object",
      properties: { outputs: { type: "object", additionalProperties: true, description: "The values, by name" } },
      required: ["outputs"],
      additionalProperties: false,
    },
    async run(input) {
      accept(clean((input as { outputs: Outputs }).outputs));
      return answer("Stored. Finish with your answer.");
    },
  };
}
