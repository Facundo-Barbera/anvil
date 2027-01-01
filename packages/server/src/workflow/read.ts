import { LineCounter, parseDocument } from "yaml";
import type { z } from "zod";

// A file of the project says something that anvil cannot use. The thread fails with it.
export class WorkflowError extends Error {}

export const insideRepository = (path: string) => /^[^/~\\\0]/.test(path) && !path.split("/").includes("..");

// Reads one of the files in .anvil, and says in which line a mistake is.
export function readDeclaration<Output>(file: string, declaration: z.ZodType<Output>, source: string): Output {
  const lineCounter = new LineCounter();
  const document = parseDocument(source, { lineCounter });
  const lineOf = (path: PropertyKey[]): number => {
    const node = document.getIn(path, true) as { range?: [number, number, number] } | null | undefined;
    if (node?.range) return lineCounter.linePos(node.range[0]).line;
    return path.length ? lineOf(path.slice(0, -1)) : 1;
  };

  let value: unknown;
  try {
    const [problem] = document.errors;
    if (problem) throw problem;
    value = document.toJS({ maxAliasCount: 0 });
  } catch (error) {
    throw new WorkflowError(`${file} is not valid YAML: ${error instanceof Error ? error.message : ""}`);
  }
  const result = declaration.safeParse(value ?? {});
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const path = issue.code === "unrecognized_keys" ? [...issue.path, issue.keys[0]!] : issue.path;
    return `line ${lineOf(path)}${path.length ? `, ${path.join(".")}` : ""}: ${issue.message}`;
  });
  throw new WorkflowError(`${file} is not valid. ${problems.join("; ")}`);
}
