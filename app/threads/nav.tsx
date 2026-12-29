import Link from "next/link";
import { Icon } from "@/app/icons";
import styles from "./review.module.css";

const pages = [
  { href: "/", label: "Home", icon: "home" },
  { href: "/threads", label: "Threads", icon: "threads" },
  { href: "/delegations", label: "Delegations and audit log", icon: "bot" },
  { href: "/settings", label: "Settings", icon: "settings" },
] as const;

type Props = { current?: (typeof pages)[number]["href"]; inside?: boolean };

export function Nav({ current, inside }: Props) {
  return (
    <nav className={styles.nav} aria-label="Main">
      {pages.map(({ href, label, icon }) => (
        <Link key={href} href={href} aria-current={href === current ? (inside ? "true" : "page") : undefined}>
          <Icon name={icon} />
          {label}
        </Link>
      ))}
    </nav>
  );
}
