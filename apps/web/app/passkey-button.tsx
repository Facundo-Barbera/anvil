"use client";

import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { signInWithPasskey } from "@/lib/passkeys";

// By then the first page is there, or anvil does not answer.
const OPENS_WITHIN_MS = 15_000;

// Without an address it asks the person who is signed in.
export function PasskeyButton({ email }: { email?: string }) {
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
    const failure = await signInWithPasskey(email);
    setError(failure);
    setStep(failure ? "ready" : "opening");
    if (!failure) router.replace("/");
  }

  return (
    <>
      <Button variant="primary" onClick={signIn} disabled={step !== "ready" || email === ""}>
        <KeyRound aria-hidden />
        {step === "pending" ? "Waiting for your passkey" : step === "opening" ? "Opening anvil" : "Sign in with passkey"}
      </Button>
      {error && <Notice kind="error" title={error} />}
    </>
  );
}
