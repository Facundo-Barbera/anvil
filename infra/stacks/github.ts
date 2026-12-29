import { fileURLToPath } from "node:url";
import { Duration, RemovalPolicy, Size } from "aws-cdk-lib";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import { Architecture, DockerImageCode, DockerImageFunction } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import type { GitHubActionProps } from "../contracts/pr11";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

export class GitHubAction extends Construct {
  readonly action: DockerImageFunction;
  readonly appSecret: Secret;

  constructor(scope: Construct, id: string, { caller }: GitHubActionProps) {
    super(scope, id);

    this.appSecret = new Secret(this, "AppSecret", {
      description: "GitHub App credentials: JSON with appId and privateKey",
      removalPolicy: RemovalPolicy.RETAIN,
    });

    this.action = new DockerImageFunction(this, "Action", {
      description: "The only holder of GitHub write access",
      code: DockerImageCode.fromImageAsset(ROOT, {
        file: "lib/github/action/Dockerfile",
        platform: Platform.LINUX_ARM64,
        exclude: ["*", "!package.json", "!package-lock.json", "!tsconfig.json", "!lib", "lib/*", "!lib/github"],
      }),
      architecture: Architecture.ARM_64,
      memorySize: 1024,
      ephemeralStorageSize: Size.gibibytes(4),
      timeout: Duration.minutes(10),
      retryAttempts: 0,
      environment: { GITHUB_APP_SECRET_ARN: this.appSecret.secretArn },
      logGroup: new LogGroup(this, "Logs", {
        retention: RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    this.appSecret.grantRead(this.action);
    this.action.grantInvoke(caller);
  }
}
