import {
  GatewayVpcEndpointAwsService,
  IpAddresses,
  Peer,
  Port,
  SecurityGroup,
  SubnetType,
  Vpc,
} from "aws-cdk-lib/aws-ec2";
import { Construct } from "constructs";

// The addresses that CloudFront asks an origin from, a list that AWS keeps in us-east-1.
export const CLOUDFRONT = "pl-3b927c52";

export class Network extends Construct {
  readonly vpc: Vpc;
  readonly workerSecurityGroup: SecurityGroup;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    this.vpc = new Vpc(this, "Vpc", {
      ipAddresses: IpAddresses.cidr("10.40.0.0/16"),
      maxAzs: 3,
      natGateways: 0,
      subnetConfiguration: [
        { name: "worker", subnetType: SubnetType.PUBLIC, cidrMask: 24, mapPublicIpOnLaunch: true },
        // No way in from the internet, and none out.
        { name: "private", subnetType: SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      gatewayEndpoints: { S3: { service: GatewayVpcEndpointAwsService.S3 } },
    });

    this.workerSecurityGroup = new SecurityGroup(this, "Workers", {
      vpc: this.vpc,
      description: "anvil workers: no inbound rules, web traffic out",
      allowAllOutbound: false,
    });
    this.workerSecurityGroup.addEgressRule(Peer.anyIpv4(), Port.tcp(443), "HTTPS");
    this.workerSecurityGroup.addEgressRule(Peer.anyIpv4(), Port.tcp(80), "Package mirrors");
  }
}
