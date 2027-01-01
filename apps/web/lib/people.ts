import "server-only";
import { row, rows } from "@anvil/server/database/client";
import { sql } from "@anvil/server/database/sql";
import { z } from "zod";

export class PersonError extends Error {}

export const noticeEmailOf = async (id: string) =>
  (await row<{ notice_email: string | null }>("Loading the address of the notices", sql`select notice_email from people where user_id = ${id}`))!.notice_email;

// Empty for no emails.
export async function setNoticeEmail(id: string, address: string) {
  if (address && !z.email().safeParse(address).success) throw new PersonError("That is not an email address.");
  await rows("Saving the address of the notices", sql`update people set notice_email = ${address || null}, updated_at = now() where user_id = ${id}`);
}
