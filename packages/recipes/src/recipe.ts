import { z } from "zod";
import { TEXT } from "./helpers-text.js";
import { openScript, ScriptError, type Code } from "./sandbox.js";
import { definition, type Definition, type Outputs } from "./shape.js";

// The helpers a recipe that is saved now keeps. Those of an earlier version stay with it.
export const HELPERS: string = TEXT;

const problems = z.array(z.object({ input: z.string(), message: z.string() }));
export type InputProblem = z.output<typeof problems>[number];

async function ask<Answer extends z.ZodType>(code: Code, order: unknown, shape: Answer): Promise<z.output<Answer>> {
  const heard: unknown[] = [];
  await openScript(code, order, (message) => heard.push(message));
  const answer = shape.safeParse(heard[0]);
  if (!answer.success) throw new ScriptError("The script did not say what it declares: it changed something that the engine needs");
  return answer.data;
}

const at = (path: PropertyKey[]) => path.map((part, index) => (/^[A-Za-z_]\w*$/.test(String(part)) ? `${index ? "." : ""}${String(part)}` : typeof part === "number" ? `[${part}]` : `["${String(part)}"]`)).join("");

// Reads what a script declares, without starting anything. What is wrong with it is said all at once, with its place.
export async function describeRecipe(code: Code): Promise<Definition> {
  const answer = await ask(code, { do: "describe" }, z.object({ definition: z.unknown(), problems }));
  const read = definition.safeParse(answer.definition);
  const wrong = [
    ...(read.success ? [] : read.error.issues.map(({ path, message }) => `${at(["recipe", ...path])}: ${message}`)),
    ...answer.problems.map(({ input, message }) => `${at(["recipe", "inputs", input])}: ${message}`),
  ];
  if (!read.success || wrong.length) throw new ScriptError(wrong.join("\n"));
  return read.data;
}

const begun = z.object({ inputs: z.record(z.string(), z.unknown()), problems, asked: z.string() });

// Checks what a run is given, fills in the defaults, and says in words what was asked.
export const beginRecipe = (code: Code, inputs: Outputs) => ask(code, { do: "begin", inputs }, begun);
