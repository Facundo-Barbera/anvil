import { Card } from "@anvil/ui/card";
import { PageHeader } from "@anvil/ui/page-header";
import { PasskeyButton } from "@/app/passkey-button";
import { RecoveryForm } from "./recovery-form";

export default function SignIn() {
  return (
    <>
      <PageHeader title="Sign in to anvil" />
      <p className="text-sm text-muted-foreground">anvil is a software factory where coding agents run your tasks and you follow their work.</p>
      <Card>
        <PasskeyButton />
      </Card>
      <RecoveryForm />
    </>
  );
}
