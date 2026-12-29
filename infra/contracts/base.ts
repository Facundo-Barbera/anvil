import type { IVpc, LaunchTemplate, SecurityGroup } from "aws-cdk-lib/aws-ec2";
import type { Role } from "aws-cdk-lib/aws-iam";
import type { IFunction } from "aws-cdk-lib/aws-lambda";
import type { Bucket } from "aws-cdk-lib/aws-s3";
import type { WorkerTemplateOptions } from "../constructs/worker-template";
import type { ArtifactStorage } from "./artifact-storage";

export interface AnvilBase {
  readonly vpc: IVpc;
  readonly workerSecurityGroup: SecurityGroup;
  readonly bucket: Bucket;
  readonly artifacts: ArtifactStorage;
  readonly appRole: Role;
  readonly machineRole: Role;
  readonly threadStorageRole: Role;
  readonly claudeTokenRole: Role;
  readonly sweeper: IFunction;
  addWorkerTemplate(id: string, options: WorkerTemplateOptions): LaunchTemplate;
}
