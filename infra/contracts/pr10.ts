import type { Role } from "aws-cdk-lib/aws-iam";
import type { IBucket } from "aws-cdk-lib/aws-s3";

export interface LifecycleBase {
  readonly appRole: Role;
  readonly bucket: IBucket;
}
