import { PolicyStatement, type IGrantable } from "aws-cdk-lib/aws-iam";
import type { IBucket } from "aws-cdk-lib/aws-s3";
import type { ArtifactStorage, ArtifactStorageChoice } from "../contracts/artifact-storage";
import { threadSessionTag } from "../contracts/pr8";

class S3ArtifactStorage implements ArtifactStorage {
  readonly choice = "s3";

  constructor(private readonly bucket: IBucket) {}

  grantThreadWrite(machine: IGrantable) {
    machine.grantPrincipal.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:PutObject", "s3:AbortMultipartUpload"],
        resources: [this.bucket.arnForObjects(`artifacts/\${aws:PrincipalTag/${threadSessionTag}}/*`)],
      }),
    );
  }

  grantAppRead(app: IGrantable) {
    app.grantPrincipal.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:GetObject"],
        resources: [this.bucket.arnForObjects("artifacts/*")],
      }),
    );
  }
}

class OutsideAwsArtifactStorage implements ArtifactStorage {
  constructor(readonly choice: "supabase" | "undecided") {}

  grantThreadWrite() {}

  grantAppRead() {}
}

export function createArtifactStorage(choice: ArtifactStorageChoice, bucket: IBucket): ArtifactStorage {
  return choice === "s3" ? new S3ArtifactStorage(bucket) : new OutsideAwsArtifactStorage(choice);
}
