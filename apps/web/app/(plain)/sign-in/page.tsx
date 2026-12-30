import { Card } from "@anvil/ui/card";
import { PageHeader } from "@anvil/ui/page-header";
import { PasskeyButton } from "@/app/passkey-button";
import { RecoveryForm } from "./recovery-form";

export default function SignIn() {
  return (
    <>
      <PageHeader title="Sign in to anvil" />
      <p className="text-sm text-muted-foreground">anvil runs coding agents that plan and build your software.</p>
      <Card>
        <PasskeyButton />
      </Card>
      <RecoveryForm />
    </>
  );
}
