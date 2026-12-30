import type { WorkerTool } from "./tools.js";

type Outputs = Record<string, unknown>;

export function outputsTool(redact: (text: string) => string, accept: (outputs: Outputs) => void): WorkerTool {
  return {
    name: "set_outputs",
    description:
      "Return named values next to your answer, for whoever reads this thread by code. Use the names you were asked for. A later call adds to an earlier one and replaces what has the same name. Without being asked for outputs, do not call this.",
    inputSchema: {
      type: "object",
      properties: { outputs: { type: "object", additionalProperties: true, description: "The values, by name" } },
      required: ["outputs"],
      additionalProperties: false,
    },
    async run(input) {
      accept(JSON.parse(redact(JSON.stringify((input as { outputs: Outputs }).outputs))) as Outputs);
      return { content: [{ type: "text", text: "Stored. Finish with your answer." }], isError: false };
    },
  };
}
