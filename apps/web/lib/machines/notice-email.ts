import "server-only";
import { ORIGIN, threadUrl } from "@/lib/mcp/links";
import { adminClient } from "@/lib/supabase/admin";

const RETRY_WINDOW = 23 * 3_600_000;

type Notice = {
  id: number;
  thread_id: string;
  kind: "long_task" | "save_failed";
  thread: { title: string | null; is_test: boolean; rehearsed_recipient: string | null; owner_id: string };
};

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
    .select("id, thread_id, kind, thread:threads(title, is_test, rehearsed_recipient, owner_id)")
    .in("kind", ["long_task", "save_failed"])
    .is("emailed_at", null)
    .is("recipient", null)
    .gt("created_at", new Date(Date.now() - RETRY_WINDOW).toISOString())
    .order("id")
    .returns<Notice[]>();
  if (error) throw new Error(`Loading the notices to email failed: ${error.code}`);
  if (!data.length) return;

  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.ANVIL_EMAIL_FROM?.trim();
  if (!key || !from) {
    console.error("Notices are not emailed. Set RESEND_API_KEY and ANVIL_EMAIL_FROM");
    return;
  }

  // To the address that the owner of the thread wrote in Settings.
  const people = await admin
    .from("people")
    .select("user_id, notice_email")
    .in("user_id", data.map(({ thread }) => thread.owner_id))
    .returns<{ user_id: string; notice_email: string | null }[]>();
  if (people.error) throw new Error(`Loading the addresses of the notices failed: ${people.error.code}`);
  const addresses = new Map(people.data.map(({ user_id, notice_email }) => [user_id, notice_email]));

  const record = async (id: number, change: { recipient: "owner" | "nobody"; emailed_at?: string }) => {
    const { error } = await admin.from("notices").update(change).eq("id", id);
    if (error) throw new Error(`Notice ${id} was handled but not recorded: ${error.code}`);
  };

  async function send(notice: Notice) {
    const to = notice.thread.rehearsed_recipient ?? addresses.get(notice.thread.owner_id);
    if (notice.thread.is_test || !to) return record(notice.id, { recipient: "nobody" });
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
    await record(notice.id, { recipient: "owner", emailed_at: new Date().toISOString() });
  }

  // One at a time for Resend. An address that it refuses does not hold back the notices of other people.
  const failed: string[] = [];
  for (const notice of data) await send(notice).catch((error) => failed.push(error instanceof Error ? error.message : "unknown"));
  if (failed.length) throw new Error(failed.join(". "));
}
