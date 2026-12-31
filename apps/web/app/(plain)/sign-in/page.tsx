import { Card } from "@anvil/ui/card";
import { PageHeader } from "@anvil/ui/page-header";
import { PasskeyButton } from "@/app/passkey-button";
import { RecoveryForm } from "./recovery-form";

export default function SignIn() {
  return (
    <>
      <div className="grid gap-2">
        <PageHeader title="Sign in to anvil" />
        <p className="text-muted-foreground">anvil is a software factory where agents work on your tasks and deliver the results.</p>
      </div>
      <Card>
        <PasskeyButton />
      </Card>
      <RecoveryForm />
    </>
  );
}
