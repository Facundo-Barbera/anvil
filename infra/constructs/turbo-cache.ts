import { Duration, RemovalPolicy } from "aws-cdk-lib";
import type { IGrantable, Role } from "aws-cdk-lib/aws-iam";
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from "aws-cdk-lib/aws-s3";
import { Secret } from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import { turboCache } from "@anvil/protocol";

interface TurboCacheProps {
  readonly machineRole: Role;
  readonly ciRole: Role;
  readonly pullRequestRole: Role;
}

// The machines have one role, so the worker keeps each of them to the folder of its person.
type Folder = "ci" | "threads";

// What turbo built, for the machines of threads and CI. See packages/turbo-cache.
export class TurboCache extends Construct {
  readonly bucket: Bucket;

  constructor(scope: Construct, id: string, { machineRole, ciRole, pullRequestRole }: TurboCacheProps) {
    super(scope, id);

    this.bucket = new Bucket(this, "Bucket", {
      bucketName: turboCache.bucket,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      encryption: BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      lifecycleRules: [
        { expiration: Duration.days(turboCache.keptDays), abortIncompleteMultipartUploadAfter: Duration.days(1) },
      ],
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const key = new Secret(this, "Key", {
      secretName: turboCache.keySecret,
      description: "Signs what the shared turbo cache holds",
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const allow = (role: IGrantable, readFrom: Folder[], writeAs?: Folder) => {
      key.grantRead(role);
      for (const writer of readFrom) this.bucket.grantRead(role, `${writer}/*`);
      if (writeAs) this.bucket.grantPut(role, `${writeAs}/*`);
    };
    allow(machineRole, ["ci", "threads"], "threads");
    allow(ciRole, ["ci"], "ci");
    allow(pullRequestRole, ["ci"]);
  }
}
