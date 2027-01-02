import { Button } from "@anvil/ui/button";
import { Card } from "@anvil/ui/card";
import { Notice } from "@anvil/ui/notice";
import { Item, ItemList } from "@anvil/ui/item-list";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, KeyRound, Trash2 } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { When } from "@/app/(app)/threads/when";
import { PasskeyButton } from "@/app/passkey-button";
import { SignOut } from "@/app/sign-out";
import { listPasskeys } from "@/lib/cognito/sign-in";
import { isRefusal } from "@/lib/cognito/pool";
import { POOL } from "@/lib/cognito/switch";
import { requireAccess } from "@/lib/session";
import { findPerson } from "@anvil/server/people";
import { serverClient } from "@/lib/supabase/server";
import { removePasskey } from "./actions";
import { EnrollPasskey } from "./enroll-passkey";

async function passkeysOfSupabase() {
  const { data, error } = await (await serverClient()).auth.passkey.list();
  if (error) throw new Error(`The passkeys could not be loaded: ${error.code ?? error.name}`);
  return data;
}

// Null when Cognito did not answer. A token can outlive its session for up to an hour, such as in an app that copied it from
// the browser before the sign-out, and only Cognito knows that it ended.
async function passkeysOfCognito() {
  try {
    return await listPasskeys();
  } catch (error) {
    if (isRefusal(error)) redirect("/sign-in");
    console.error("The passkeys could not be loaded", error instanceof Error ? error.name : "unknown");
    return null;
  }
}

export default async function Passkey() {
  const { access, email, id: userId } = await requireAccess("code", "passkey");
  const [found, person] = await Promise.all([POOL ? passkeysOfCognito() : passkeysOfSupabase(), findPerson(userId)]);

  const passkeys = found ?? [];

  return (
    <>
      <PageHeader title="Your passkeys" />
      <Card>
        <p>{person?.github_login ? `@${person.github_login}` : email}</p>
        {!found && <Notice kind="error" title="Your passkeys could not be loaded. The sign-in service did not answer. Try again in a moment." />}
        {found?.length === 0 && <p className="text-sm text-muted-foreground">You have no passkeys yet.</p>}
        {passkeys.length > 0 && (
          <ItemList>
            {passkeys.map(({ id, friendly_name, created_at }) => (
              <Item
                key={id}
                icon={KeyRound}
                title={friendly_name || "Passkey"}
                action={
                  (POOL || passkeys.length > 1) && (
                    <form action={removePasskey}>
                      <input type="hidden" name="id" value={id} />
                      <Button
                        type="submit"
                        aria-label={`Remove ${friendly_name || "passkey"}, added ${created_at.slice(0, 10)}`}
                      >
                        <Trash2 aria-hidden />
                        Remove
                      </Button>
                    </form>
                  )
                }
              >
                <p className="text-sm text-muted-foreground">
                  Added <When at={created_at} show="day" />
                </p>
              </Item>
            ))}
          </ItemList>
        )}
        {access === "code" && passkeys.length > 0 && <PasskeyButton />}
        <EnrollPasskey cameWithCode={access === "code"} />
        {access === "passkey" ? (
          <Button asChild>
            <Link href="/">
              <ArrowLeft aria-hidden />
              Back to threads
            </Link>
          </Button>
        ) : (
          <SignOut>Cancel and sign out</SignOut>
        )}
      </Card>
    </>
  );
}
