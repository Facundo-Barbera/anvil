"use server";

import { redirect } from "next/navigation";
import { claimAttempt } from "@/lib/attempts";
import { checkCode, sendCode as askCode } from "@/lib/cognito/sign-in";

export type RecoveryState = {
  step: "email" | "code";
  email: string;
  // What Cognito needs again with the code.
  session?: string;
  error?: string;
};

const UNAVAILABLE = "Email codes are not available right now. Check the server log.";
const REFUSED = "That code did not work. After 5 tries, wait 15 minutes.";

// It answers the same for every address, so that nobody learns whose it is.
async function sendCode(email: string): Promise<RecoveryState> {
  return { step: "code", email, session: await askCode((await claimAttempt("send", email)) ? email : "") };
}

async function verifyCode(email: string, token: string, session = ""): Promise<RecoveryState> {
  const refused: RecoveryState = { step: "code", email, session, error: REFUSED };
  if (!/^\d{6,10}$/.test(token) || !(await claimAttempt("verify", email))) return refused;

  if (!(await checkCode(email, session, token))) return refused;
  redirect("/passkey");
}

export async function recover(state: RecoveryState, form: FormData): Promise<RecoveryState> {
  if (form.get("intent") === "restart") return { step: "email", email: "" };

  const code = form.get("code");
  const email = String(code === null ? form.get("email") : state?.email).trim();

  try {
    if (code === null) return await sendCode(email);
    return await verifyCode(email, String(code).replaceAll(" ", ""), state.session);
  } catch (error) {
    if (error instanceof Error && !("digest" in error)) {
      console.error("Email recovery failed", error.message);
      return { step: code === null ? "email" : "code", email, session: state.session, error: UNAVAILABLE };
    }
    throw error;
  }
}
