"use client";

import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";

export function PasskeyButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn() {
    setPending(true);
    setError(null);
    try {
      const result = await browserClient().auth.signInWithPasskey();
      if (!result.error) {
        router.replace("/");
        return;
      }
      setError(passkeyError(result.error));
    } catch {
      setError("anvil could not reach the sign-in service. Try again.");
    }
    setPending(false);
  }

  return (
    <>
      <Button variant="primary" onClick={signIn} disabled={pending}>
        <KeyRound aria-hidden />
        {pending ? "Waiting for your passkey" : "Sign in with passkey"}
      </Button>
      {error && <Notice kind="error" title={error} />}
    </>
  );
}
