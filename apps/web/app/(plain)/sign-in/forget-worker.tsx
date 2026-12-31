"use client";

import { useEffect } from "react";

async function forget() {
  if (!("serviceWorker" in navigator)) return;
  for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister();
  for (const name of await caches.keys()) await caches.delete(name);
}

// Another window that was opening during a sign-out can bring the service worker back. Whoever has no session has none.
// It waits for the files of this page, which the worker would keep otherwise.
export function ForgetWorker() {
  useEffect(() => {
    if (document.readyState === "complete") return void forget();
    addEventListener("load", forget, { once: true });
    return () => removeEventListener("load", forget);
  }, []);
  return null;
}
