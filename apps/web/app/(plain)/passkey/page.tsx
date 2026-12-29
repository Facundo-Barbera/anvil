import Link from "next/link";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { signOut } from "@/app/actions";
import { Icon } from "@/app/icons";
import { Notice } from "@/app/notice";
import { removePasskey } from "./actions";
import { EnrollPasskey } from "./enroll-passkey";

export default async function Passkey() {
  const { access, email } = await requireAccess("code", "passkey");
  const supabase = await serverClient();
  const { data: passkeys, error } = await supabase.auth.passkey.list();

  return (
    <>
      <h1>Your passkeys</h1>
      <div className="stack panel">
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
                      <Icon name="remove" />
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
            <Link href="/" className="icon-link">
              <Icon name="back" />
              Back to home
            </Link>
          </p>
        ) : (
          <form action={signOut}>
            <button type="submit">
              <Icon name="leave" />
              Cancel and sign out
            </button>
          </form>
        )}
      </div>
    </>
  );
}
