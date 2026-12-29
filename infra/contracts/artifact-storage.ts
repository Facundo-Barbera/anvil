import type { IGrantable } from "aws-cdk-lib/aws-iam";

export type ArtifactStorageChoice = "s3" | "supabase" | "undecided";

export interface ArtifactStorage {
  readonly choice: ArtifactStorageChoice;
  grantThreadWrite(machine: IGrantable): void;
  grantAppRead(app: IGrantable): void;
}
