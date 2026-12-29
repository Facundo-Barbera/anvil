"use client";

import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";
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
          <Notice kind="info" title="Passkey saved">
            Sign in with it now to check that it works.
          </Notice>
          <PasskeyButton />
        </>
      ) : (
        <Button variant="default" onClick={enroll} disabled={step === "pending"}>
          <KeyRound aria-hidden />
          {step === "pending" ? "Waiting for your passkey" : "Create passkey"}
        </Button>
      )}
      {error && <Notice kind="error" title={error} />}
    </>
  );
}
