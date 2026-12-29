import { Button } from "@anvil/ui/button";
import { Card } from "@anvil/ui/card";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, KeyRound, LogOut, Trash2 } from "lucide-react";
import Link from "next/link";
import { When } from "@/app/(app)/threads/when";
import { signOut } from "@/app/actions";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { removePasskey } from "./actions";
import { EnrollPasskey } from "./enroll-passkey";

export default async function Passkey() {
  const { access, email } = await requireAccess("code", "passkey");
  const supabase = await serverClient();
  const { data: passkeys, error } = await supabase.auth.passkey.list();

  return (
    <>
      <PageHeader title="Your passkeys" />
      <Card>
        <p>{email}</p>
        {error && <Notice kind="error" title="Your passkeys could not be loaded" />}
        {passkeys?.length === 0 && <p className="text-sm text-muted-foreground">You have no passkeys yet.</p>}
        {passkeys && passkeys.length > 0 && (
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
        <EnrollPasskey />
        {access === "passkey" ? (
          <Button asChild>
            <Link href="/">
              <ArrowLeft aria-hidden />
              Back to threads
            </Link>
          </Button>
        ) : (
          <form action={signOut}>
            <Button type="submit">
              <LogOut aria-hidden />
              Cancel and sign out
            </Button>
          </form>
        )}
      </Card>
    </>
  );
}
