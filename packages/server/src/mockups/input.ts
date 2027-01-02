import { z } from "zod";
import { ENTRY } from "./files";

const text = z.string().trim().min(1);

export const mockupSlug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "Lower case letters, digits and hyphens, such as checkout-stepper")
  .describe("Its name in the address, unique in the project, such as checkout-stepper");

const filePath = z
  .string()
  .regex(/^[^/\\\p{Cc}]+(\/[^/\\\p{Cc}]+)*$/u, "A relative path, such as assets/app.css")
  .refine((path) => !path.split("/").some((part) => part === "." || part === ".."), "A path without . and ..");

const file = z
  .strictObject({
    path: filePath,
    content: z.string(),
    encoding: z.enum(["utf8", "base64"]).default("utf8").describe("base64 for pictures and fonts"),
  })
  .refine(({ content, encoding }) => encoding === "utf8" || z.base64().safeParse(content).success, { path: ["content"], error: "This is not base64." });

// What a bot and a thread say about a mockup that they save.
export const mockupShape = {
  mockup: mockupSlug,
  title: text.optional().describe("What the gallery shows. Left out, it stays as it is, and a new one is called like its slug"),
  description: z.string().trim().optional().describe("What it proposes and what to look at. Left out, it stays as it is"),
  group: text.optional().describe("The question that it answers, the same words for every proposal, such as Checkout. The viewer switches between the mockups of a group. Left out, it stays as it is"),
  plan_id: text.optional().describe("The thread_id of the plan that it belongs to, in the same project. Left out, it stays as it is"),
  note: text.optional().describe("What changed in this version"),
  html: z.string().min(1).optional().describe("The whole page in one file, with its styles and scripts inside"),
  files: z.array(file).min(1).optional().describe(`In place of html: several files, one of them ${ENTRY}, which load each other with relative paths`),
};

export const hasOneContent = ({ html, files }: { html?: string; files?: { path: string }[] }) =>
  files ? !html && files.some(({ path }) => path === ENTRY) && new Set(files.map(({ path }) => path)).size === files.length : Boolean(html);
export const ONE_CONTENT = `Give html, or files with different paths and one of them ${ENTRY}.`;

const savedByThread = z.strictObject(mockupShape).refine(hasOneContent, { error: ONE_CONTENT });
export type MockupInput = z.output<typeof savedByThread>;

// What the tools of a thread ask, in which the project is always its own.
export const askedByThread = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("save"), mockup: savedByThread }),
  z.strictObject({ action: z.literal("list"), plan_id: text.optional() }),
  z.strictObject({ action: z.literal("get"), mockup: mockupSlug, version: z.int().positive().optional() }),
  z.strictObject({ action: z.literal("delete"), mockup: mockupSlug }),
]);
