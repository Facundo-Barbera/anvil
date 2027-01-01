import { Card } from "@anvil/ui/card";
import { PageHeader } from "@anvil/ui/page-header";
import { Suspense } from "react";
import { ForgetWorker } from "./forget-worker";
import { GitHubButton } from "./github-button";
import { GoOn } from "./go-on";
import { PasskeyForm } from "./passkey-form";
import { RecoveryForm } from "./recovery-form";

// A file, so that it asks nothing of the database. The load balancer asks for it every few seconds to see that the website is well.
export const dynamic = "error";

export default function SignIn() {
  return (
    <>
      <PageHeader title="Sign in to anvil" />
      <Card>
        <PasskeyForm />
        <Suspense>
          <GitHubButton />
        </Suspense>
      </Card>
      <RecoveryForm />
      <ForgetWorker />
      <GoOn />
    </>
  );
}
