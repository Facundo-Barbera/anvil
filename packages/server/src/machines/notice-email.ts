import "server-only";
import { rows } from "../database/client";
import { nothing, sql } from "../database/sql";
import { ORIGIN, threadUrl } from "../mcp/links";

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
  const notices = await rows<Notice>("Loading the notices to email", sql`
    select n.id, n.thread_id, n.kind, json_build_object('title', t.title, 'is_test', t.is_test, 'rehearsed_recipient', t.rehearsed_recipient, 'owner_id', t.owner_id) as thread
    from notices n join threads t on t.id = n.thread_id
    where n.kind in ('long_task', 'save_failed') and n.emailed_at is null and n.recipient is null
      and n.created_at > ${new Date(Date.now() - RETRY_WINDOW).toISOString()} order by n.id`);
  if (!notices.length) return;

  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.ANVIL_EMAIL_FROM?.trim();
  if (!key || !from) {
    console.error("Notices are not emailed. Set RESEND_API_KEY and ANVIL_EMAIL_FROM");
    return;
  }

  // To the address that the owner of the thread wrote in Settings.
  const people = await rows<{ user_id: string; notice_email: string | null }>("Loading the addresses of the notices", sql`
    select user_id, notice_email from people where user_id = any(${notices.map(({ thread }) => thread.owner_id)})`);
  const addresses = new Map(people.map(({ user_id, notice_email }) => [user_id, notice_email]));

  const record = (id: number, recipient: "owner" | "nobody") =>
    rows(`Recording the notice ${id}`, sql`update notices set recipient = ${recipient} ${recipient === "owner" ? sql`, emailed_at = now()` : nothing} where id = ${id}`);

  async function send(notice: Notice) {
    const to = notice.thread.rehearsed_recipient ?? addresses.get(notice.thread.owner_id);
    if (notice.thread.is_test || !to) return record(notice.id, "nobody");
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
    await record(notice.id, "owner");
  }

  // One at a time for Resend. An address that it refuses does not hold back the notices of other people.
  const failed: string[] = [];
  for (const notice of notices) await send(notice).catch((error) => failed.push(error instanceof Error ? error.message : "unknown"));
  if (failed.length) throw new Error(failed.join(". "));
}
