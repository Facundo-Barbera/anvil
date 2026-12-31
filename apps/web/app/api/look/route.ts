import type { NextRequest } from "next/server";
import { z } from "zod";
import { answer } from "@/lib/http";
import { look } from "@/lib/look";
import { requireAccess } from "@/lib/session";

const number = z.coerce.number().int().nonnegative().optional();
const flag = z.literal("1").optional().transform(Boolean);
const question = z.object({
  marks: flag, rehearsals: flag, turn: number, from: number,
  thread: z.string().optional(), seen: z.string().optional(), run: z.string().optional(),
});

// What every open page asks all the time, so it does as little as it can.
export async function GET(request: NextRequest) {
  const owner = await requireAccess("passkey");
  const asked = question.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  return asked.success ? answer(await look(owner, asked.data)) : answer({ code: "invalid_input" }, 400);
}
