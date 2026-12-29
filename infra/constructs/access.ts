import { Duration, Stack } from "aws-cdk-lib";
import type { IVpc, LaunchTemplate, SecurityGroup } from "aws-cdk-lib/aws-ec2";
import {
  ArnPrincipal,
  OidcProviderNative,
  PolicyStatement,
  Role,
  ServicePrincipal,
  SessionTagsPrincipal,
  WebIdentityPrincipal,
} from "aws-cdk-lib/aws-iam";
import type { IBucket } from "aws-cdk-lib/aws-s3";
import { CfnSecret } from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import type { ArtifactStorage } from "../contracts/artifact-storage";
import { machineTags, threadSessionTag } from "../contracts/pr8";

interface AccessProps {
  readonly vercelTeam: string;
  readonly vercelProject: string;
  readonly vpc: IVpc;
  readonly workerSecurityGroup: SecurityGroup;
  readonly bucket: IBucket;
  readonly artifacts: ArtifactStorage;
  readonly claudeToken: CfnSecret;
}

export class Access extends Construct {
  readonly appRole: Role;
  readonly machineRole: Role;
  readonly threadStorageRole: Role;
  readonly claudeTokenRole: Role;

  constructor(scope: Construct, id: string, props: AccessProps) {
    super(scope, id);

    this.machineRole = this.createMachineRole();
    this.appRole = this.createAppRole(props);
    this.claudeTokenRole = this.createClaudeTokenRole(props.claudeToken);
    this.threadStorageRole = this.createThreadStorageRole(props.bucket, props.artifacts);
  }

  allowLaunch(template: LaunchTemplate) {
    const stack = Stack.of(this);
    const templateArn = stack.formatArn({
      service: "ec2",
      resource: "launch-template",
      resourceName: template.launchTemplateId,
    });

    this.appRole.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["ec2:RunInstances"], resources: [templateArn] }),
    );
    this.appRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ec2:RunInstances"],
        resources: [stack.formatArn({ service: "ec2", resource: "instance", resourceName: "*" })],
        conditions: {
          ArnEquals: { "ec2:LaunchTemplate": templateArn },
          StringEquals: { "ec2:InstanceType": template.instanceType!.toString() },
        },
      }),
    );
    this.appRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ec2:RunInstances"],
        resources: [stack.formatArn({ service: "ec2", account: "", resource: "image", resourceName: "*" })],
        conditions: {
          ArnEquals: { "ec2:LaunchTemplate": templateArn },
          Bool: { "ec2:IsLaunchTemplateResource": "true" },
        },
      }),
    );
  }

  private createMachineRole() {
    const role = new Role(this, "MachineRole", {
      description: "anvil machines: Session Manager only",
      assumedBy: new ServicePrincipal("ec2.amazonaws.com"),
    });
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: [
          "ssm:UpdateInstanceInformation",
          "ssmmessages:CreateControlChannel",
          "ssmmessages:CreateDataChannel",
          "ssmmessages:OpenControlChannel",
          "ssmmessages:OpenDataChannel",
        ],
        resources: ["*"],
      }),
    );
    return role;
  }

  private createAppRole({ vercelTeam, vercelProject, vpc, workerSecurityGroup, bucket, artifacts }: AccessProps) {
    const stack = Stack.of(this);
    const issuer = `oidc.vercel.com/${vercelTeam}`;
    const provider = new OidcProviderNative(this, "Vercel", {
      url: `https://${issuer}`,
      clientIds: [`https://vercel.com/${vercelTeam}`],
    });
    const role = new Role(this, "AppRole", {
      description: "anvil on Vercel, production only",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, {
        StringEquals: {
          [`${issuer}:aud`]: `https://vercel.com/${vercelTeam}`,
          [`${issuer}:sub`]: `owner:${vercelTeam}:project:${vercelProject}:environment:production`,
        },
      }),
    });

    const ec2Arn = (resource: string, resourceName = "*") =>
      stack.formatArn({ service: "ec2", resource, resourceName });
    const managed = { StringEquals: { [`aws:ResourceTag/${machineTags.managed}`]: "true" } };

    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ec2:RunInstances"],
        resources: [
          ec2Arn("network-interface"),
          ec2Arn("volume"),
          ec2Arn("security-group", workerSecurityGroup.securityGroupId),
          ...vpc.publicSubnets.map((subnet) => ec2Arn("subnet", subnet.subnetId)),
        ],
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ec2:CreateTags"],
        resources: [ec2Arn("instance"), ec2Arn("volume")],
        conditions: { StringEquals: { "ec2:CreateAction": "RunInstances" } },
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ec2:CreateTags", "ec2:DeleteTags"],
        resources: [ec2Arn("instance")],
        conditions: {
          ...managed,
          "ForAllValues:StringEquals": { "aws:TagKeys": [machineTags.idleSince, machineTags.savedAt] },
          Null: { "aws:TagKeys": "false" },
        },
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ec2:StartInstances", "ec2:StopInstances", "ec2:TerminateInstances"],
        resources: [ec2Arn("instance")],
        conditions: managed,
      }),
    );
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["ec2:DescribeInstances"], resources: ["*"] }));
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["iam:PassRole"],
        resources: [this.machineRole.roleArn],
        conditions: { StringEquals: { "iam:PassedToService": "ec2.amazonaws.com" } },
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: [bucket.arnForObjects("plans/*")],
      }),
    );
    artifacts.grantAppRead(role);
    return role;
  }

  private createClaudeTokenRole(claudeToken: CfnSecret) {
    const role = new Role(this, "ClaudeTokenRole", {
      description: "Reads the Claude token once per boot",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new ArnPrincipal(this.appRole.roleArn),
    });
    role.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["secretsmanager:GetSecretValue"], resources: [claudeToken.ref] }),
    );
    role.grantAssumeRole(this.appRole);
    return role;
  }

  private createThreadStorageRole(bucket: IBucket, artifacts: ArtifactStorage) {
    const threadPrefix = `sessions/\${aws:PrincipalTag/${threadSessionTag}}/*`;
    const role = new Role(this, "ThreadStorageRole", {
      description: "Files of one thread, selected by the thread_id session tag",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new SessionTagsPrincipal(
        new ArnPrincipal(this.appRole.roleArn).withConditions({
          StringLike: { [`aws:RequestTag/${threadSessionTag}`]: "?*" },
        }),
      ),
    });
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload"],
        resources: [bucket.arnForObjects(threadPrefix)],
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:ListBucket"],
        resources: [bucket.bucketArn],
        conditions: { StringLike: { "s3:prefix": threadPrefix } },
      }),
    );
    artifacts.grantThreadWrite(role);
    this.appRole.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["sts:AssumeRole", "sts:TagSession"], resources: [role.roleArn] }),
    );
    return role;
  }
}
