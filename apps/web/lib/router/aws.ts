import { AssumeRoleCommand, STSClient, type Credentials, type STSClientConfig } from "@aws-sdk/client-sts";
import type { ClaudeSecretAccess, ThreadStorageAccess } from "@/lib/contracts/pr9";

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
): ClaudeSecretAccess {
  const sts = new STSClient(access);

  return {
    secretId: secretArn,
    region: access.region,
    async issue(threadId) {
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

export function threadStorageAccess(
  access: AwsAccess,
  { roleArn, bucket }: { roleArn: string; bucket: string },
): ThreadStorageAccess {
  const sts = new STSClient(access);

  return {
    bucket,
    region: access.region,
    async issue(threadId) {
      const { Credentials } = await sts.send(
        new AssumeRoleCommand({
          RoleArn: roleArn,
          RoleSessionName: sessionName(threadId),
          DurationSeconds: CHAINED_SESSION,
          Tags: [{ Key: "thread_id", Value: threadId }],
        }),
      );
      if (!Credentials?.Expiration) throw new Error("STS returned no expiration");
      return { ...issued(Credentials), expiration: Credentials.Expiration.toISOString() };
    },
  };
}
