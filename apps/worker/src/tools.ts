export type Answer = { content: { type: "text"; text: string }[]; isError: boolean };

export interface WorkerTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(input: unknown): Promise<Answer>;
}

export const answer = (text: string, isError = false): Answer => ({ content: [{ type: "text", text }], isError });
