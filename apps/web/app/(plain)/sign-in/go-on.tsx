"use client";

import { parseCookieHeader } from "@supabase/ssr";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { sessionIn } from "@/lib/session-cookie";

// Whoever is signed in already has nothing to do here. The page is a file, so it finds that out by itself.
export function GoOn() {
  const router = useRouter();
  useEffect(() => {
    const cookies = parseCookieHeader(document.cookie).map(({ name, value = "" }) => ({ name, value }));
    if (!sessionIn(cookies)) return;
    fetch("/api/session", { redirect: "manual" }).then(
      ({ ok }) => ok && router.replace("/"),
      () => {},
    );
  }, [router]);
  return null;
}
