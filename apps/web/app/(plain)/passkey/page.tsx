import { Button } from "@anvil/ui/button";
import { Card } from "@anvil/ui/card";
import { Item, ItemList } from "@anvil/ui/item-list";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, KeyRound, Trash2 } from "lucide-react";
import Link from "next/link";
import { When } from "@/app/(app)/threads/when";
import { PasskeyButton } from "@/app/passkey-button";
import { SignOut } from "@/app/sign-out";
import { listPasskeys } from "@/lib/cognito/sign-in";
import { POOL } from "@/lib/cognito/switch";
import { requireAccess } from "@/lib/session";
import { adminClient } from "@anvil/server/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import { removePasskey } from "./actions";
import { EnrollPasskey } from "./enroll-passkey";

async function passkeysOfSupabase() {
  const { data, error } = await (await serverClient()).auth.passkey.list();
  if (error) throw new Error(`The passkeys could not be loaded: ${error.code ?? error.name}`);
  return data;
}

export default async function Passkey() {
  const { access, email, id: userId } = await requireAccess("code", "passkey");
  const [passkeys, { data: person, error: unknown }] = await Promise.all([
    POOL ? listPasskeys() : passkeysOfSupabase(),
    adminClient().from("people").select("github_login").eq("user_id", userId).maybeSingle<{ github_login: string | null }>(),
  ]);
  if (unknown) throw new Error(`The person could not be loaded: ${unknown.code}`);

  return (
    <>
      <PageHeader title="Your passkeys" />
      <Card>
        <p>{person?.github_login ? `@${person.github_login}` : email}</p>
        {passkeys.length === 0 && <p className="text-sm text-muted-foreground">You have no passkeys yet.</p>}
        {passkeys.length > 0 && (
          <ItemList>
            {passkeys.map(({ id, friendly_name, created_at }) => (
              <Item
                key={id}
                icon={KeyRound}
                title={friendly_name || "Passkey"}
                action={
                  passkeys.length > 1 && (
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
        <EnrollPasskey />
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
