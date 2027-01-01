import { App } from "aws-cdk-lib";
import { AnvilStack } from "../stacks/anvil";

const app = new App();

function required(name: string) {
  const value: unknown = app.node.tryGetContext(name);
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Missing context value ${name}. Pass it with -c ${name}=...`);
  }
  return value.trim();
}

new AnvilStack(app, "Anvil", {
  env: { region: "us-east-1" },
  terminationProtection: true,
  vercelTeam: required("vercelTeam"),
  vercelProject: required("vercelProject"),
  alertEmail: required("alertEmail"),
  appUrl: "https://anvil.bixku.dev",
  // For *.bixku.dev, made by hand because it waits for a record in Cloudflare. While the name pointed to Vercel, AWS could not
  // make one for it alone: the CAA records of Vercel do not allow Amazon.
  certificateArn: "arn:aws:acm:us-east-1:800407728644:certificate/c380cd63-976f-43b7-b943-6005b6a6df91",
});
