import { Button } from "@anvil/ui/button";
import { Card, CardFooter, CardTitle } from "@anvil/ui/card";
import { Archive, KeyRound, LogOut, Palette } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { signOut } from "@/app/actions";
import { settleAfterDays } from "@/lib/threads/settling";
import { SettleAfter } from "./settle-after";
import { Theme } from "./theme";

export async function General({ id, email }: { id: string; email: string }) {
  const [jar, days] = await Promise.all([cookies(), settleAfterDays(id)]);
  const current = jar.get("theme")?.value ?? "system";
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
            <Link href="/passkey" prefetch={false}>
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
          <Archive aria-hidden />
          Settled threads
        </CardTitle>
        <p className="max-w-[72ch] text-muted-foreground">
          A thread that ended moves to Settled when its change is merged, or after days without activity. Search still
          finds it, and a message brings it back.
        </p>
        <SettleAfter saved={days} />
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
