import type { Credentials } from "@aws-sdk/client-sts";
import type { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";
import { threadSessionTag, type SecretCredentials, type StorageReply } from "@anvil/protocol";
import { once } from "@/lib/once";

const SHORTEST_SESSION = 900;
const CHAINED_SESSION = 3600;

export type AwsAccess = { region: string; credentials: ReturnType<typeof awsCredentialsProvider> };

const tokenService = (access: AwsAccess) =>
  once(async () => {
    const { AssumeRoleCommand, STSClient } = await import("@aws-sdk/client-sts");
    return { AssumeRoleCommand, sts: new STSClient(access) };
  });

// Calls one function of AWS. Null when it did not answer.
export function invoker(access: AwsAccess, name: string) {
  const functions = once(async () => {
    const { InvokeCommand, LambdaClient } = await import("@aws-sdk/client-lambda");
    return { InvokeCommand, lambda: new LambdaClient(access) };
  });
  return async (request: unknown): Promise<unknown> => {
    const { InvokeCommand, lambda } = await functions();
    const { FunctionError, Payload } = await lambda.send(new InvokeCommand({ FunctionName: name, Payload: JSON.stringify(request) }));
    return FunctionError || !Payload ? null : JSON.parse(Payload.transformToString());
  };
}

const sessionName = (threadId: string) => `thread-${threadId.replace(/[^\w=,.@-]/g, "-")}`.slice(0, 64);

function issued(credentials: Credentials | undefined) {
  if (!credentials?.AccessKeyId || !credentials.SecretAccessKey || !credentials.SessionToken) {
    throw new Error("STS returned no credentials");
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
  };
}

export function claudeSecretAccess(
  access: AwsAccess,
  { roleArn, secretArn }: { roleArn: string; secretArn: string },
) {
  const tokens = tokenService(access);

  return {
    secretId: secretArn,
    region: access.region,
    async issue(threadId: string): Promise<SecretCredentials> {
      const { AssumeRoleCommand, sts } = await tokens();
      const { Credentials } = await sts.send(
        new AssumeRoleCommand({
          RoleArn: roleArn,
          RoleSessionName: sessionName(threadId),
          DurationSeconds: SHORTEST_SESSION,
          Policy: JSON.stringify({
            Version: "2012-10-17",
            Statement: [{ Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: secretArn }],
          }),
        }),
      );
      return issued(Credentials);
    },
  };
}

// The hash is a tag of the secret, so the token never reaches anvil and deleting the secret ends the access.
export function e2eTokenHash(access: AwsAccess) {
  return async () => {
    const { DescribeSecretCommand, ResourceNotFoundException, SecretsManagerClient } = await import("@aws-sdk/client-secrets-manager");
    const secrets = new SecretsManagerClient(access);
    try {
      const { DeletedDate, Tags } = await secrets.send(new DescribeSecretCommand({ SecretId: "anvil/e2e-token" }));
      const hash = Tags?.find(({ Key }) => Key === "sha256")?.Value ?? "";
      return !DeletedDate && /^[0-9a-f]{64}$/.test(hash) ? hash : null;
    } catch (error) {
      if (error instanceof ResourceNotFoundException) return null;
      throw error;
    }
  };
}

export type ClaudeSecretAccess = ReturnType<typeof claudeSecretAccess>;

export function threadStorageAccess(
  access: AwsAccess,
  { roleArn, bucket }: { roleArn: string; bucket: string },
) {
  const tokens = tokenService(access);

  return {
    bucket,
    region: access.region,
    async issue(threadId: string): Promise<StorageReply> {
      const { AssumeRoleCommand, sts } = await tokens();
      const { Credentials } = await sts.send(
        new AssumeRoleCommand({
          RoleArn: roleArn,
          RoleSessionName: sessionName(threadId),
          DurationSeconds: CHAINED_SESSION,
          Tags: [{ Key: threadSessionTag, Value: threadId }],
        }),
      );
      if (!Credentials?.Expiration) throw new Error("STS returned no expiration");
      return { ...issued(Credentials), expiration: Credentials.Expiration.toISOString() };
    },
  };
}

export type ThreadStorageAccess = ReturnType<typeof threadStorageAccess>;
