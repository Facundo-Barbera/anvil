"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

// Whoever is signed in already has nothing to do here. The page is a file, so it finds that out by itself.
export function GoOn() {
  const router = useRouter();
  useEffect(() => {
    // No page can read the cookies of a session, so the server is always asked.
    fetch("/api/session", { redirect: "manual" }).then(
      ({ ok }) => ok && router.replace("/"),
      () => {},
    );
  }, [router]);
  return null;
}
