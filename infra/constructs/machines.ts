import { fileURLToPath } from "node:url";
import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import type { IVpc, LaunchTemplate, SecurityGroup } from "aws-cdk-lib/aws-ec2";
import { PolicyStatement, type Role } from "aws-cdk-lib/aws-iam";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import type { IBucket } from "aws-cdk-lib/aws-s3";
import { Schedule, ScheduleExpression, ScheduleTargetInput } from "aws-cdk-lib/aws-scheduler";
import { LambdaInvoke } from "aws-cdk-lib/aws-scheduler-targets";
import { Construct } from "constructs";
import { computeTypes, machineTags, tickPath, type RunsOn } from "@anvil/protocol";
import { createWorkerTemplate } from "./worker-template";

const tokenParameter = "/anvil/sweeper-token";
const desktopDocument = "AWS-StartSSHSession";

interface MachinesProps {
  readonly appUrl: string;
  readonly vpc: IVpc;
  readonly securityGroup: SecurityGroup;
  readonly machineRole: Role;
  readonly bucket: IBucket;
}

export class Machines extends Construct {
  readonly handler: NodejsFunction;

  constructor(scope: Construct, id: string, props: MachinesProps) {
    super(scope, id);

    const templates = Object.entries(computeTypes).map(([runsOn, options]) => ({
      runsOn: runsOn as RunsOn,
      instanceType: options.instanceType,
      template: createWorkerTemplate(this, runsOn, props, options),
    }));

    this.handler = new NodejsFunction(this, "Function", {
      description: "The only owner of anvil machines: starts, stops, cleans up and destroys them",
      entry: fileURLToPath(new URL("../machines/index.ts", import.meta.url)),
      // On a thread machine Claude Code holds the place of the other lockfiles with empty ones, so CDK cannot guess.
      depsLockFilePath: fileURLToPath(new URL("../../package-lock.json", import.meta.url)),
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.minutes(3),
      memorySize: 256,
      retryAttempts: 0,
      bundling: { format: OutputFormat.ESM, minify: true },
      environment: {
        TICK_URL: new URL(tickPath, props.appUrl).toString(),
        TOKEN_PARAMETER: tokenParameter,
        DESKTOP_DOCUMENT: desktopDocument,
        BUCKET: props.bucket.bucketName,
        SUBNETS: props.vpc.publicSubnets.map(({ subnetId }) => subnetId).join(","),
        TEMPLATES: Stack.of(this).toJsonString(
          Object.fromEntries(templates.map(({ runsOn, template }) => [runsOn, template.launchTemplateId])),
        ),
      },
      logGroup: new LogGroup(this, "Logs", {
        retention: RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    this.allowMachines(props);
    for (const { template, instanceType } of templates) this.allowLaunch(template, instanceType);

    new Schedule(this, "Schedule", {
      description: "anvil machine cleanup",
      schedule: ScheduleExpression.rate(Duration.minutes(1)),
      target: new LambdaInvoke(this.handler, {
        retryAttempts: 0,
        input: ScheduleTargetInput.fromObject({ action: "clean" }),
      }),
    });
    // Once a day, because each of its two questions costs $0.01 and AWS has new figures only a few times a day.
    new Schedule(this, "BillSchedule", {
      description: "What AWS billed, for the page of the machines",
      schedule: ScheduleExpression.cron({ hour: "9", minute: "0" }),
      target: new LambdaInvoke(this.handler, {
        retryAttempts: 0,
        input: ScheduleTargetInput.fromObject({ action: "bill" }),
      }),
    });
  }

  private arn(service: string, resource: string, resourceName = "*", account?: string) {
    return Stack.of(this).formatArn({ service, resource, resourceName, account });
  }

  private allowMachines({ vpc, securityGroup, machineRole, bucket }: MachinesProps) {
    const managed = { StringEquals: { [`aws:ResourceTag/${machineTags.managed}`]: "true" } };
    const { idleSince, savedTurn, stoppedAt, saveAttempts, saveRelease } = machineTags;

    const statements = [
      new PolicyStatement({
        actions: [
          "ec2:DescribeInstances",
          "ec2:DescribeInstanceStatus",
          "ec2:DescribeImages",
          "ssm:DescribeSessions",
        ],
        resources: ["*"],
      }),
      new PolicyStatement({
        actions: ["ec2:RunInstances"],
        resources: [
          this.arn("ec2", "network-interface"),
          this.arn("ec2", "volume"),
          this.arn("ec2", "security-group", securityGroup.securityGroupId),
          ...vpc.publicSubnets.map(({ subnetId }) => this.arn("ec2", "subnet", subnetId)),
        ],
      }),
      new PolicyStatement({
        actions: ["ec2:CreateTags"],
        resources: [this.arn("ec2", "instance"), this.arn("ec2", "volume"), this.arn("ec2", "network-interface")],
        conditions: { StringEquals: { "ec2:CreateAction": "RunInstances" } },
      }),
      new PolicyStatement({
        actions: ["ec2:CreateTags", "ec2:DeleteTags"],
        resources: [this.arn("ec2", "instance")],
        conditions: {
          ...managed,
          "ForAllValues:StringEquals": { "aws:TagKeys": [idleSince, savedTurn, stoppedAt, saveAttempts, saveRelease] },
          Null: { "aws:TagKeys": "false" },
        },
      }),
      new PolicyStatement({
        actions: [
          "ec2:StartInstances",
          "ec2:StopInstances",
          "ec2:TerminateInstances",
          "ec2:ModifyInstanceAttribute",
          "ec2:GetConsoleOutput",
        ],
        resources: [this.arn("ec2", "instance")],
        conditions: managed,
      }),
      new PolicyStatement({
        actions: ["ssm:StartSession"],
        resources: [this.arn("ec2", "instance")],
        conditions: {
          StringEquals: { [`ssm:resourceTag/${machineTags.managed}`]: "true" },
          BoolIfExists: { "ssm:SessionDocumentAccessCheck": "true" },
        },
      }),
      new PolicyStatement({
        actions: ["ssm:StartSession"],
        resources: [this.arn("ssm", "document", desktopDocument, "")],
      }),
      new PolicyStatement({
        actions: ["ssm:TerminateSession"],
        resources: [this.arn("ssm", "session")],
        conditions: { StringEquals: { "ssm:resourceTag/aws:ssmmessages:session-id": "${aws:userid}" } },
      }),
      new PolicyStatement({
        actions: ["iam:PassRole"],
        resources: [machineRole.roleArn],
        conditions: { StringEquals: { "iam:PassedToService": "ec2.amazonaws.com" } },
      }),
      new PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [bucket.arnForObjects("sessions/*/snapshot.json")],
      }),
      new PolicyStatement({ actions: ["s3:ListBucket"], resources: [bucket.bucketArn] }),
      new PolicyStatement({ actions: ["ce:GetCostAndUsage"], resources: ["*"] }),
      new PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [this.arn("ssm", "parameter", tokenParameter.slice(1))],
      }),
    ];
    for (const statement of statements) this.handler.addToRolePolicy(statement);
  }

