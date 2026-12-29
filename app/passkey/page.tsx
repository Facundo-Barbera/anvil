import Link from "next/link";
import { requireAccess } from "@/lib/session";
import { signOut } from "../actions";
import { EnrollPasskey } from "./enroll-passkey";

export default async function Passkey() {
  const { access, email } = await requireAccess("code", "passkey");

  return (
    <>
      <h1>anvil</h1>
      <div className="stack">
        <h2>Set up your passkey</h2>
        <p>
          For {email}. Save it in 1Password. It replaces any passkey you saved before.
        </p>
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
