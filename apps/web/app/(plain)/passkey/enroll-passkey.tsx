"use client";

import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { addPasskey } from "@/lib/passkeys";
import { PasskeyButton } from "@/app/passkey-button";

// The page has the button to sign in by itself for who came with a code.
export function EnrollPasskey({ cameWithCode }: { cameWithCode: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<"ready" | "pending" | "saved">("ready");
  const [error, setError] = useState<string | null>(null);

  async function enroll() {
    setStep("pending");
    setError(null);
    const failure = await addPasskey();
    setError(failure);
    setStep(failure ? "ready" : "saved");
    if (!failure) router.refresh();
  }

  return (
    <>
      {step === "saved" ? (
        <>
          <Notice kind="info" title="Passkey saved">
            Sign in with it now to check that it works.
          </Notice>
          {!cameWithCode && <PasskeyButton />}
        </>
      ) : (
        <Button variant="primary" onClick={enroll} disabled={step === "pending"}>
          <KeyRound aria-hidden />
          {step === "pending" ? "Waiting for your passkey" : "Create passkey"}
        </Button>
      )}
      {error && <Notice kind="error" title={error} />}
    </>
  );
}
