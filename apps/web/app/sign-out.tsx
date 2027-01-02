"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Notice } from "@anvil/ui/notice";
import { LogOut } from "lucide-react";
import { useState } from "react";

export function SignOut({ children }: { children: string }) {
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);

  // The answer also clears what this browser kept of anvil. Loading the next page clears what this one still knows.
  async function leave() {
    setLeaving(true);
    setFailed(false);
    // Once the worker is gone, nothing finds them any more.
    const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
    const notifications = (await registration?.getNotifications()) ?? [];
    const response = await fetch("/api/session", { method: "DELETE" }).catch(() => null);
    if (!response?.ok) {
      setLeaving(false);
      return setFailed(true);
    }
    for (const notification of notifications) notification.close();
    location.replace("/sign-in");
  }

  return (
    <>
      <Button variant="secondary" onClick={() => void leave()} disabled={leaving}>
        <LogOut aria-hidden />
        {children}
      </Button>
      {failed && <Notice kind="error" title="You are still signed in. anvil could not be reached. Try again." />}
    </>
  );
}
