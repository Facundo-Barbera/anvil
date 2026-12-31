import { GetSecretValueCommand, ResourceNotFoundException, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { readSetupToken, type TurnGrant } from "@anvil/protocol";

// The account has no token that Claude could take.
export class NoClaudeToken extends Error {}

export async function readClaudeToken({ secretId, region, credentials }: TurnGrant["claude"]) {
  const client = new SecretsManagerClient({ region, credentials });
  try {
    const { SecretString } = await client.send(new GetSecretValueCommand({ SecretId: secretId }));
    const token = readSetupToken(SecretString);
    if (!token) throw new NoClaudeToken("The stored secret is not a Claude setup token");
    return token;
  } catch (error) {
    throw error instanceof ResourceNotFoundException ? new NoClaudeToken("No token is stored for this account") : error;
  } finally {
    client.destroy();
  }
}
