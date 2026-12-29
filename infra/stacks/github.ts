import { fileURLToPath } from "node:url";
import { Duration, RemovalPolicy, Size } from "aws-cdk-lib";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import { Architecture, DockerImageCode, DockerImageFunction } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import type { IGrantable } from "aws-cdk-lib/aws-iam";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";

const PUBLISHER = fileURLToPath(new URL("../../apps/publisher", import.meta.url));

export class GitHubAction extends Construct {
  readonly action: DockerImageFunction;
  readonly appSecret: Secret;

  constructor(scope: Construct, id: string, { caller }: { caller: IGrantable }) {
    super(scope, id);

    this.appSecret = new Secret(this, "AppSecret", {
      description: "GitHub App credentials: JSON with appId and privateKey",
      removalPolicy: RemovalPolicy.RETAIN,
    });

    this.action = new DockerImageFunction(this, "Action", {
      description: "The only holder of GitHub write access",
      code: DockerImageCode.fromImageAsset(PUBLISHER, {
        platform: Platform.LINUX_ARM64,
        exclude: ["*", "!Dockerfile", "!dist"],
      }),
      architecture: Architecture.ARM_64,
      memorySize: 1024,
      ephemeralStorageSize: Size.gibibytes(10),
      timeout: Duration.minutes(15),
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
