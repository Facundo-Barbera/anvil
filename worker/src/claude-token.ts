import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import type { BootGrant } from "./protocol.js";

export async function readClaudeToken({ secretId, region, credentials }: BootGrant["claude"]) {
  const client = new SecretsManagerClient({ region, credentials });
  try {
    const { SecretString } = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
    const token = SecretString?.trim();
    if (!token || !/^sk-ant-oat[\w-]+$/.test(token)) {
      throw new Error("The stored secret is not a Claude setup token");
    }
    return token;
  } finally {
    client.destroy();
  }
}
