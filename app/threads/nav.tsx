import Link from "next/link";
import styles from "./review.module.css";

export function Nav() {
  return (
    <nav className={styles.nav} aria-label="Main">
      <Link href="/">Home</Link>
      <Link href="/threads">Threads</Link>
      <Link href="/delegations">Delegations and audit log</Link>
    </nav>
  );
}
