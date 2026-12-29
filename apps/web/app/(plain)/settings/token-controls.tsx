"use client";

import { useState } from "react";
import { passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";
import { Icon } from "@/app/icons";
import { Notice } from "@/app/notice";
import { issueToken, revokeToken } from "./actions";
import styles from "./settings.module.css";

export function TokenControls({ clientId, active }: { clientId: string; active: boolean }) {
  const [pending, setPending] = useState<"issue" | "revoke" | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(kind: "issue" | "revoke", work: () => Promise<void>) {
    setPending(kind);
    setError(null);
    setToken(null);
    try {
      await work();
    } catch {
      setError("anvil could not be reached. Reload the page to see the current state.");
    }
    setPending(null);
  }

  const issue = () =>
    run("issue", async () => {
      const check = await browserClient().auth.signInWithPasskey();
      if (check.error) return setError(passkeyError(check.error));
      const result = await issueToken(clientId);
      if ("error" in result) return setError(result.error);
      setToken(result.token);
    });

  const revoke = () =>
    run("revoke", async () => {
      const result = await revokeToken(clientId);
      if (result.error) setError(result.error);
    });

  return (
    <>
      {token && (
        <>
          <Notice kind="warning">Copy this token now. anvil will not show it again.</Notice>
          <code className={styles.token}>{token}</code>
        </>
      )}
      <div className="actions">
        <button type="button" onClick={issue} disabled={pending !== null}>
          <Icon name="key" />
          {pending === "issue" ? "Waiting for your passkey" : active ? "Replace token" : "Issue token"}
        </button>
        {active && (
          <button type="button" onClick={revoke} disabled={pending !== null}>
            <Icon name="stopped" />
            {pending === "revoke" ? "Revoking" : "Revoke token"}
          </button>
        )}
      </div>
      {error && <Notice kind="error">{error}</Notice>}
    </>
  );
}
