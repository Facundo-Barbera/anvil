"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

const FRESH_MS = 30_000;

// A page that was fetched ahead shows at once, and is brought up to date after that.
export function Revalidate({ at }: { at: number }) {
  const router = useRouter();
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    if (Date.now() - at > FRESH_MS) router.refresh();
  }, [at, router]);
  return null;
}
