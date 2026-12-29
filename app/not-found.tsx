import Link from "next/link";
import { Icon } from "./icons";

export default function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <div className="stack">
        <p>This page or thread does not exist.</p>
        <p>
          <Link href="/" className="icon-link">
            <Icon name="back" />
            Back to home
          </Link>
        </p>
      </div>
    </>
  );
}
