"use client";

import { useSyncExternalStore } from "react";

const isPhone = () => getComputedStyle(document.documentElement).getPropertyValue("--phone").trim() === "1";

function subscribe(changed: () => void) {
  addEventListener("resize", changed);
  return () => removeEventListener("resize", changed);
}

// Whether the layout for phones is on, as the variant in styles.css decides it.
export const usePhone = () => useSyncExternalStore(subscribe, isPhone, () => false);
