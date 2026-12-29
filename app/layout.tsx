import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import logoOnLight from "@/brand/bixku-logo-claro.svg";
import logoOnDark from "@/brand/bixku-logo-oscuro.svg";
import tokens from "@/brand/tokens.json";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@/brand/tokens.css";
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
