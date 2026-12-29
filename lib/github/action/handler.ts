import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { gitHubApp, type GitHubApp } from "./app";
import type { ActionRequest } from "./protocol";
import { runAction } from "./run";

let app: Promise<GitHubApp> | undefined;

function readCredentials(secret: string | undefined) {
  try {
    const { appId, privateKey } = JSON.parse(secret ?? "");
    if (appId && privateKey) return { appId: String(appId), privateKey: String(privateKey) };
  } catch {}
  throw new Error("The GitHub App secret must be JSON with appId and privateKey");
}

async function loadApp() {
  const secret = await new SecretsManagerClient().send(
    new GetSecretValueCommand({ SecretId: process.env.GITHUB_APP_SECRET_ARN }),
  );
  return gitHubApp({
    ...readCredentials(secret.SecretString),
    apiUrl: "https://api.github.com",
    gitUrl: "https://github.com",
  });
}

export async function handler(request: ActionRequest) {
  app ??= loadApp();
  try {
    return await runAction(await app, request);
  } catch (error) {
    app = undefined;
    throw error;
  }
}
