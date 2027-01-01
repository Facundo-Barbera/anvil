"use client";

import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import { LogIn } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

// Shows by itself once the client secret of the App is in AWS. The first time it leads to a passkey, for the next ones.
export function GitHubButton() {
  const [ready, setReady] = useState(false);
  const failed = useSearchParams()?.get("github") === "failed";

  useEffect(() => {
    // The backend on AWS answers it, and Vercel keeps the answer for a minute.
    fetch("/api/github/ready")
      .then((response) => response.json())
      .then((answer: { ready?: boolean }) => setReady(answer.ready === true))
      .catch(() => {});
  }, []);

  return (
    <>
      {ready && (
        <Button asChild>
          {/* Not a Link, which would ask for it before anybody clicks. */}
          <a href="/api/github/sign-in">
            <LogIn aria-hidden />
            Continue with GitHub
          </a>
        </Button>
      )}
      {failed && <Notice kind="error" title="GitHub did not sign you in. Try again." />}
    </>
  );
}
