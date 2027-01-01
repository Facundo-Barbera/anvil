import { GetSecretValueCommand, ResourceNotFoundException, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { readOpenCodeKey, readSetupToken, type SecretGrant } from "@anvil/protocol";

// The account has nothing that its agent could take.
export class NoAgentKey extends Error {}

async function readKey({ secretId, region, credentials }: SecretGrant, what: string, read: (stored: string | undefined) => string | null) {
  const client = new SecretsManagerClient({ region, credentials });
  try {
    const { SecretString } = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
    const key = read(SecretString);
    if (!key) throw new NoAgentKey(`The stored secret is not ${what}`);
    return key;
  } catch (error) {
    throw error instanceof ResourceNotFoundException ? new NoAgentKey("Nothing is stored for this account") : error;
  } finally {
    client.destroy();
  }
}

export const claudeToken = (grant: SecretGrant) => readKey(grant, "a Claude setup token", readSetupToken);
export const openCodeKey = (grant: SecretGrant) => readKey(grant, "an OpenCode API key", readOpenCodeKey);
