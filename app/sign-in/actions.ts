"use server";

import { createClient } from "@supabase/supabase-js";
import { redirect } from "next/navigation";
import { ownerEmail } from "@/lib/access";
import { claimAttempt } from "@/lib/attempts";
import { supabaseConfig } from "@/lib/supabase/config";
import { serverClient } from "@/lib/supabase/server";

export type RecoveryState = {
  step: "email" | "code";
  email: string;
  error?: string;
};

const UNAVAILABLE = "Email codes are not available right now. Check the server log.";
const REFUSED = "That code did not work. After 5 tries, wait 15 minutes.";

async function sendCode(email: string): Promise<RecoveryState> {
  const owner = ownerEmail();
  if (!owner) {
    console.error("ANVIL_OWNER_EMAIL is missing");
    return { step: "email", email, error: UNAVAILABLE };
  }

  if (email.toLowerCase() === owner && (await claimAttempt("send"))) {
    const { url, key } = supabaseConfig();
    const supabase = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await supabase.auth.signInWithOtp({
      email: owner,
      options: { shouldCreateUser: false },
    });
    if (error) console.error("Sending the email code failed", error.code);
  }

  return { step: "code", email };
}

async function verifyCode(email: string, token: string): Promise<RecoveryState> {
  const refused: RecoveryState = { step: "code", email, error: REFUSED };
  const owner = ownerEmail();
  if (!owner || email.toLowerCase() !== owner || !/^\d{6,10}$/.test(token)) return refused;
  if (!(await claimAttempt("verify"))) return refused;

  const supabase = await serverClient();
  const { error } = await supabase.auth.verifyOtp({ email: owner, token, type: "email" });
  if (error) return refused;

  redirect("/passkey");
}

export async function recover(state: RecoveryState, form: FormData): Promise<RecoveryState> {
  if (form.get("intent") === "restart") return { step: "email", email: "" };

  const code = form.get("code");
  const email = String(code === null ? form.get("email") : state?.email).trim();

  try {
    if (code === null) return await sendCode(email);
    return await verifyCode(email, String(code).replaceAll(" ", ""));
  } catch (error) {
    if (error instanceof Error && !("digest" in error)) {
      console.error("Email recovery failed", error.message);
      return { step: code === null ? "email" : "code", email, error: UNAVAILABLE };
    }
    throw error;
  }
}
