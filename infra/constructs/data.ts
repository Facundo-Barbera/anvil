import { CfnOutput, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { InstanceClass, InstanceSize, InstanceType, SecurityGroup, SubnetType, type IVpc } from "aws-cdk-lib/aws-ec2";
import { Cluster, ContainerImage, CpuArchitecture, FargateTaskDefinition, LogDrivers, Secret } from "aws-cdk-lib/aws-ecs";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { CaCertificate, Credentials, DatabaseInstance, DatabaseInstanceEngine, ParameterGroup, PostgresEngineVersion, StorageType } from "aws-cdk-lib/aws-rds";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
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

    const backups = new Bucket(this, "Backups", {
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
    backups.grantReadWrite(role);

    // Runs a script next to the database, which nothing outside reaches, and ends. Without a script it stays for 3 hours, and a
    // tunnel of Session Manager goes through it. It costs nothing until somebody starts it.
    const cluster = new Cluster(this, "Cluster", { vpc });
    const logs = new LogGroup(this, "Logs", { retention: RetentionDays.ONE_MONTH, removalPolicy: RemovalPolicy.DESTROY });
    const tools = new FargateTaskDefinition(this, "Tools", {
      cpu: 1024,
      memoryLimitMiB: 2048,
      runtimePlatform: { cpuArchitecture: CpuArchitecture.ARM64 },
    });
    const secret = this.database.secret!;
    tools.addContainer("tools", {
      image: ContainerImage.fromRegistry("public.ecr.aws/amazonlinux/amazonlinux:2023"),
      command: ["bash", "-c", 'if [ -z "$SCRIPT" ]; then exec sleep 10800; fi; dnf install -y -q postgresql17 awscli-2 diffutils > /dev/null && aws s3 cp --only-show-errors "$SCRIPT" /tmp/script.sh && bash /tmp/script.sh'],
      environment: { PGHOST: this.database.dbInstanceEndpointAddress, PGUSER: "postgres" },
      secrets: { PGPASSWORD: Secret.fromSecretsManager(secret, "password") },
      logging: LogDrivers.awsLogs({ logGroup: logs, streamPrefix: "tools" }),
    });
    const taskSecurityGroup = new SecurityGroup(this, "ToolsSecurityGroup", { vpc, description: "Scripts that run next to the database of anvil" });
    this.database.connections.allowDefaultPortFrom(taskSecurityGroup);
    backups.grantReadWrite(tools.taskRole);
    tools.addToTaskRolePolicy(
      new PolicyStatement({
        actions: ["ssmmessages:CreateControlChannel", "ssmmessages:CreateDataChannel", "ssmmessages:OpenControlChannel", "ssmmessages:OpenDataChannel"],
        resources: ["*"],
      }),
    );
    tools.grantRun(role);
    logs.grantRead(role);
    // What the scripts that work with the database also read and store: the e2e token and the tokens of bots.
    const secrets = (name: string) => stack.formatArn({ service: "secretsmanager", resource: `secret:${name}` });
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["secretsmanager:GetSecretValue"], resources: [secrets("anvil/e2e-token*")] }));
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["secretsmanager:CreateSecret", "secretsmanager:PutSecretValue"], resources: [secrets("anvil/bots/*")] }));
    // For scripts/with-database.sh.
    secret.grantRead(role);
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
    output("DataLogs", logs.logGroupName);
  }
}
