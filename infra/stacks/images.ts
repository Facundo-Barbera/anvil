import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Aws, CfnParameter, Stack, type StackProps } from "aws-cdk-lib";
import { InstanceProfile, ManagedPolicy, Role, ServicePrincipal } from "aws-cdk-lib/aws-iam";
import {
  CfnComponent,
  CfnDistributionConfiguration,
  CfnImage,
  CfnImageRecipe,
  CfnInfrastructureConfiguration,
} from "aws-cdk-lib/aws-imagebuilder";
import type { Construct } from "constructs";
import { computeTypes, machineTags } from "@anvil/protocol";
import { installRelease } from "../machines/boot-script";

const document = JSON.stringify({
  schemaVersion: "1.0",
  parameters: [{ url: { type: "string" } }, { sha256: { type: "string" } }],
  phases: [
    {
      name: "build",
      steps: [
        {
          name: "Install",
          action: "ExecuteBash",
          inputs: {
            commands: [
              `set -euo pipefail\nmkdir -p /run/anvil\n${installRelease({ url: "{{ url }}", sha256: "{{ sha256 }}" })}
/opt/anvil/scripts/tools.sh
/opt/anvil/scripts/opencode.sh
/opt/anvil/scripts/npm-cache.sh || echo "The npm cache was not filled. Machines work without it." >&2`,
            ],
          },
        },
      ],
    },
  ],
});

// What a base image has installed, without the worker. A change of it makes the image of every environment anew, because
// their keys have it. Also the script that applies a template, because it decides what comes out.
const installed = createHash("sha256");
for (const name of ["packages.txt", "tools.sh", "opencode.sh", "browser.sh", "apply-environment.sh", "build-container.sh"]) {
  installed.update(readFileSync(new URL(`../../apps/worker/scripts/${name}`, import.meta.url)));
}
const base = installed.digest("hex").slice(0, 16);

export class ImagesStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const parameter = (name: string) => new CfnParameter(this, name).valueAsString;
    const [url, sha256] = [parameter("WorkerUrl"), parameter("WorkerSha256")];
    const [subnetId, securityGroup] = [parameter("Subnet"), parameter("SecurityGroup")];

    const builder = new InstanceProfile(this, "Builder", {
      role: new Role(this, "BuilderRole", {
        assumedBy: new ServicePrincipal("ec2.amazonaws.com"),
        managedPolicies: ["AmazonSSMManagedInstanceCore", "EC2InstanceProfileForImageBuilder"].map((name) =>
          ManagedPolicy.fromAwsManagedPolicyName(name),
        ),
      }),
    });
    const cleaner = new Role(this, "Cleaner", {
      description: "Deletes a machine image once a newer one replaces it",
      assumedBy: new ServicePrincipal("imagebuilder.amazonaws.com"),
      managedPolicies: [
        ManagedPolicy.fromAwsManagedPolicyName("service-role/EC2ImageBuilderLifecycleExecutionPolicy"),
      ],
    });

    // Components and recipes cannot change, so their names carry what is in them.
    const contents = createHash("sha256").update(document).digest("hex").slice(0, 8);
    const component = new CfnComponent(this, "Worker", {
      name: `anvil-worker-${contents}`,
      version: "1.0.0",
      platform: "Linux",
      data: document,
    });

    for (const [runsOn, { instanceType }] of Object.entries(computeTypes)) {
      const name = `anvil-${runsOn}`;
      const recipe = new CfnImageRecipe(this, `${runsOn}-recipe`, {
        name: `${name}-${contents}-${sha256}`,
        version: "1.0.0",
        parentImage: `arn:${Aws.PARTITION}:imagebuilder:${this.region}:aws:image/amazon-linux-2023-arm64/x.x.x`,
        components: [
          {
            componentArn: component.attrArn,
            parameters: [
              { name: "url", value: [url] },
              { name: "sha256", value: [sha256] },
            ],
          },
        ],
        blockDeviceMappings: [
          { deviceName: "/dev/xvda", ebs: { volumeSize: 8, volumeType: "gp3", deleteOnTermination: true } },
        ],
      });
      const infrastructure = new CfnInfrastructureConfiguration(this, `${runsOn}-infrastructure`, {
        name,
        instanceProfileName: builder.instanceProfileName,
        instanceTypes: [instanceType],
        subnetId,
        securityGroupIds: [securityGroup],
        instanceMetadataOptions: { httpTokens: "required", httpPutResponseHopLimit: 1 },
      });
      const distribution = new CfnDistributionConfiguration(this, `${runsOn}-distribution`, {
        name,
        distributions: [
          {
            region: this.region,
            amiDistributionConfiguration: {
              Name: `${name} {{ imagebuilder:buildDate }}`,
              AmiTags: { [machineTags.managed]: "true", [machineTags.runsOn]: runsOn, [machineTags.base]: base },
            },
          },
        ],
      });
      new CfnImage(this, `${runsOn}-image`, {
        imageRecipeArn: recipe.attrArn,
        infrastructureConfigurationArn: infrastructure.attrArn,
        distributionConfigurationArn: distribution.attrArn,
        imageTestsConfiguration: { imageTestsEnabled: false },
        enhancedImageMetadataEnabled: false,
        deletionSettings: { executionRole: cleaner.roleArn },
      });
    }
  }
}
