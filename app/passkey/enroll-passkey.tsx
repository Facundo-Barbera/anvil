"use client";

import { useState } from "react";
import { passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";
import { Icon } from "../icons";
import { Notice } from "../notice";
import { PasskeyButton } from "../passkey-button";

async function removeOthers(keepId: string) {
  const { passkey } = browserClient().auth;
  const { data, error } = await passkey.list();
  if (error) return false;

  const results = await Promise.all(
    data.filter(({ id }) => id !== keepId).map(({ id }) => passkey.delete({ passkeyId: id })),
  );
  return results.every((result) => !result.error);
}

export function EnrollPasskey() {
  const [step, setStep] = useState<"ready" | "pending" | "saved">("ready");
  const [error, setError] = useState<string | null>(null);

  async function enroll() {
    setStep("pending");
    setError(null);
    try {
      const { data, error: failure } = await browserClient().auth.registerPasskey();
      if (failure) {
        setError(passkeyError(failure));
        setStep("ready");
        return;
      }
      setStep("saved");
      if (!(await removeOthers(data.id))) {
        setError("The new passkey is saved, but an older one could not be removed.");
      }
    } catch {
      setError("anvil could not reach the sign-in service. Try again.");
      setStep((current) => (current === "saved" ? "saved" : "ready"));
    }
  }

  return (
    <>
      {step === "saved" ? (
        <>
          <Notice kind="info">Passkey saved. Sign in with it to open anvil.</Notice>
          <PasskeyButton />
        </>
      ) : (
        <button type="button" className="primary" onClick={enroll} disabled={step === "pending"}>
          <Icon name="key" />
          {step === "pending" ? "Waiting for your passkey" : "Create passkey"}
        </button>
      )}
      {error && <Notice kind="error">{error}</Notice>}
    </>
  );
}
