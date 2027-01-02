"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Notice } from "@anvil/ui/notice";
import { LogIn } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

// Shows by itself once the client secret of the App is in AWS. The first time it leads to a passkey, for the next ones.
export function GitHubButton() {
  const [ready, setReady] = useState(false);
  const ended = useSearchParams()?.get("github");

  useEffect(() => {
    // The backend answers it, and CloudFront keeps the answer for a minute.
    fetch("/api/github/ready")
      .then((response) => response.json())
      .then((answer: { ready?: boolean }) => setReady(answer.ready === true))
      .catch(() => {});
  }, []);

  return (
    <>
      {ready && (
        // Not a Link, which would ask for it before anybody clicks.
        <Button variant="secondary" render={<a href="/api/github/sign-in" />}>
          <LogIn aria-hidden />
          Continue with GitHub
        </Button>
      )}
      {ended === "failed" && <Notice kind="error" title="GitHub did not sign you in. Try again." />}
      {ended === "no-email" && (
        <Notice kind="error" title="GitHub did not show anvil a verified email address">
          Sign in with your passkey or with a code by email.
        </Notice>
      )}
    </>
  );
}
