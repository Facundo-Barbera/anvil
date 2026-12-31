import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { readAccess, type Access } from "@/lib/access";
import { claimsOf } from "@/lib/claims";
import { supabaseConfig } from "@/lib/supabase/config";
import { supabaseFetch } from "@/lib/supabase/fetch";

function redirectFor(pathname: string, access: Access) {
  if (pathname === "/sign-in") return access === "passkey" ? "/" : null;
  if (access === "passkey") return null;
  if (access === "code") return pathname === "/passkey" ? null : "/passkey";
  return "/sign-in";
}

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const ask = async () => {
    const { url, key } = supabaseConfig();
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
    return (await supabase.auth.getClaims()).data?.claims;
  };

  const target = redirectFor(request.nextUrl.pathname, readAccess(await claimsOf(request.cookies.getAll(), ask)));
  if (!target) return response;

  const refusal = NextResponse.redirect(new URL(target, request.url), 303);
  response.cookies.getAll().forEach((cookie) => refusal.cookies.set(cookie));
  refusal.headers.set("Cache-Control", "private, no-store");
  return refusal;
}

// Every route under /api asks who calls by itself, so this would only do the same work twice.
export const config = {
  matcher: ["/((?!api/|_next/static/|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|manifest\\.webmanifest$|sw\\.js$|icon-[a-z0-9-]+\\.png$).*)"],
};
