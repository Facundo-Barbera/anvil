import { z } from "zod";
import { deleteForPerson, saveForPerson } from "@/lib/recipes/view";
import { perform } from "@/lib/threads/requests";

const change = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save"),
    projectId: z.uuid().nullable(),
    name: z.string().trim().min(1),
    baseVersion: z.int().positive().nullable(),
    source: z.string(),
  }),
  z.object({ action: z.literal("delete"), id: z.uuid() }),
]);

export const POST = (request: Request) =>
  perform(request, change, (owner, input) => (input.action === "save" ? saveForPerson(owner, input) : deleteForPerson(owner, input.id)));
