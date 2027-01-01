import { fileURLToPath } from "node:url";
import { Duration, RemovalPolicy, Size, Stack } from "aws-cdk-lib";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import { Architecture, DockerImageCode, DockerImageFunction } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { ArnPrincipal, PolicyStatement, type IGrantable } from "aws-cdk-lib/aws-iam";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import { gitHubUserSecret } from "@anvil/protocol";

const PUBLISHER = fileURLToPath(new URL("../../apps/publisher", import.meta.url));

export class GitHubAction extends Construct {
  readonly action: DockerImageFunction;
  readonly appSecret: Secret;

  constructor(scope: Construct, id: string, { caller }: { caller: IGrantable }) {
    super(scope, id);

    this.appSecret = new Secret(this, "AppSecret", {
      description: "GitHub App credentials: JSON with appId, privateKey and, for the sign-in with GitHub, clientSecret",
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // The workflow "GitHub client secret" adds clientSecret with the deploy role of infra/bootstrap.
    const deployRole = Stack.of(this).formatArn({ service: "iam", region: "", resource: "role", resourceName: "anvil-github-deploy" });
    this.appSecret.addToResourcePolicy(
      new PolicyStatement({
        actions: ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue"],
        principals: [new ArnPrincipal(deployRole)],
        resources: ["*"],
      }),
    );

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
      environment: {
        GITHUB_APP_SECRET_ARN: this.appSecret.secretArn,
      },
      logGroup: new LogGroup(this, "Logs", {
        retention: RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    this.appSecret.grantRead(this.action);
    // The tokens of each person on GitHub. Nothing else in anvil can read them.
    this.action.addToRolePolicy(
      new PolicyStatement({
        actions: ["secretsmanager:CreateSecret", "secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue"],
        resources: [Stack.of(this).formatArn({ service: "secretsmanager", resource: `secret:${gitHubUserSecret("*")}*` })],
      }),
    );
    this.action.grantInvoke(caller);
  }
}
