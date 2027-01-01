import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { readAccess, type Access } from "@/lib/access";
import { claimsOf, type Claims } from "@/lib/claims";
import { notAnswering } from "@/lib/not-answering";
import { supabaseConfig } from "@anvil/server/supabase/config";
import { supabaseFetch } from "@anvil/server/supabase/fetch";

function redirectFor(pathname: string, access: Access) {
  if (access === "passkey") return null;
  if (access === "code") return pathname === "/passkey" ? null : "/passkey";
  return "/sign-in";
}

function withCookies(answer: NextResponse, { cookies }: NextResponse) {
  cookies.getAll().forEach((cookie) => answer.cookies.set(cookie));
  return answer;
}

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });

  const connect = () => {
    const { url, key } = supabaseConfig();
    return createServerClient(url, key, {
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
  };

  let claims: Claims | undefined;
  try {
    claims = await claimsOf(request.cookies.getAll(), connect);
  } catch (error) {
    // Whatever it was, an error that leaves here is a plain text to the person.
    console.error(error instanceof Error ? error.message : "The session could not be checked");
    // A session that was renewed on the way goes with it. The one before it is no longer good.
    return withCookies(notAnswering(), response);
  }
  const target = redirectFor(request.nextUrl.pathname, readAccess(claims));
  if (!target) return response;

  const refusal = NextResponse.redirect(new URL(target, request.url), 303);
  refusal.headers.set("Cache-Control", "private, no-store");
  return withCookies(refusal, response);
}

// Every route under /api asks who calls by itself, so this would only do the same work twice. The sign-in is a file, and who
// has no session at all gets there without this: see redirects in next.config.ts.
export const config = {
  matcher: ["/((?!api/|sign-in$|_next/static/|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|manifest\\.webmanifest$|sw\\.js$|icon-[a-z0-9-]+\\.png$).*)"],
};
