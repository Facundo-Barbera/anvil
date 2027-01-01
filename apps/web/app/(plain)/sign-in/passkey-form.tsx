"use client";

import { Field, Input } from "@anvil/ui/field";
import { useState, useSyncExternalStore } from "react";
import { PasskeyButton } from "@/app/passkey-button";
import { EMAIL_COOKIE, POOL } from "@/lib/cognito/switch";

const never = () => () => {};

function rememberedEmail() {
  const [, value = ""] = document.cookie.split("; ").map((cookie) => cookie.split("=")).find(([name]) => name === EMAIL_COOKIE) ?? [];
  return decodeURIComponent(value);
}

// Cognito looks for a passkey only by the address of its person. This browser remembers the last one.
export function PasskeyForm() {
  const remembered = useSyncExternalStore(never, rememberedEmail, () => "");
  const [typed, setTyped] = useState<string>();
  if (!POOL) return <PasskeyButton />;
  const email = typed ?? remembered;
  return (
    <form onSubmit={(event) => event.preventDefault()} className="grid gap-4">
      <Field label="Email">
        <Input name="passkey-email" type="email" autoComplete="username webauthn" value={email} onChange={({ target }) => setTyped(target.value)} />
      </Field>
      <PasskeyButton email={email.trim()} />
    </form>
  );
}
