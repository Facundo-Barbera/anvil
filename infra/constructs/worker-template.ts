import { Tags } from "aws-cdk-lib";
import {
  AmazonLinuxCpuType,
  BlockDeviceVolume,
  EbsDeviceVolumeType,
  InstanceInitiatedShutdownBehavior,
  InstanceType,
  LaunchTemplate,
  LaunchTemplateHttpTokens,
  MachineImage,
  type SecurityGroup,
} from "aws-cdk-lib/aws-ec2";
import type { Role } from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";
import { machineTags } from "@anvil/protocol";

export function createWorkerTemplate(
  scope: Construct,
  id: string,
  { machineRole, securityGroup }: { machineRole?: Role; securityGroup: SecurityGroup },
  { instanceType, diskGiB }: { instanceType: string; diskGiB: number },
) {
  const type = new InstanceType(instanceType);
  if (type.architecture !== "arm64") throw new Error(`${instanceType} is not an ARM instance type`);

  const template = new LaunchTemplate(scope, id, {
    role: machineRole,
    securityGroup,
    instanceType: type,
    machineImage: MachineImage.latestAmazonLinux2023({ cpuType: AmazonLinuxCpuType.ARM_64 }),
    blockDevices: [
      {
        deviceName: "/dev/xvda",
        volume: BlockDeviceVolume.ebs(diskGiB, {
          volumeType: EbsDeviceVolumeType.GP3,
          encrypted: true,
          deleteOnTermination: true,
        }),
      },
    ],
    httpTokens: LaunchTemplateHttpTokens.REQUIRED,
    httpPutResponseHopLimit: 1,
    instanceInitiatedShutdownBehavior: InstanceInitiatedShutdownBehavior.STOP,
  });
  Tags.of(template).add(machineTags.managed, "true");
  return template;
}
