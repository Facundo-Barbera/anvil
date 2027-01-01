import { RemovalPolicy, Stack } from "aws-cdk-lib";
import { Function as EdgeFunction, FunctionCode, FunctionRuntime, KeyValueStore } from "aws-cdk-lib/aws-cloudfront";
import { Peer, Port, SecurityGroup, type IVpc } from "aws-cdk-lib/aws-ec2";
import { Repository, TagMutability } from "aws-cdk-lib/aws-ecr";
import { CfnCluster } from "aws-cdk-lib/aws-ecs";
import { ManagedPolicy, PolicyStatement, Role, ServicePrincipal, type IRole } from "aws-cdk-lib/aws-iam";
import type { IFunction } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";
import { machineTags, serverPages, serverPort } from "@anvil/protocol";

// The addresses that CloudFront asks an origin from, a list that AWS keeps in us-east-1.
const CLOUDFRONT = "pl-3b927c52";

interface DevServersProps {
  readonly appUrl: string;
  readonly vpc: IVpc;
}

// What dev servers on Fargate need before one runs. Nothing here costs anything until then: the machines function starts
// the tasks, and makes the address of a project and the disk of a server when it needs them.
export class DevServers extends Construct {
  readonly builderRole: Role;
  // For infra/machines/settings.ts.
  readonly settings: Record<string, string>;
  private readonly repository: Repository;
  private readonly passed: IRole[];

  constructor(scope: Construct, id: string, { appUrl, vpc }: DevServersProps) {
    super(scope, id);

    this.repository = new Repository(this, "Containers", {
      imageTagMutability: TagMutability.IMMUTABLE,
      removalPolicy: RemovalPolicy.DESTROY,
      emptyOnDelete: true,
    });
    const cluster = new CfnCluster(this, "Cluster", { clusterSettings: [{ name: "containerInsights", value: "disabled" }] });
    const logs = new LogGroup(this, "Logs", { retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY });

    const securityGroup = new SecurityGroup(this, "Servers", {
      vpc,
      description: "Dev servers of anvil: only CloudFront in, web traffic out",
      allowAllOutbound: false,
    });
    securityGroup.addIngressRule(Peer.prefixList(CLOUDFRONT), Port.tcp(serverPort), "CloudFront");
    securityGroup.addEgressRule(Peer.anyIpv4(), Port.tcp(443), "HTTPS");
    securityGroup.addEgressRule(Peer.anyIpv4(), Port.tcp(80), "Package mirrors");

    const executionRole = new Role(this, "ExecutionRole", {
      description: "Pulls the container of a dev server and writes its log. What runs in it cannot use it",
      assumedBy: new ServicePrincipal("ecs-tasks.amazonaws.com"),
    });
    this.repository.grantPull(executionRole);
    logs.grantWrite(executionRole);
    const diskRole = new Role(this, "DiskRole", {
      description: "With it ECS makes and attaches the disks of dev servers",
      assumedBy: new ServicePrincipal("ecs.amazonaws.com"),
      managedPolicies: [ManagedPolicy.fromAwsManagedPolicyName("service-role/AmazonECSInfrastructureRolePolicyForVolumes")],
    });
    this.passed = [executionRole, diskRole];
    this.builderRole = new Role(this, "BuilderRole", {
      description: "The machine that makes the container of a dev server: sends it to the registry",
      assumedBy: new ServicePrincipal("ec2.amazonaws.com"),
    });
    // A push also reads what the registry already has: without ecr:BatchGetImage it is refused.
    this.repository.grantPullPush(this.builderRole);

    // Which task has the server of each address now.
    const store = new KeyValueStore(this, "Store");
    const router = new EdgeFunction(this, "Router", {
      comment: "Sends the requests of a dev server to the task that runs it",
      runtime: FunctionRuntime.JS_2_0,
      keyValueStore: store,
      code: FunctionCode.fromInline(`import cf from "cloudfront";
const servers = cf.kvs();
async function handler(event) {
  let domainName;
  try {
    domainName = await servers.get(event.context.distributionId);
  } catch (_) {
    return {
      statusCode: 302,
      statusDescription: "Found",
      headers: { location: { value: ${JSON.stringify(new URL(serverPages.settings, appUrl).href)} }, "cache-control": { value: "no-store" } },
    };
  }
  cf.updateRequestOrigin({ domainName: domainName, customOriginConfig: { port: ${serverPort}, protocol: "http", sslProtocols: ["TLSv1.2"] } });
  return event.request;
}
`),
    });

    this.settings = {
      cluster: cluster.attrArn,
      repository: this.repository.repositoryName,
      repositoryUri: this.repository.repositoryUri,
      securityGroup: securityGroup.securityGroupId,
      executionRole: executionRole.roleArn,
      diskRole: diskRole.roleArn,
      logGroup: logs.logGroupName,
      router: router.functionArn,
      store: store.keyValueStoreArn,
      origin: new URL(appUrl).host,
    };
  }

