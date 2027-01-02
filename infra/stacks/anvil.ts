import { CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from "aws-cdk-lib";
import { CfnBudget } from "aws-cdk-lib/aws-budgets";
import { BlockPublicAccess, Bucket, BucketEncryption, HttpMethods, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { CfnSecret } from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";
import { flowsName, machineTags, passingFiles } from "@anvil/protocol";
import { Access } from "../constructs/access";
import { Backend, rehearsalFlows } from "../constructs/backend";
import { Data } from "../constructs/data";
import { DatabaseAccess } from "../constructs/database-access";
import { DevServers } from "../constructs/dev-servers";
import { Machines } from "../constructs/machines";
import { Network } from "../constructs/network";
import { SignIn } from "../constructs/sign-in";
import { TurboCache } from "../constructs/turbo-cache";
import { Web } from "../constructs/web";
import { GitHubAction } from "./github";

interface AnvilStackProps extends StackProps {
  readonly alertEmail: string;
  readonly appUrl: string;
  readonly certificateArn: string;
}

export class AnvilStack extends Stack {
  constructor(scope: Construct, id: string, props: AnvilStackProps) {
    super(scope, id, props);

    const { vpc, workerSecurityGroup } = new Network(this, "Network");

    const bucket = new Bucket(this, "Files", {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      // The pages of anvil put files here, and read them to show them.
      cors: [{ allowedMethods: [HttpMethods.GET, HttpMethods.PUT], allowedOrigins: [props.appUrl], allowedHeaders: ["content-type", "range"] }],
      lifecycleRules: [{ abortIncompleteMultipartUploadAfter: Duration.days(1) }, { prefix: passingFiles, expiration: Duration.days(1) }],
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const claudeToken = new CfnSecret(this, "ClaudeToken", {
      name: "anvil/claude-token",
      description: "Output of claude setup-token, stored by the owner after deployment",
    });
    claudeToken.applyRemovalPolicy(RemovalPolicy.RETAIN);

    const access = new Access(this, "Access", {
      bucket,
      claudeToken,
    });
    const turboCache = new TurboCache(this, "TurboCache", access);
    const { database } = new Data(this, "Data", { vpc, access });
    const databaseAccess = new DatabaseAccess(this, "DatabaseAccess", { vpc, database, caller: access.appRole });
    const domain = new URL(props.appUrl).hostname;
    const signIn = new SignIn(this, "SignIn", { name: "anvil", domain, caller: access.appRole });
    // The same once more, for the workflow "Sign-in", so that it signs in without touching anybody.
    const rehearsal = new SignIn(this, "SignInRehearsal", { name: "anvil-rehearsal", domain, caller: access.createSignInCheckRole(), codes: "/anvil/rehearsal-codes" });
    const servers = new DevServers(this, "DevServers", { appUrl: props.appUrl, vpc });
    const fleet = { vpc, securityGroup: workerSecurityGroup, machineRole: access.machineRole, bucket, servers };
    const machines = new Machines(this, "Machines", { ...fleet, flows: flowsName });
    machines.handler.grantInvoke(access.appRole);
    const gitHub = new GitHubAction(this, "GitHub", { caller: access.appRole });
    gitHub.action.grantInvoke(access.releaseRole);
    const environment = {
      ANVIL_AWS_CLAUDE_TOKEN_ROLE_ARN: access.claudeTokenRole.roleArn,
      ANVIL_AWS_CLAUDE_TOKEN_SECRET_ARN: claudeToken.ref,
      ANVIL_AWS_SECRETS_ROLE_ARN: access.secretsRole.roleArn,
      ANVIL_AWS_THREAD_STORAGE_ROLE_ARN: access.threadStorageRole.roleArn,
      ANVIL_AWS_FILES_BUCKET: bucket.bucketName,
      ANVIL_AWS_MACHINES_NAME: machines.handler.functionName,
      ANVIL_AWS_GITHUB_ACTION_NAME: gitHub.action.functionName,
    };
    const backend = new Backend(this, "Backend", { role: access.appRole, callers: [access.appRole, access.releaseRole], environment: { ...environment, DATABASE_FUNCTION: databaseAccess.production.functionName } });
    // The same backend and machines on a copy of the data, where a real thread can run without touching anybody. It costs nothing until
    // somebody calls it. See infra/README.md.
    const rehearsalMachines = new Machines(this, "RehearsalMachines", { ...fleet, flows: rehearsalFlows, stage: "rehearsal" });
    rehearsalMachines.handler.grantInvoke(access.appRole);
    const rehearsalBackend = new Backend(this, "RehearsalBackend", {
      role: access.appRole,
      callers: [access.appRole],
      environment: { ...environment, ANVIL_AWS_MACHINES_NAME: rehearsalMachines.handler.functionName, DATABASE_FUNCTION: databaseAccess.rehearsal.functionName },
      isRehearsal: true,
    });
    const web = new Web(this, "Web", {
      domain: new URL(props.appUrl).host,
      certificateArn: props.certificateArn,
      vpc,
      role: access.appRole,
      backend: backend.url,
      environment: { ...environment, ...databaseAccess.direct },
    });
    database.connections.allowDefaultPortFrom(web.service);
    this.addBudget(props.alertEmail);
    // Tells what belongs to anvil from the rest of the account.
    Tags.of(this).add(machineTags.managed, "true");

    new CfnOutput(this, "SignInPool", { value: signIn.pool.userPoolId });
    new CfnOutput(this, "SignInRehearsalPool", { value: rehearsal.pool.userPoolId });
    new CfnOutput(this, "FilesBucket", { value: bucket.bucketName });
    new CfnOutput(this, "TurboCacheBucket", { value: turboCache.bucket.bucketName });
    new CfnOutput(this, "ClaudeTokenSecret", { value: claudeToken.ref });
    new CfnOutput(this, "ClaudeTokenRoleArn", { value: access.claudeTokenRole.roleArn });
    new CfnOutput(this, "SecretsRoleArn", { value: access.secretsRole.roleArn });
    new CfnOutput(this, "ThreadStorageRoleArn", { value: access.threadStorageRole.roleArn });
    new CfnOutput(this, "MachinesName", { value: machines.handler.functionName });
    new CfnOutput(this, "MachinesSubnet", { value: vpc.publicSubnets[0]!.subnetId });
    new CfnOutput(this, "MachinesSecurityGroup", { value: workerSecurityGroup.securityGroupId });
    new CfnOutput(this, "BackendUrl", { value: backend.url.url });
    new CfnOutput(this, "RehearsalUrl", { value: rehearsalBackend.url.url });
    new CfnOutput(this, "WebUrl", { value: `https://${web.distribution.distributionDomainName}` });
    new CfnOutput(this, "GitHubActionName", { value: gitHub.action.functionName });
    new CfnOutput(this, "GitHubAppSecret", { value: gitHub.appSecret.secretArn });
  }

  override get availabilityZones() {
    return ["us-east-1a", "us-east-1b", "us-east-1c"];
  }

  private addBudget(email: string) {
    const subscribers = [{ subscriptionType: "EMAIL", address: email }];
    const notification = { comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" };
    new CfnBudget(this, "MonthlyBudget", {
      budget: {
        budgetType: "COST",
        timeUnit: "MONTHLY",
        budgetLimit: { amount: 300, unit: "USD" },
        // Only anvil, in an account that is shared. The management account of the organization has to activate the tag.
        costFilters: { TagKeyValue: [`user:${machineTags.managed}$true`] },
        // A savings plan covers most thread machines. Unblended takes that use out again, and amortized counts it at the price of
        // the plan. A credit does not hide use either.
        costTypes: { useAmortized: true, includeCredit: false, includeRefund: false },
      },
      notificationsWithSubscribers: [
        { notification: { ...notification, notificationType: "ACTUAL" }, subscribers },
        { notification: { ...notification, notificationType: "FORECASTED" }, subscribers },
      ],
    });
  }
}
