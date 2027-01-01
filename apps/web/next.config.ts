import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  transpilePackages: ["@anvil/server", "@anvil/ui"],
  // The engine of the recipes loads a .wasm file next to it, so it stays as it is and that file is copied along.
  serverExternalPackages: ["quickjs-emscripten-core", "@jitl/quickjs-wasmfile-release-sync"],
  experimental: { serverActions: { bodySizeLimit: "4.5mb" }, staleTimes: { dynamic: 300 } },
  turbopack: { root: path.join(import.meta.dirname, "../..") },
  async redirects() {
    return [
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
  // The backend on AWS answers these. Vercel sends them on by itself, without starting a function, so nobody has to learn
  // another address. An answer has to begin within 120 s.
  async rewrites() {
    const backend = process.env.ANVIL_AWS_BACKEND_URL;
    if (!backend) return [];
    return ["/api/mcp", "/api/worker/:action", "/api/proxy/:path*", "/api/webhooks/github", "/api/servers/:action(boot|report)"].map(
      (source) => ({ source, destination: new URL(source.replace(/\(.*\)/, ""), backend).href }),
    );
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      // How a bot signs in. AWS gives this header another name on the way.
      { source: "/api/mcp", headers: [{ key: "WWW-Authenticate", value: "Bearer" }] },
    ];
  },
};

export default nextConfig;