  // What the machines function may do with them, in a policy of its own because one has a largest size.
  allow(handler: IFunction) {
    const stack = Stack.of(this);
    const arn = (service: string, resource: string, resourceName = "*") => stack.formatArn({ service, resource, resourceName });
    const { cluster, store } = this.settings as { cluster: string; store: string };
    const [executionRole, diskRole] = this.passed as [IRole, IRole];
    const inCluster = { ArnEquals: { "ecs:cluster": cluster } };
    const definitions = arn("ecs", "task-definition", "anvil-dev-*");
    const [volumes, snapshots] = [arn("ec2", "volume"), stack.formatArn({ service: "ec2", resource: "snapshot", resourceName: "*", account: "" })];
    const ofServer = {
      StringEquals: { [`aws:ResourceTag/${machineTags.managed}`]: "true" },
      Null: { [`aws:ResourceTag/${machineTags.server}`]: "false" },
    };
    const asServer = { Null: { [`aws:RequestTag/${machineTags.server}`]: "false" } };

    new ManagedPolicy(this, "Manage", {
      description: "The dev servers of anvil on Fargate, for the machines function",
      roles: [handler.role!],
      statements: [
        new PolicyStatement({ actions: ["ecs:RegisterTaskDefinition", "ecs:DeleteTaskDefinitions"], resources: [definitions] }),
        // AWS cannot limit this one to some of them. It only marks one as not to be started again.
        new PolicyStatement({ actions: ["ecs:DeregisterTaskDefinition"], resources: ["*"] }),
        new PolicyStatement({ actions: ["ecs:RunTask"], resources: [definitions], conditions: inCluster }),
        new PolicyStatement({ actions: ["ecs:ListTasks", "ecs:DescribeTasks", "ecs:StopTask"], resources: ["*"], conditions: inCluster }),
        new PolicyStatement({
          actions: ["ecs:TagResource"],
          resources: [arn("ecs", "task")],
          conditions: { StringEquals: { "ecs:CreateAction": "RunTask" } },
        }),
        new PolicyStatement({
          actions: ["iam:PassRole"],
          resources: [executionRole.roleArn],
          conditions: { StringEquals: { "iam:PassedToService": "ecs-tasks.amazonaws.com" } },
        }),
        new PolicyStatement({
          actions: ["iam:PassRole"],
          resources: [diskRole.roleArn],
          conditions: { StringEquals: { "iam:PassedToService": "ecs.amazonaws.com" } },
        }),
        new PolicyStatement({
          actions: ["ec2:DescribeVolumes", "ec2:DescribeSnapshots", "ec2:DescribeSubnets", "ec2:DescribeNetworkInterfaces"],
          resources: ["*"],
        }),
        new PolicyStatement({ actions: ["ec2:CreateSnapshot", "ec2:DeleteVolume"], resources: [volumes], conditions: ofServer }),
        new PolicyStatement({ actions: ["ec2:CreateSnapshot"], resources: [snapshots], conditions: asServer }),
        new PolicyStatement({
          actions: ["ec2:CreateTags"],
          resources: [snapshots],
          conditions: { StringEquals: { "ec2:CreateAction": "CreateSnapshot" } },
        }),
        new PolicyStatement({ actions: ["ec2:DeleteSnapshot"], resources: [snapshots], conditions: ofServer }),
        new PolicyStatement({
          actions: ["ecr:DescribeImages", "ecr:ListImages", "ecr:BatchDeleteImage"],
          resources: [this.repository.repositoryArn],
        }),
        new PolicyStatement({ actions: ["cloudfront:ListDistributions"], resources: ["*"] }),
        new PolicyStatement({
          actions: ["cloudfront:CreateDistribution", "cloudfront:TagResource"],
          resources: [stack.formatArn({ service: "cloudfront", region: "", resource: "distribution", resourceName: "*" })],
          conditions: asServer,
        }),
        new PolicyStatement({
          actions: [
            "cloudfront-keyvaluestore:DescribeKeyValueStore",
            "cloudfront-keyvaluestore:ListKeys",
            "cloudfront-keyvaluestore:PutKey",
            "cloudfront-keyvaluestore:DeleteKey",
          ],
          resources: [store],
        }),
      ],
    });
  }
}
