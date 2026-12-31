import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { beginSignIn } from "@/lib/github/sign-in";
import { SIGN_IN_COOKIE } from "../cookie";

export async function GET() {
  const begun = await beginSignIn();
  if (!begun) redirect("/sign-in");
  // Lax, because GitHub sends the browser back here.
  (await cookies()).set(SIGN_IN_COOKIE, begun.kept, { httpOnly: true, secure: true, sameSite: "lax", path: "/api/github", maxAge: 600 });
  redirect(begun.url);
}
