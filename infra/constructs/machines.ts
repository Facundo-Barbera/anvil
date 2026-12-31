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
import { computeTypes, machineTags, templateResultKey, tickPath } from "@anvil/protocol";
import type { DevServers } from "./dev-servers";
import { createWorkerTemplate } from "./worker-template";

const tokenParameter = "/anvil/sweeper-token";
const desktopDocument = "AWS-StartSSHSession";

interface MachinesProps {
  readonly appUrl: string;
  readonly vpc: IVpc;
  readonly securityGroup: SecurityGroup;
  readonly machineRole: Role;
  readonly bucket: IBucket;
  readonly servers: DevServers;
}

export class Machines extends Construct {
  readonly handler: NodejsFunction;

  constructor(scope: Construct, id: string, props: MachinesProps) {
    super(scope, id);

    const { securityGroup } = props;
    const smallest = computeTypes["ec2-small"];
    const templates = [
      ...Object.entries(computeTypes).map(([name, options]) => ({
        name,
        instanceType: options.instanceType,
        template: createWorkerTemplate(this, name, props, options),
      })),
      // Builds the image of an environment. It has no role, and its disk is the smallest, because a machine cannot
      // start from an image that is larger than its own.
      { name: "builder", instanceType: smallest.instanceType, template: createWorkerTemplate(this, "builder", { securityGroup }, smallest) },
      // Makes the container of a dev server, and can only send it to the registry.
      {
        name: "container",
        instanceType: smallest.instanceType,
        template: createWorkerTemplate(this, "container", { securityGroup, machineRole: props.servers.builderRole }, smallest),
      },
    ];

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
      // With the SDK, because the one of Lambda does not have everything that the addresses of dev servers need.
      bundling: { format: OutputFormat.ESM, minify: true, bundleAwsSDK: true, banner: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      environment: {
        TICK_URL: new URL(tickPath, props.appUrl).toString(),
        TOKEN_PARAMETER: tokenParameter,
        DESKTOP_DOCUMENT: desktopDocument,
        BUCKET: props.bucket.bucketName,
        SERVERS: Stack.of(this).toJsonString(props.servers.settings),
        SUBNETS: props.vpc.publicSubnets.map(({ subnetId }) => subnetId).join(","),
        TEMPLATES: Stack.of(this).toJsonString(
          Object.fromEntries(templates.map(({ name, template }) => [name, template.launchTemplateId])),
        ),
      },
      logGroup: new LogGroup(this, "Logs", {
        retention: RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    this.allowMachines(props);
    props.servers.allow(this.handler);
    for (const { template, instanceType } of templates) this.allowLaunch(template, instanceType);

    new Schedule(this, "Schedule", {
      description: "anvil machine cleanup",
      schedule: ScheduleExpression.rate(Duration.minutes(1)),
      target: new LambdaInvoke(this.handler, {
        retryAttempts: 0,
        input: ScheduleTargetInput.fromObject({ action: "clean" }),
      }),
    });
  }

  private arn(service: string, resource: string, resourceName = "*", account?: string) {
    return Stack.of(this).formatArn({ service, resource, resourceName, account });
  }

  private allowMachines({ vpc, securityGroup, machineRole, bucket, servers }: MachinesProps) {
    const managed = { StringEquals: { [`aws:ResourceTag/${machineTags.managed}`]: "true" } };
    const ofEnvironment = {
      ...managed,
      Null: { [`aws:ResourceTag/${machineTags.environment}`]: "false" },
    };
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
      // The images of environments. The base images do not have their tag, so it cannot delete those.
      new PolicyStatement({
        actions: ["ec2:CreateImage"],
        resources: [this.arn("ec2", "instance")],
        conditions: ofEnvironment,
      }),
      new PolicyStatement({
        actions: ["ec2:CreateImage"],
        resources: [this.arn("ec2", "image", "*", ""), this.arn("ec2", "snapshot", "*", "")],
      }),
      new PolicyStatement({
        actions: ["ec2:CreateTags"],
        resources: [this.arn("ec2", "image", "*", ""), this.arn("ec2", "snapshot", "*", "")],
        conditions: { StringEquals: { "ec2:CreateAction": "CreateImage" } },
      }),
      new PolicyStatement({
        actions: ["ec2:DeregisterImage", "ec2:DeleteSnapshot"],
        resources: [this.arn("ec2", "image", "*", ""), this.arn("ec2", "snapshot", "*", "")],
        conditions: ofEnvironment,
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
        resources: [machineRole.roleArn, servers.builderRole.roleArn],
        conditions: { StringEquals: { "iam:PassedToService": "ec2.amazonaws.com" } },
      }),
      new PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [bucket.arnForObjects("sessions/*/snapshot.json"), bucket.arnForObjects(templateResultKey("*"))],
      }),
      new PolicyStatement({ actions: ["s3:ListBucket"], resources: [bucket.bucketArn] }),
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
