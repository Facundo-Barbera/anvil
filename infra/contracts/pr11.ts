import type { IGrantable } from "aws-cdk-lib/aws-iam";

export interface GitHubActionProps {
  caller: IGrantable;
}
