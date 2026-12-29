import Link from "next/link";
import { requireAccess } from "@/lib/session";
import { signOut } from "./actions";
import { Icon } from "./icons";

export default async function Home() {
  const { email } = await requireAccess("passkey");

  return (
    <>
      <h1>anvil</h1>
      <div className="stack">
        <h2>Signed in with your passkey</h2>
        <p>{email}</p>
        <p>
          <Link href="/threads">Threads</Link>
        </p>
        <p>
          <Link href="/settings">Settings</Link>
        </p>
        <p>
          <Link href="/passkey">Manage passkeys</Link>
        </p>
        <form action={signOut}>
          <button type="submit">
            <Icon name="leave" />
            Sign out
          </button>
        </form>
      </div>
    </>
  );
}
