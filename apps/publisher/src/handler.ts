import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { gitHubApp, type GitHubApp } from "./app";
import { RepositoryError, type ActionRequest } from "@anvil/protocol";
import { runAction } from "./run";

// The client secret turns the sign-in with GitHub on when it is stored and off when it is removed, without a release.
const READ_AGAIN_MS = 60_000;

const secrets = new SecretsManagerClient();
let app: Promise<GitHubApp> | undefined;
let readAt = 0;

function parse(secret: string | undefined): { appId?: unknown; privateKey?: unknown; clientSecret?: unknown } {
  try {
    return JSON.parse(secret ?? "") ?? {};
  } catch {
    return {};
  }
}

function readCredentials(secret: string | undefined) {
  const { appId, privateKey, clientSecret } = parse(secret);
  if (appId && privateKey) {
    return { appId: String(appId), privateKey: String(privateKey), clientSecret: clientSecret ? String(clientSecret) : null };
  }
  throw new RepositoryError("access_not_allowed", "The GitHub App key is not stored in AWS yet");
}

async function loadApp() {
  const secret = await secrets.send(new GetSecretValueCommand({ SecretId: process.env.GITHUB_APP_SECRET_ARN }));
  return gitHubApp(readCredentials(secret.SecretString));
}

export async function handler(request: ActionRequest) {
  if (!app || Date.now() - readAt > READ_AGAIN_MS) {
    readAt = Date.now();
    app = loadApp().catch((error) => {
      app = undefined;
      throw error;
    });
  }
  return runAction(app, request);
}
