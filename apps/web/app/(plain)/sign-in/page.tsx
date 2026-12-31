import { Card } from "@anvil/ui/card";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { Suspense } from "react";
import { PasskeyButton } from "@/app/passkey-button";
import { ForgetWorker } from "./forget-worker";
import { GitHubButton } from "./github-button";
import { RecoveryForm } from "./recovery-form";

export default async function SignIn({ searchParams }: PageProps<"/sign-in">) {
  const { github } = await searchParams;
  return (
    <>
      <PageHeader title="Sign in to anvil" />
      <Card>
        <PasskeyButton />
        <Suspense>
          <GitHubButton />
        </Suspense>
        {github === "failed" && <Notice kind="error" title="GitHub did not sign you in. Try again." />}
      </Card>
      <RecoveryForm />
      <ForgetWorker />
    </>
  );
}
