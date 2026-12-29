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
});
