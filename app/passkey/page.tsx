import Link from "next/link";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { signOut } from "../actions";
import { Icon } from "../icons";
import { Notice } from "../notice";
import { removePasskey } from "./actions";
import { EnrollPasskey } from "./enroll-passkey";

export default async function Passkey() {
  const { access, email } = await requireAccess("code", "passkey");
  const supabase = await serverClient();
  const { data: passkeys, error } = await supabase.auth.passkey.list();

  return (
    <>
      <h1>anvil</h1>
      <div className="stack">
        <h2>Your passkeys</h2>
        <p>{email}</p>
        {error && <Notice kind="error">Your passkeys could not be loaded.</Notice>}
        {passkeys?.length === 0 && <p className="soft">You have no passkeys yet.</p>}
        {passkeys && passkeys.length > 0 && (
          <ul className="passkeys">
            {passkeys.map(({ id, friendly_name, created_at }) => (
              <li key={id}>
                <Icon name="key" />
                <span>
                  {friendly_name || "Passkey"}
                  <small>Added {created_at.slice(0, 10)}</small>
                </span>
                {passkeys.length > 1 && (
                  <form action={removePasskey}>
                    <input type="hidden" name="id" value={id} />
                    <button type="submit" aria-label={`Remove ${friendly_name || "passkey"}, added ${created_at.slice(0, 10)}`}>
                      Remove
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
        <EnrollPasskey />
        {access === "passkey" ? (
          <p>
            <Link href="/">Back</Link>
          </p>
        ) : (
          <form action={signOut}>
            <button type="submit">Cancel and sign out</button>
          </form>
        )}
      </div>
    </>
  );
}
