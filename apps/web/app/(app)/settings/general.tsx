import { Button } from "@anvil/ui/button";
import { Card, CardFooter, CardTitle } from "@anvil/ui/card";
import { KeyRound, LogOut, Palette } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { signOut } from "@/app/actions";
import { Theme } from "./theme";

export async function General({ email }: { email: string }) {
  const current = (await cookies()).get("theme")?.value ?? "system";
  return (
    <>
      <Card>
        <CardTitle>
          <KeyRound aria-hidden />
          Your account
        </CardTitle>
        <p className="wrap-anywhere">Signed in with your passkey as {email}.</p>
        <CardFooter>
          <Button asChild>
            <Link href="/passkey">
              <KeyRound aria-hidden />
              Manage passkeys
            </Link>
          </Button>
          <form action={signOut}>
            <Button type="submit">
              <LogOut aria-hidden />
              Sign out
            </Button>
          </form>
        </CardFooter>
      </Card>
      <Card>
        <CardTitle>
          <Palette aria-hidden />
          Theme
        </CardTitle>
        <Theme saved={current} />
      </Card>
    </>
  );
}
