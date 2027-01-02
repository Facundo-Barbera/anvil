import { CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { InstanceClass, InstanceSize, InstanceType, SecurityGroup, SubnetType, type IVpc } from "aws-cdk-lib/aws-ec2";
import { Cluster, ContainerImage, CpuArchitecture, FargateTaskDefinition } from "aws-cdk-lib/aws-ecs";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { CaCertificate, Credentials, DatabaseInstance, DatabaseInstanceEngine, ParameterGroup, PostgresEngineVersion, StorageType } from "aws-cdk-lib/aws-rds";
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { Construct } from "constructs";
import type { Access } from "./access";

interface DataProps {
  readonly vpc: IVpc;
  readonly access: Access;
}

// The database of anvil and what stands in front of it.
export class Data extends Construct {
  readonly database: DatabaseInstance;

  constructor(scope: Construct, id: string, { vpc, access }: DataProps) {
    super(scope, id);
    const stack = Stack.of(this);

    const engine = DatabaseInstanceEngine.postgres({ version: PostgresEngineVersion.of("17.12", "17") });
    this.database = new DatabaseInstance(this, "Database", {
      instanceIdentifier: "anvil",
      engine,
      instanceType: InstanceType.of(InstanceClass.T4G, InstanceSize.SMALL),
      vpc,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_ISOLATED },
      publiclyAccessible: false,
      // The website and the backend sign in with their role, so neither needs a password.
      iamAuthentication: true,
      credentials: Credentials.fromGeneratedSecret("postgres", { secretName: "anvil/database/postgres" }),
      parameterGroup: new ParameterGroup(this, "Parameters", {
        engine,
        description: "anvil",
        parameters: {
          shared_preload_libraries: "pg_stat_statements",
          "rds.force_ssl": "1",
        },
      }),
      caCertificate: CaCertificate.RDS_CA_RSA2048_G1,
      storageType: StorageType.GP3,
      allocatedStorage: 20,
      storageEncrypted: true,
      backupRetention: Duration.days(7),
      preferredBackupWindow: "08:00-08:30",
      preferredMaintenanceWindow: "sun:10:30-sun:11:00",
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    this.database.grantConnect(access.appRole, "anvil_app");

    // The last copies of the database from before RDS.
    new Bucket(this, "Backups", {
      bucketName: `anvil-backups-${stack.account}`,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      versioned: true,
      lifecycleRules: [{ abortIncompleteMultipartUploadAfter: Duration.days(1) }],
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const role = access.createWorkflowRole("DataRole", "Anvil-github-data", "Workflows of anvil that work with its database");

    // Stays for 3 hours next to the database, which nothing outside reaches, and a tunnel of Session Manager goes through it. It
    // costs nothing until scripts/with-database.sh starts it, which also ends it.
    const cluster = new Cluster(this, "Cluster", { vpc });
    const tools = new FargateTaskDefinition(this, "Tools", {
      cpu: 256,
      memoryLimitMiB: 512,
      runtimePlatform: { cpuArchitecture: CpuArchitecture.ARM64 },
    });
    tools.addContainer("tools", {
      image: ContainerImage.fromRegistry("public.ecr.aws/amazonlinux/amazonlinux:2023"),
      command: ["sleep", "10800"],
    });
    const taskSecurityGroup = new SecurityGroup(this, "ToolsSecurityGroup", { vpc, description: "Scripts that run next to the database of anvil" });
    this.database.connections.allowDefaultPortFrom(taskSecurityGroup);
    tools.addToTaskRolePolicy(
      new PolicyStatement({
        actions: ["ssmmessages:CreateControlChannel", "ssmmessages:CreateDataChannel", "ssmmessages:OpenControlChannel", "ssmmessages:OpenDataChannel"],
        resources: ["*"],
      }),
    );
    tools.grantRun(role);
    // What the scripts that work with the database also read and store: the e2e token and the tokens of bots.
    const secrets = (name: string) => stack.formatArn({ service: "secretsmanager", resource: `secret:${name}` });
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["secretsmanager:GetSecretValue"], resources: [secrets("anvil/e2e-token*")] }));
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["secretsmanager:CreateSecret", "secretsmanager:PutSecretValue"], resources: [secrets("anvil/bots/*")] }));
    // For scripts/with-database.sh.
    this.database.secret!.grantRead(role);
    const tasks = stack.formatArn({ service: "ecs", resource: "task", resourceName: `${cluster.clusterName}/*` });
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ssm:StartSession"],
        resources: [tasks, stack.formatArn({ service: "ssm", resource: "document", resourceName: "AWS-StartPortForwardingSessionToRemoteHost", account: "" })],
      }),
    );
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["ecs:DescribeTasks", "ecs:StopTask"], resources: ["*"], conditions: { ArnEquals: { "ecs:cluster": cluster.clusterArn } } }));
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["cloudformation:DescribeStacks"],
        resources: [stack.formatArn({ service: "cloudformation", resource: "stack", resourceName: `${stack.stackName}/*` })],
      }),
    );
    const output = (name: string, value: string) => new CfnOutput(stack, name, { value });
    output("DataCluster", cluster.clusterName);
    output("DataTask", tools.taskDefinitionArn);
    output("DataTaskSecurityGroup", taskSecurityGroup.securityGroupId);
  }
}
