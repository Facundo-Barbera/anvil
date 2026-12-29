import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import tokens from "@anvil/ui/brand/tokens.json";
import "@anvil/ui/styles.css";
import "./globals.css";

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

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
