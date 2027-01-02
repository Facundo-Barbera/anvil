import { Button } from "@anvil/ui/components/ui/button";
import { Card, CardFooter, CardTitle } from "@anvil/ui/card";
import { Input } from "@anvil/ui/components/ui/input";
import { Field } from "@anvil/ui/field";
import { Archive, Bell, KeyRound, Mail, Palette } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { SignOut } from "@/app/sign-out";
import { noticeEmailOf } from "@/lib/people";
import { settleAfterDays } from "@anvil/server/threads/settling";
import { ActionDialog } from "../action-dialog";
import { saveNoticeEmail } from "./actions";
import { Notifications } from "./notifications";
import { SettleAfter } from "./settle-after";
import { Theme } from "./theme";

export async function General({ id, email }: { id: string; email: string }) {
  const [jar, days, noticeEmail] = await Promise.all([cookies(), settleAfterDays(id), noticeEmailOf(id)]);
  const current = jar.get("theme")?.value ?? "system";
  return (
    <>
      <Card>
        <CardTitle>
          <KeyRound aria-hidden />
          Your account
        </CardTitle>
        <p className="wrap-anywhere">Signed in as {email}.</p>
        <CardFooter>
          <Button variant="secondary" render={<Link href="/passkey" prefetch={false} />}>
            <KeyRound aria-hidden />
            Manage passkeys
          </Button>
          <SignOut>Sign out</SignOut>
        </CardFooter>
      </Card>
      <Card>
        <CardTitle>
          <Bell aria-hidden />
          Notifications
        </CardTitle>
        <p className="max-w-[72ch] text-muted-foreground">
          Tells you when a thread or a flow finishes, fails or needs you, unless you are looking at it. It works in this
          browser while anvil is open, also in the background, and can be a minute late.
        </p>
        <Notifications />
      </Card>
      <Card>
        <CardTitle>
          <Mail aria-hidden />
          Email
        </CardTitle>
        <p className="max-w-[72ch] text-muted-foreground">
          anvil writes to you when a thread has worked for 4 hours or its work could not be saved.
        </p>
        <p className="wrap-anywhere">{noticeEmail ? `It writes to ${noticeEmail}.` : "It has no address, so it writes to nobody."}</p>
        <CardFooter>
          <ActionDialog
            trigger="Change address"
            icon={<Mail aria-hidden />}
            title="Address for emails"
            description="Leave it empty to get no emails."
            confirm="Save address"
            action={saveNoticeEmail}
          >
            <Field label="Email" note="optional">
              <Input type="email" name="email" defaultValue={noticeEmail ?? ""} autoComplete="email" />
            </Field>
          </ActionDialog>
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
