"use client";

import { parseCookieHeader } from "@supabase/ssr";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { POOL } from "@/lib/cognito/switch";
import { sessionIn } from "@/lib/session-cookie";

// Whoever is signed in already has nothing to do here. The page is a file, so it finds that out by itself.
export function GoOn() {
  const router = useRouter();
  useEffect(() => {
    // No page can read the session of Cognito, so the server is always asked.
    const cookies = POOL ? [] : parseCookieHeader(document.cookie).map(({ name, value = "" }) => ({ name, value }));
    if (!POOL && !sessionIn(cookies)) return;
    fetch("/api/session", { redirect: "manual" }).then(
      ({ ok }) => ok && router.replace("/"),
      () => {},
    );
  }, [router]);
  return null;
}
