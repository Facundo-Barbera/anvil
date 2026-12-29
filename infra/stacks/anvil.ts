import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { CfnBudget } from "aws-cdk-lib/aws-budgets";
import { InstanceType, type LaunchTemplate, type SecurityGroup, type Vpc } from "aws-cdk-lib/aws-ec2";
import type { Role } from "aws-cdk-lib/aws-iam";
import type { IFunction } from "aws-cdk-lib/aws-lambda";
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { CfnSecret } from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";
import { Access } from "../constructs/access";
import { createArtifactStorage } from "../constructs/artifact-storage";
import { Network } from "../constructs/network";
import { Sweeper } from "../constructs/sweeper";
import { createWorkerTemplate, type WorkerTemplateOptions } from "../constructs/worker-template";
import type { ArtifactStorage, ArtifactStorageChoice } from "../contracts/artifact-storage";
import type { AnvilBase } from "../contracts/base";
import { addDevserverProfile } from "./devserver";
import { GitHubAction } from "./github";
import { Lifecycle } from "./lifecycle";

export interface AnvilStackProps extends StackProps {
  readonly vercelTeam: string;
  readonly vercelProject: string;
  readonly alertEmail: string;
  readonly appUrl: string;
  readonly artifactStorage: ArtifactStorageChoice;
}

export class AnvilStack extends Stack implements AnvilBase {
  readonly vpc: Vpc;
  readonly workerSecurityGroup: SecurityGroup;
  readonly bucket: Bucket;
  readonly artifacts: ArtifactStorage;
  readonly appRole: Role;
  readonly machineRole: Role;
  readonly threadStorageRole: Role;
  readonly claudeTokenRole: Role;
  readonly sweeper: IFunction;
  private readonly access: Access;

  constructor(scope: Construct, id: string, props: AnvilStackProps) {
    super(scope, id, props);

    const network = new Network(this, "Network");
    this.vpc = network.vpc;
    this.workerSecurityGroup = network.workerSecurityGroup;

    this.bucket = new Bucket(this, "Files", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      lifecycleRules: [{ abortIncompleteMultipartUploadAfter: Duration.days(1) }],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.artifacts = createArtifactStorage(props.artifactStorage, this.bucket);

    const claudeToken = new CfnSecret(this, "ClaudeToken", {
      name: "anvil/claude-token",
      description: "Output of claude setup-token, stored by the owner after deployment",
    });
    claudeToken.applyRemovalPolicy(RemovalPolicy.RETAIN);

    this.access = new Access(this, "Access", {
      vercelTeam: props.vercelTeam,
      vercelProject: props.vercelProject,
      vpc: this.vpc,
      workerSecurityGroup: this.workerSecurityGroup,
      bucket: this.bucket,
      artifacts: this.artifacts,
      claudeToken,
    });
    this.appRole = this.access.appRole;
    this.machineRole = this.access.machineRole;
    this.threadStorageRole = this.access.threadStorageRole;
    this.claudeTokenRole = this.access.claudeTokenRole;

    this.addWorkerTemplate("CodeWorker", {
      instanceType: new InstanceType("t4g.medium"),
      diskGiB: 20,
      limitMinutes: 120,
    });
    addDevserverProfile(this);

    this.sweeper = new Sweeper(this, "Sweeper", { appUrl: props.appUrl }).handler;
    new Lifecycle(this, "Lifecycle", this);
    const gitHub = new GitHubAction(this, "GitHub", { caller: this.appRole });
    this.addBudget(props.alertEmail);

    new CfnOutput(this, "FilesBucket", { value: this.bucket.bucketName });
    new CfnOutput(this, "ClaudeTokenSecret", { value: claudeToken.ref });
    new CfnOutput(this, "AppRoleArn", { value: this.appRole.roleArn });
    new CfnOutput(this, "ClaudeTokenRoleArn", { value: this.claudeTokenRole.roleArn });
    new CfnOutput(this, "ThreadStorageRoleArn", { value: this.threadStorageRole.roleArn });
    new CfnOutput(this, "GitHubActionName", { value: gitHub.action.functionName });
    new CfnOutput(this, "GitHubAppSecret", { value: gitHub.appSecret.secretArn });
    new CfnOutput(this, "WorkerSubnets", {
      value: this.vpc.publicSubnets.map((subnet) => subnet.subnetId).join(","),
    });
  }

  override get availabilityZones() {
    return ["us-east-1a", "us-east-1b", "us-east-1c"];
  }

  addWorkerTemplate(id: string, options: WorkerTemplateOptions): LaunchTemplate {
    const template = createWorkerTemplate(
      this,
      id,
      { role: this.machineRole, securityGroup: this.workerSecurityGroup },
      options,
    );
    this.access.allowLaunch(template);
    new CfnOutput(this, `${id}TemplateId`, { value: template.launchTemplateId! });
    return template;
  }

  private addBudget(email: string) {
    const subscribers = [{ subscriptionType: "EMAIL", address: email }];
    const notification = { comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" };
    new CfnBudget(this, "MonthlyBudget", {
      budget: {
        budgetType: "COST",
        timeUnit: "MONTHLY",
        budgetLimit: { amount: 40, unit: "USD" },
      },
      notificationsWithSubscribers: [
        { notification: { ...notification, notificationType: "ACTUAL" }, subscribers },
        { notification: { ...notification, notificationType: "FORECASTED" }, subscribers },
      ],
    });
  }
}
