import { App } from "aws-cdk-lib";
import type { ArtifactStorageChoice } from "../contracts/artifact-storage";
import { AnvilStack } from "../stacks/anvil";

const app = new App();

function required(name: string) {
  const value: unknown = app.node.tryGetContext(name);
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Missing context value ${name}. Pass it with -c ${name}=...`);
  }
  return value.trim();
}

function artifactStorage(): ArtifactStorageChoice {
  const value: unknown = app.node.tryGetContext("artifactStorage") ?? "undecided";
  if (value === "s3" || value === "supabase" || value === "undecided") return value;
  throw new Error("artifactStorage must be s3, supabase or undecided");
}

new AnvilStack(app, "Anvil", {
  env: { region: "us-east-1" },
  terminationProtection: true,
  vercelTeam: required("vercelTeam"),
  vercelProject: required("vercelProject"),
  alertEmail: required("alertEmail"),
  appUrl: "https://anvil.bixku.dev",
  artifactStorage: artifactStorage(),
});
