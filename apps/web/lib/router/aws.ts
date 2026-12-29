import { EC2Client, RunInstancesCommand } from "@aws-sdk/client-ec2";
import { AssumeRoleCommand, STSClient, type Credentials, type STSClientConfig } from "@aws-sdk/client-sts";
import { createHash } from "node:crypto";
import type { ClaudeSecretAccess, MachineLauncher, ThreadStorageAccess } from "@/lib/contracts/pr9";
import { machineTags, threadSessionTag, type Profile } from "@anvil/protocol";
import { TIME_LIMITS } from "./limits";

const SHORTEST_SESSION = 900;
const CHAINED_SESSION = 3600;

type AwsAccess = { region: string; credentials: STSClientConfig["credentials"] };

type MachineSettings = {
  launchTemplates: Partial<Record<Profile, string>>;
  subnetIds: string[];
};

const isFull = (error: unknown) => error instanceof Error && error.name === "InsufficientInstanceCapacity";

export function ec2Launcher(access: AwsAccess, { launchTemplates, subnetIds }: MachineSettings): MachineLauncher {
  const ec2 = new EC2Client(access);

  return {
    supports: (profile) => Boolean(launchTemplates[profile]),
    async launch({ threadId, profile, userData }) {
      const tags = {
        [machineTags.managed]: "true",
        [machineTags.limitMinutes]: String(TIME_LIMITS[profile] / 60_000),
        [machineTags.thread]: threadId,
      };

      for (const [index, subnetId] of subnetIds.entries()) {
        try {
          await ec2.send(
            new RunInstancesCommand({
              LaunchTemplate: { LaunchTemplateId: launchTemplates[profile], Version: "$Latest" },
              SubnetId: subnetId,
              MinCount: 1,
              MaxCount: 1,
              ClientToken: createHash("sha256").update(`${subnetId}\n${userData}`).digest("hex"),
              UserData: Buffer.from(userData).toString("base64"),
              TagSpecifications: [
                { ResourceType: "instance", Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })) },
              ],
            }),
          );
          return;
        } catch (error) {
          if (!isFull(error) || index === subnetIds.length - 1) throw error;
        }
      }
      throw new Error("No subnets are configured for machines");
    },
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
          Tags: [{ Key: threadSessionTag, Value: threadId }],
        }),
      );
      if (!Credentials?.Expiration) throw new Error("STS returned no expiration");
      return { ...issued(Credentials), expiration: Credentials.Expiration.toISOString() };
    },
  };
}
