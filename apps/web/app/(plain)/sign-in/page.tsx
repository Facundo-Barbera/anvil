import { Card } from "@anvil/ui/card";
import { PageHeader } from "@anvil/ui/page-header";
import { PasskeyButton } from "@/app/passkey-button";
import { RecoveryForm } from "./recovery-form";

export default function SignIn() {
  return (
    <>
      <PageHeader title="Sign in to anvil" />
      <p className="text-sm text-muted-foreground">anvil is a software factory where agents plan and build, and you review their work.</p>
      <Card>
        <PasskeyButton />
      </Card>
      <RecoveryForm />
    </>
  );
}
