import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { gitHubApp, type GitHubApp } from "./app";
import { RepositoryError, type ActionRequest } from "@anvil/protocol";
import { runAction } from "./run";

let app: Promise<GitHubApp> | undefined;

function parse(secret: string | undefined): { appId?: unknown; privateKey?: unknown } {
  try {
    return JSON.parse(secret ?? "") ?? {};
  } catch {
    return {};
  }
}

function readCredentials(secret: string | undefined) {
  const { appId, privateKey } = parse(secret);
  if (appId && privateKey) return { appId: String(appId), privateKey: String(privateKey) };
  throw new RepositoryError("access_not_allowed", "The GitHub App key is not stored in AWS yet");
}

async function loadApp() {
  const secret = await new SecretsManagerClient().send(
    new GetSecretValueCommand({ SecretId: process.env.GITHUB_APP_SECRET_ARN }),
  );
  return gitHubApp(readCredentials(secret.SecretString));
}

export async function handler(request: ActionRequest) {
  app ??= loadApp().catch((error) => {
    app = undefined;
    throw error;
  });
  return runAction(app, request);
}
