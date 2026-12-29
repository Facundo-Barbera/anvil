import Link from "next/link";
import { requireAccess } from "@/lib/session";
import { signOut } from "./actions";
import { Icon } from "./icons";
import { Nav } from "./threads/nav";
import styles from "./threads/review.module.css";

export default async function Home() {
  const { email } = await requireAccess("passkey");

  return (
    <div className={styles.wide}>
      <Nav current="/" />
      <h1>Home</h1>
      <div className="stack panel">
        <h2>Signed in with your passkey</h2>
        <p>{email}</p>
        <p>
          <Link href="/passkey" className="icon-link">
            <Icon name="key" />
            Manage passkeys
          </Link>
        </p>
        <form action={signOut}>
          <button type="submit">
            <Icon name="leave" />
            Sign out
          </button>
        </form>
      </div>
    </div>
  );
}
