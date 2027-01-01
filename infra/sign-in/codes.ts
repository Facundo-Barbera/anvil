import { buildClient, CommitmentPolicy, KmsKeyringNode } from "@aws-crypto/client-node";
import { PutParameterCommand, SSMClient } from "@aws-sdk/client-ssm";

const { KEY_ARN, CODES } = process.env;
if (!KEY_ARN || !CODES) throw new Error("KEY_ARN and CODES are not set");
const { decrypt } = buildClient(CommitmentPolicy.REQUIRE_ENCRYPT_ALLOW_DECRYPT);
const keyring = new KmsKeyringNode({ keyIds: [KEY_ARN] });
const parameters = new SSMClient({});

// In place of an email, which the check of the sign-in could not read. Only the pool for that check has it.
export async function handler({ userName, request }: { userName: string; request: { code: string | null } }) {
  if (!request.code) return;
  const { plaintext } = await decrypt(keyring, Buffer.from(request.code, "base64"));
  await parameters.send(new PutParameterCommand({ Name: `${CODES}/${userName}`, Value: plaintext.toString(), Type: "SecureString", Overwrite: true }));
}
