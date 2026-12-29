import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { after } from "next/server";
import { z } from "zod";
import { connection } from "@/lib/router/server";
import { requireAccess } from "@/lib/session";
import { ThreadError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";

export const maxDuration = 60;

const body = z.strictObject({
  message: z.string().trim().min(1).max(100_000),
  state_version: z.int().positive(),
});

const refuse = (message: string, status: number) =>
  new Response(message, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request, { params }: RouteContext<"/api/threads/[id]/chat">) {
  await requireAccess("passkey");
  const input = body.safeParse(await request.json().catch(() => null));
  if (!input.success) return refuse("Write a message of up to 100,000 characters.", 400);

  const { message, state_version } = input.data;
  try {
    await threadCore().transition(
      (await params).id,
      { action: "reply", message },
      { kind: "owner" },
      state_version,
    );
  } catch (error) {
    if (error instanceof ThreadError && error.code !== "internal") {
      return refuse("This thread changed and did not take your message. Reload the page.", 409);
    }
    console.error("A reply failed", error instanceof Error ? error.message : "unknown");
    return refuse("Your message was not saved. Try again.", 500);
  }

  after(() => connection()?.router.dispatch());
  return createUIMessageStreamResponse({ stream: createUIMessageStream({ execute() {} }) });
}
