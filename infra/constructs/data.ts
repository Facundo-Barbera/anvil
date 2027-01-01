import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { Construct } from "constructs";
import type { Access } from "./access";

interface DataProps {
  readonly access: Access;
}

// The database of anvil and what stands in front of it.
export class Data extends Construct {
  constructor(scope: Construct, id: string, { access }: DataProps) {
    super(scope, id);
    const stack = Stack.of(this);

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
