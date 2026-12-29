import "server-only";
import { ownerEmail } from "@/lib/access";
import { ORIGIN, threadUrl } from "@/lib/mcp/links";
import { adminClient } from "@/lib/supabase/admin";

const RETRY_WINDOW = 23 * 3_600_000;

type Notice = { id: number; thread_id: string; kind: "long_task" | "save_failed"; thread: { title: string | null } };

function write({ kind, thread_id: threadId, thread }: Notice) {
  const title = thread.title?.replace(/\s+/g, " ").trim() || threadId;
  return kind === "long_task"
    ? {
        subject: `Still working after 4 hours: ${title}`,
        text: `"${title}" has been working for 4 hours. It keeps running by itself and there is nothing you need to do.\n\n${threadUrl(threadId)}`,
      }
    : {
        subject: `Work not saved: ${title}`,
        text: `anvil tried 3 times to save the work of "${title}" and stopped trying. The machine is off and its disk is kept, so nothing is lost and there is nothing you need to do. Continue the thread to pick the work up again.\n\n${ORIGIN}/machines`,
      };
}

export async function emailNotices() {
  const admin = adminClient();
  const { data, error } = await admin
    .from("notices")
    .select("id, thread_id, kind, thread:threads(title)")
    .in("kind", ["long_task", "save_failed"])
    .is("emailed_at", null)
    .gt("created_at", new Date(Date.now() - RETRY_WINDOW).toISOString())
    .order("id")
    .returns<Notice[]>();
  if (error) throw new Error(`Loading the notices to email failed: ${error.code}`);
  if (!data.length) return;

  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.ANVIL_EMAIL_FROM?.trim();
  const to = ownerEmail();
  if (!key || !from || !to) {
    console.error("Notices are not emailed. Set RESEND_API_KEY, ANVIL_EMAIL_FROM and ANVIL_OWNER_EMAIL");
    return;
  }

  for (const notice of data) {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `anvil-notice-${notice.id}`,
      },
      body: JSON.stringify({ from, to, ...write(notice) }),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Resend answered ${response.status} to notice ${notice.id}`);
    const sent = await admin.from("notices").update({ emailed_at: new Date().toISOString() }).eq("id", notice.id);
    if (sent.error) throw new Error(`Notice ${notice.id} was emailed but not recorded: ${sent.error.code}`);
  }
}
