"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";
import { Icon } from "@/app/icons";
import { Notice } from "@/app/notice";
import { PasskeyButton } from "@/app/passkey-button";

export function EnrollPasskey() {
  const router = useRouter();
  const [step, setStep] = useState<"ready" | "pending" | "saved">("ready");
  const [error, setError] = useState<string | null>(null);

  async function enroll() {
    setStep("pending");
    setError(null);
    try {
      const { error: failure } = await browserClient().auth.registerPasskey();
      if (failure) {
        setError(passkeyError(failure));
        setStep("ready");
        return;
      }
      setStep("saved");
      router.refresh();
    } catch {
      setError("anvil could not reach the sign-in service. Try again.");
      setStep("ready");
    }
  }

  return (
    <>
      {step === "saved" ? (
        <>
          <Notice kind="success">Passkey saved. Sign in with it now to check that it works.</Notice>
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
