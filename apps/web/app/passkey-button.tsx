"use client";

import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { NOT_ANSWERING, passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";

// By then the first page is there, or anvil does not answer.
const OPENS_WITHIN_MS = 15_000;

export function PasskeyButton() {
  const router = useRouter();
  const [step, setStep] = useState<"ready" | "pending" | "opening">("ready");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (step !== "opening") return;
    const timer = setTimeout(() => {
      setStep("ready");
      setError("You are signed in, but anvil is not answering. Try again in a moment.");
    }, OPENS_WITHIN_MS);
    return () => clearTimeout(timer);
  }, [step]);

  async function signIn() {
    setStep("pending");
    setError(null);
    try {
      const result = await browserClient().auth.signInWithPasskey();
      if (!result.error) {
        setStep("opening");
        router.replace("/");
        return;
      }
      setError(passkeyError(result.error));
    } catch {
      setError(NOT_ANSWERING);
    }
    setStep("ready");
  }

  return (
    <>
      <Button variant="primary" onClick={signIn} disabled={step !== "ready"}>
        <KeyRound aria-hidden />
        {step === "pending" ? "Waiting for your passkey" : step === "opening" ? "Opening anvil" : "Sign in with passkey"}
      </Button>
      {error && <Notice kind="error" title={error} />}
    </>
  );
}
