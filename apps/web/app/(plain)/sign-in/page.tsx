import { Card } from "@anvil/ui/card";
import { PageHeader } from "@anvil/ui/page-header";
import { PasskeyButton } from "@/app/passkey-button";
import { ForgetWorker } from "./forget-worker";
import { RecoveryForm } from "./recovery-form";

export default function SignIn() {
  return (
    <>
      <PageHeader title="Sign in to anvil" />
      <Card>
        <PasskeyButton />
      </Card>
      <RecoveryForm />
      <ForgetWorker />
    </>
  );
}
