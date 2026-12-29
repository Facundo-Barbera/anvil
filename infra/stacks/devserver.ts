import { InstanceType } from "aws-cdk-lib/aws-ec2";
import type { WorkerTemplates } from "../contracts/pr12";

export function addDevserverProfile(base: WorkerTemplates) {
  return base.addWorkerTemplate("DevserverWorker", {
    instanceType: new InstanceType("m7g.xlarge"),
    diskGiB: 60,
    limitMinutes: 240,
  });
}
