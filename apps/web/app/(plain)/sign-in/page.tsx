import { Card } from "@anvil/ui/card";
import { PageHeader } from "@anvil/ui/page-header";
import { PasskeyButton } from "@/app/passkey-button";
import { ForgetWorker } from "./forget-worker";
import { RecoveryForm } from "./recovery-form";

export default function SignIn() {
  return (
    <>
      <PageHeader title="Sign in to anvil" />
      <p className="text-sm text-muted-foreground">anvil runs coding agents on machines of their own.</p>
      <Card>
        <PasskeyButton />
      </Card>
      <RecoveryForm />
      <ForgetWorker />
    </>
  );
}
