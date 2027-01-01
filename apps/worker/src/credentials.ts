import { GetSecretValueCommand, ResourceNotFoundException, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { readOpenCodeKey, readSetupToken, type AccountGrant } from "@anvil/protocol";
import { SignInError } from "./agent.js";

async function readCredential({ secretId, region, credentials }: AccountGrant, read: (text: string | undefined) => string | null, what: string) {
  const client = new SecretsManagerClient({ region, credentials });
  try {
    const { SecretString } = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
    const token = read(SecretString);
    if (!token) throw new SignInError(`The stored secret is not ${what}`);
    return token;
  } catch (error) {
    throw error instanceof ResourceNotFoundException ? new SignInError("No token is stored for this account") : error;
  } finally {
    client.destroy();
  }
}

export const readClaudeToken = (grant: AccountGrant) => readCredential(grant, readSetupToken, "a Claude setup token");
export const readOpenCodeAccount = (grant: AccountGrant) => readCredential(grant, readOpenCodeKey, "an OpenCode API key");
