import type { ILaunchTemplate, InstanceType } from "aws-cdk-lib/aws-ec2";

export interface WorkerTemplates {
  addWorkerTemplate(
    id: string,
    options: { instanceType: InstanceType; diskGiB: number; limitMinutes: number },
  ): ILaunchTemplate;
}
