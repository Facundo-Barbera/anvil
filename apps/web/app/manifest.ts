import type { MetadataRoute } from "next";
import tokens from "@anvil/ui/brand/tokens.json";

// Puts anvil on the home screen of a phone, in a window of its own.
export default function manifest(): MetadataRoute.Manifest {
  const { page, surface } = tokens.color.dark;
  return {
    id: "/",
    name: "anvil",
    short_name: "anvil",
    description: "Threads that work on machines of their own",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: page.value,
    theme_color: surface.value,
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
