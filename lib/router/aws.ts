import { EC2Client, RunInstancesCommand } from "@aws-sdk/client-ec2";
import { AssumeRoleCommand, STSClient, type STSClientConfig } from "@aws-sdk/client-sts";
import { createHash } from "node:crypto";
import type { ClaudeSecretAccess, MachineLauncher } from "@/lib/contracts/pr9";
import type { Profile } from "@/worker/src/protocol";
import { TIME_LIMITS } from "./limits";

const SHORTEST_SESSION = 900;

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
        "anvil:managed": "true",
        "anvil:limit-minutes": String(TIME_LIMITS[profile] / 60_000),
        "anvil:thread": threadId,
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
              InstanceInitiatedShutdownBehavior: "terminate",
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
          RoleSessionName: `thread-${threadId.replace(/[^\w=,.@-]/g, "-")}`.slice(0, 64),
          DurationSeconds: SHORTEST_SESSION,
          Policy: JSON.stringify({
            Version: "2012-10-17",
            Statement: [{ Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: secretArn }],
          }),
        }),
      );
      if (!Credentials?.AccessKeyId || !Credentials.SecretAccessKey || !Credentials.SessionToken) {
        throw new Error("STS returned no credentials");
      }
      return {
        accessKeyId: Credentials.AccessKeyId,
        secretAccessKey: Credentials.SecretAccessKey,
        sessionToken: Credentials.SessionToken,
      };
    },
  };
}
