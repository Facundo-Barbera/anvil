import { Stack } from "aws-cdk-lib";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { Construct } from "constructs";
import type { LifecycleBase } from "../contracts/pr10";

export class Lifecycle extends Construct {
  constructor(scope: Construct, id: string, { appRole, bucket }: LifecycleBase) {
    super(scope, id);
    const snapshots = "sessions/*/snapshot.json";

    appRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [bucket.arnForObjects(snapshots)],
      }),
    );
    appRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:ListBucket"],
        resources: [bucket.bucketArn],
      }),
    );
    appRole.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["ec2:ModifyInstanceAttribute"],
        resources: [
          Stack.of(this).formatArn({ service: "ec2", resource: "instance", resourceName: "*" }),
        ],
        conditions: { StringEquals: { "aws:ResourceTag/anvil:managed": "true" } },
      }),
    );
  }
}
