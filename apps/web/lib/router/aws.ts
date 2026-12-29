import { AssumeRoleCommand, STSClient, type Credentials, type STSClientConfig } from "@aws-sdk/client-sts";
import { threadSessionTag, type SecretCredentials, type StorageReply } from "@anvil/protocol";

const SHORTEST_SESSION = 900;
const CHAINED_SESSION = 3600;

export type AwsAccess = { region: string; credentials: STSClientConfig["credentials"] };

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
  const sts = new STSClient(access);

  return {
    secretId: secretArn,
    region: access.region,
    async issue(threadId: string): Promise<SecretCredentials> {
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

export type ClaudeSecretAccess = ReturnType<typeof claudeSecretAccess>;

export function threadStorageAccess(
  access: AwsAccess,
  { roleArn, bucket }: { roleArn: string; bucket: string },
) {
  const sts = new STSClient(access);

  return {
    bucket,
    region: access.region,
    async issue(threadId: string): Promise<StorageReply> {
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
