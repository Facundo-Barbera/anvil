import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { InstanceClass, InstanceSize, InstanceType, SubnetType, type IVpc } from "aws-cdk-lib/aws-ec2";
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
      credentials: Credentials.fromGeneratedSecret("postgres", { secretName: "anvil/database/postgres" }),
      parameterGroup: new ParameterGroup(this, "Parameters", {
        engine,
        description: "anvil",
        parameters: {
          // pg_cron settles the threads each minute, in the one database that there is.
          shared_preload_libraries: "pg_stat_statements,pg_cron",
          "cron.database_name": "postgres",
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

    const role = access.createWorkflowRole("DataRole", "Anvil-github-data", "Workflows of anvil that copy the database and the settings of sign-in");
    backups.grantReadWrite(role);
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["secretsmanager:CreateSecret", "secretsmanager:PutSecretValue", "secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"],
        resources: [stack.formatArn({ service: "secretsmanager", resource: "secret:anvil/auth/*" })],
      }),
    );
  }
}
