import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isMachines } from "@/app/api/internal/caller";
import { tickPath } from "@anvil/protocol";
import { readAccess, type Access } from "@/lib/access";
import { supabaseConfig } from "@/lib/supabase/config";
import { supabaseFetch } from "@/lib/supabase/fetch";

const checksItsOwnToken = (pathname: string) =>
  pathname === "/api/mcp" || pathname === "/api/e2e/session" || pathname.startsWith("/api/worker/");

function redirectFor(pathname: string, access: Access) {
  if (pathname === "/sign-in") return access === "passkey" ? "/" : null;
  if (access === "passkey") return null;
  if (access === "code") return pathname === "/passkey" ? null : "/passkey";
  return "/sign-in";
}

export async function proxy(request: NextRequest) {
  if (checksItsOwnToken(request.nextUrl.pathname)) return NextResponse.next();
  if (request.nextUrl.pathname === tickPath && isMachines(request.headers)) {
    return NextResponse.next({ request });
  }

  const { url, key } = supabaseConfig();
  let response = NextResponse.next({ request });

  const supabase = createServerClient(url, key, {
    global: { fetch: supabaseFetch },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(items, headers) {
        items.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        items.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers).forEach(([name, value]) => response.headers.set(name, value));
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  const { pathname } = request.nextUrl;
  const target = redirectFor(pathname, readAccess(data?.claims));
  if (!target) return response;

  const refusal =
    pathname === "/api" || pathname.startsWith("/api/")
      ? NextResponse.json({ code: "unauthorized" }, { status: 401 })
      : NextResponse.redirect(new URL(target, request.url), 303);

  response.cookies.getAll().forEach((cookie) => refusal.cookies.set(cookie));
  refusal.headers.set("Cache-Control", "private, no-store");
  return refusal;
}

export const config = {
  matcher: ["/((?!_next/static/|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|manifest\\.webmanifest$|icon-[a-z0-9-]+\\.png$).*)"],
};