  private allowLaunch(template: LaunchTemplate, instanceType: string) {
    const templateArn = this.arn("ec2", "launch-template", template.launchTemplateId);
    const statements = [
      new PolicyStatement({ actions: ["ec2:RunInstances"], resources: [templateArn] }),
      new PolicyStatement({
        actions: ["ec2:RunInstances"],
        resources: [this.arn("ec2", "instance")],
        conditions: {
          ArnEquals: { "ec2:LaunchTemplate": templateArn },
          StringEquals: { "ec2:InstanceType": instanceType },
        },
      }),
      new PolicyStatement({
        actions: ["ec2:RunInstances"],
        resources: [this.arn("ec2", "image", "*", "")],
        conditions: {
          ArnEquals: { "ec2:LaunchTemplate": templateArn },
          Bool: { "ec2:IsLaunchTemplateResource": "true" },
        },
      }),
      new PolicyStatement({
        actions: ["ec2:RunInstances"],
        resources: [this.arn("ec2", "image", "*", "")],
        conditions: {
          ArnEquals: { "ec2:LaunchTemplate": templateArn },
          StringEquals: { [`aws:ResourceTag/${machineTags.managed}`]: "true" },
        },
      }),
    ];
    for (const statement of statements) this.handler.addToRolePolicy(statement);
  }
}
