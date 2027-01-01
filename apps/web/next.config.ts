import path from "node:path";
import type { NextConfig } from "next";

// The cookies of a session, by the names that Supabase gives them, where a long one is in parts, and the one with Cognito.
function sessionCookies() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) return null;
  const name = `sb-${new URL(url).hostname.split(".")[0]}-auth-token`;
  return [name, `${name}.0`, "__Host-anvil-renewal"].map((key) => ({ type: "cookie" as const, key }));
}

const root = path.join(import.meta.dirname, "../..");

const nextConfig: NextConfig = {
  // What the container runs. See the Dockerfile.
  output: "standalone",
  outputFileTracingRoot: root,
  poweredByHeader: false,
  transpilePackages: ["@anvil/server", "@anvil/ui"],
  // The engine of the recipes loads a .wasm file next to it, so it stays as it is and that file is copied along.
  serverExternalPackages: ["quickjs-emscripten-core", "@jitl/quickjs-wasmfile-release-sync"],
  experimental: { serverActions: { bodySizeLimit: "4.5mb" }, staleTimes: { dynamic: 300 } },
  turbopack: { root },
  async redirects() {
    const missing = sessionCookies();
    return [
      // Who has no session goes to the sign-in without asking anything. proxy.ts checks those who have one.
      ...(missing
        ? [{ source: "/:page((?!api/|_next/|sign-in$|.*\\.(?:ico|svg|png|webmanifest|js)$).*)", missing, destination: "/sign-in", statusCode: 303 as const }]
        : []),
      // Pages from before they asked the database themselves load again when an answer comes from elsewhere.
      { source: "/api/look", destination: "/manifest.webmanifest", permanent: false },
      { source: "/threads/new", destination: "/threads", permanent: false },
      { source: "/delegations", destination: "/settings/write", permanent: true },
      { source: "/settings/environments", destination: "/settings/write", permanent: true },
      { source: "/bots", has: [{ type: "query", key: "tab", value: "(?<tab>\\w+)" }], destination: "/settings/:tab", permanent: true },
      { source: "/bots", destination: "/settings/tokens", permanent: true },
      { source: "/approvals/:thread*", destination: "/plans/:thread*", permanent: true },
    ];
  },
};

export default nextConfig;
