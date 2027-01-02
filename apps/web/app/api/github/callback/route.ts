import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { finishSignIn } from "@/lib/github/sign-in";
import { SIGN_IN_COOKIE } from "../cookie";

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const jar = await cookies();
  const kept = jar.get(SIGN_IN_COOKIE)?.value ?? "";
  jar.delete({ name: SIGN_IN_COOKIE, path: "/api/github" });
  const ended = await finishSignIn({ code: searchParams.get("code") ?? "", state: searchParams.get("state") ?? "", kept }).catch((error) => {
    console.error("The sign-in with GitHub failed", error instanceof Error ? error.message : "unknown");
    return "failed" as const;
  });
  redirect(ended === "done" ? "/passkey" : `/sign-in?github=${ended}`);
}
