import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import tokens from "@anvil/ui/brand/tokens.json";
import "@anvil/ui/styles.css";
import { THEME } from "@/lib/theme";

export const metadata: Metadata = {
  title: "anvil",
  robots: { index: false, follow: false },
  appleWebApp: { title: "anvil" },
};

export const viewport: Viewport = {
  viewportFit: "cover",
  // The keyboard takes its room from the page and not from what it covers. An iPhone ignores this, see app-shell.tsx.
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: tokens.color.light.surface.value },
    { media: "(prefers-color-scheme: dark)", color: tokens.color.dark.surface.value },
  ],
};

// Before the first picture, so that it has the right colors. The server does not look, so that a page can be a file.
const SCRIPT = `{const theme=${THEME}.exec(document.cookie)?.[1];if(theme)document.documentElement.dataset.theme=theme}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
