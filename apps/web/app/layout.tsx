import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import logoOnLight from "@anvil/ui/brand/bixku-logo-claro.svg";
import logoOnDark from "@anvil/ui/brand/bixku-logo-oscuro.svg";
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
      <body>
        <header className="site-header">
          <Link href="/" className="brand">
            <picture>
              <source media="(prefers-color-scheme: light)" srcSet={logoOnLight.src} />
              <img src={logoOnDark.src} alt="BiXKU" />
            </picture>
            <span>anvil</span>
          </Link>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
