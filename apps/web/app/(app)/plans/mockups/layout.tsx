import type { ReactNode } from "react";
import { Switcher } from "@/app/(mockups)/plans/mockups/switcher";

export default function MockupsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <Switcher inPage />
      {children}
    </>
  );
}
