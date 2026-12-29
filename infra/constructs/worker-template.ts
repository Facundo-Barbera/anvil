import { Tags } from "aws-cdk-lib";
import {
  AmazonLinuxCpuType,
  BlockDeviceVolume,
  EbsDeviceVolumeType,
  InstanceInitiatedShutdownBehavior,
  LaunchTemplate,
  LaunchTemplateHttpTokens,
  MachineImage,
  type IMachineImage,
  type InstanceType,
  type SecurityGroup,
} from "aws-cdk-lib/aws-ec2";
import type { Role } from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";
import { machineTags } from "../contracts/pr8";

export interface WorkerTemplateOptions {
  readonly instanceType: InstanceType;
  readonly diskGiB: number;
  readonly limitMinutes: number;
  readonly machineImage?: IMachineImage;
}

interface WorkerIdentity {
  readonly role: Role;
  readonly securityGroup: SecurityGroup;
}

export function createWorkerTemplate(
  scope: Construct,
  id: string,
  identity: WorkerIdentity,
  options: WorkerTemplateOptions,
) {
  if (options.instanceType.architecture !== "arm64") {
    throw new Error(`${options.instanceType.toString()} is not an ARM instance type`);
  }

  const template = new LaunchTemplate(scope, id, {
    ...identity,
    instanceType: options.instanceType,
    machineImage:
      options.machineImage ?? MachineImage.latestAmazonLinux2023({ cpuType: AmazonLinuxCpuType.ARM_64 }),
    blockDevices: [
      {
        deviceName: "/dev/xvda",
        volume: BlockDeviceVolume.ebs(options.diskGiB, {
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
  Tags.of(template).add(machineTags.limitMinutes, String(options.limitMinutes));
  return template;
}
