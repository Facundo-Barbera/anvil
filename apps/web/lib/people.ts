import "server-only";
import { z } from "zod";
import { adminClient } from "@anvil/server/supabase/admin";

export class PersonError extends Error {}

export async function noticeEmailOf(id: string) {
  const { data, error } = await adminClient().from("people").select("notice_email").eq("user_id", id).single<{ notice_email: string | null }>();
  if (error) throw new Error(`Loading the address of the notices failed: ${error.code}`);
  return data.notice_email;
}

// Empty for no emails.
export async function setNoticeEmail(id: string, address: string) {
  if (address && !z.email().safeParse(address).success) throw new PersonError("That is not an email address.");
  const { error } = await adminClient()
    .from("people")
    .update({ notice_email: address || null, updated_at: new Date().toISOString() })
    .eq("user_id", id);
  if (error) throw new Error(`Saving the address of the notices failed: ${error.code}`);
}
