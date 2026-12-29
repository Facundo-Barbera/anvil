"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";
import { Icon } from "./icons";
import { Notice } from "./notice";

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
      <button type="button" className="primary" onClick={signIn} disabled={pending}>
        <Icon name="key" />
        {pending ? "Waiting for your passkey" : "Sign in with passkey"}
      </button>
      {error && <Notice kind="error">{error}</Notice>}
    </>
  );
}
