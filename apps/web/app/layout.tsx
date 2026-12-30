import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import tokens from "@anvil/ui/brand/tokens.json";
import "@anvil/ui/styles.css";

export const metadata: Metadata = {
  title: "anvil",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: tokens.color.light.surface.value },
    { media: "(prefers-color-scheme: dark)", color: tokens.color.dark.surface.value },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = (await cookies()).get("theme")?.value;
  return (
    <html lang="en" data-theme={theme === "dark" || theme === "light" ? theme : undefined}>
      <body>{children}</body>
    </html>
  );
}
