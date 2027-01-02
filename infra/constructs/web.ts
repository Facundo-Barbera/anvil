import { fileURLToPath } from "node:url";
import { Duration, Fn, RemovalPolicy } from "aws-cdk-lib";
import { Certificate } from "aws-cdk-lib/aws-certificatemanager";
import {
  AllowedMethods,
  CacheHeaderBehavior,
  CachePolicy,
  CacheQueryStringBehavior,
  Distribution,
  HeadersFrameOption,
  HeadersReferrerPolicy,
  HttpVersion,
  OriginProtocolPolicy,
  OriginRequestPolicy,
  PriceClass,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
  type BehaviorOptions,
} from "aws-cdk-lib/aws-cloudfront";
import { HttpOrigin, VpcOrigin } from "aws-cdk-lib/aws-cloudfront-origins";
import { Peer, Port, SecurityGroup, SubnetType, type IVpc } from "aws-cdk-lib/aws-ec2";
import { Platform } from "aws-cdk-lib/aws-ecr-assets";
import { Cluster, ContainerImage, CpuArchitecture, FargateService, FargateTaskDefinition, LogDrivers, OperatingSystemFamily, PropagatedTagSource } from "aws-cdk-lib/aws-ecs";
import { ApplicationLoadBalancer, ApplicationProtocol } from "aws-cdk-lib/aws-elasticloadbalancingv2";
import type { Role } from "aws-cdk-lib/aws-iam";
import type { FunctionUrl } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";
import { backendSettings } from "@anvil/protocol";
import { CLOUDFRONT } from "./network";

const PORT = 3000;
// The longest that CloudFront waits for an answer to begin.
const ANSWERS_WITHIN = Duration.seconds(120);

// What the backend answers. CloudFront asks it directly, so nobody has to learn another address and the website has no part in it.
const BACKEND_PATHS = ["/api/worker/*", "/api/proxy/*", "/api/webhooks/github", "/api/servers/boot", "/api/servers/report"];

interface WebProps {
  readonly domain: string;
  // In us-east-1, where CloudFront looks for it.
  readonly certificateArn: string;
  readonly vpc: IVpc;
  // The one that the backend has too: both run the same code of packages/server.
  readonly role: Role;
  readonly backend: FunctionUrl;
  readonly environment: Record<string, string>;
}

// The website: a container that is always on, behind a load balancer that only CloudFront reaches.
export class Web extends Construct {
  readonly cluster: Cluster;
  readonly service: FargateService;
  readonly distribution: Distribution;

  constructor(scope: Construct, id: string, { domain, certificateArn, vpc, role, backend, environment }: WebProps) {
    super(scope, id);

    this.cluster = new Cluster(this, "Cluster", { vpc });
    const taskDefinition = new FargateTaskDefinition(this, "Task", {
      // With half of it, the first page after a start took 2 s in place of 1.2 s, and every other one a quarter longer. 2 GB is the least
      // that goes with it.
      cpu: 1024,
      memoryLimitMiB: 2048,
      runtimePlatform: { cpuArchitecture: CpuArchitecture.ARM64, operatingSystemFamily: OperatingSystemFamily.LINUX },
      taskRole: role,
    });
    taskDefinition.addContainer("web", {
      image: ContainerImage.fromAsset(fileURLToPath(new URL("../../apps/web", import.meta.url)), {
        platform: Platform.LINUX_ARM64,
        exclude: ["*", "!Dockerfile", "!public", "!.next/standalone", "!.next/static"],
      }),
      portMappings: [{ containerPort: PORT }],
      environment: { ...environment, ANVIL_SETTINGS_NAME: backendSettings },
      logging: LogDrivers.awsLogs({
        streamPrefix: "web",
        logGroup: new LogGroup(this, "Logs", { retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
      }),
    });

    const entrance = new SecurityGroup(this, "LoadBalancerGroup", {
      vpc,
      description: "The load balancer of anvil: only CloudFront in",
      allowAllOutbound: false,
    });
    entrance.addIngressRule(Peer.prefixList(CLOUDFRONT), Port.tcp(80), "CloudFront");
    this.service = new FargateService(this, "Service", {
      cluster: this.cluster,
      taskDefinition,
      desiredCount: 1,
      // So that what a task costs has the tags of anvil.
      propagateTags: PropagatedTagSource.SERVICE,
      // A new one answers before the one it replaces goes.
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      circuitBreaker: { rollback: true },
      healthCheckGracePeriod: Duration.seconds(60),
      // A public address is how it reaches the internet without paying for a NAT.
      vpcSubnets: { subnetType: SubnetType.PUBLIC },
      assignPublicIp: true,
    });

    const balancer = new ApplicationLoadBalancer(this, "LoadBalancer", {
      vpc,
      vpcSubnets: { subnetType: SubnetType.PRIVATE_ISOLATED },
      internetFacing: false,
      securityGroup: entrance,
      idleTimeout: ANSWERS_WITHIN,
    });
    const listener = balancer.addListener("Http", { port: 80, open: false });
    listener.addTargets("Web", {
      port: PORT,
      protocol: ApplicationProtocol.HTTP,
      targets: [this.service.loadBalancerTarget({ containerName: "web", containerPort: PORT })],
      // A file, so that the database has no say in whether the website is well.
      healthCheck: { path: "/sign-in", interval: Duration.seconds(10), healthyThresholdCount: 2 },
      deregistrationDelay: Duration.seconds(30),
    });

    const website = VpcOrigin.withApplicationLoadBalancer(balancer, {
      protocolPolicy: OriginProtocolPolicy.HTTP_ONLY,
      readTimeout: ANSWERS_WITHIN,
      keepaliveTimeout: Duration.seconds(60),
    });
    const functions = new HttpOrigin(Fn.select(2, Fn.split("/", backend.url)), { readTimeout: ANSWERS_WITHIN });

    const headers = (id: string, more: Record<string, string> = {}) =>
      new ResponseHeadersPolicy(this, id, {
        securityHeadersBehavior: {
          contentSecurityPolicy: { contentSecurityPolicy: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'", override: false },
          contentTypeOptions: { override: true },
          frameOptions: { frameOption: HeadersFrameOption.DENY, override: false },
          referrerPolicy: { referrerPolicy: HeadersReferrerPolicy.NO_REFERRER, override: false },
          strictTransportSecurity: { accessControlMaxAge: Duration.days(730), override: true },
        },
        customHeadersBehavior: { customHeaders: Object.entries(more).map(([header, value]) => ({ header, value, override: true })) },
      });
    const safe = headers("Headers");
    const everything = { allowedMethods: AllowedMethods.ALLOW_ALL, cachePolicy: CachePolicy.CACHING_DISABLED, viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS };
    const toWebsite: BehaviorOptions = { ...everything, origin: website, originRequestPolicy: OriginRequestPolicy.ALL_VIEWER, responseHeadersPolicy: safe };
    // A function of AWS only answers to its own name.
    const toBackend: BehaviorOptions = {
      ...everything,
      origin: functions,
      originRequestPolicy: OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: safe,
    };

    this.distribution = new Distribution(this, "Distribution", {
      comment: "anvil",
      domainNames: [domain],
      certificate: Certificate.fromCertificateArn(this, "Certificate", certificateArn),
      httpVersion: HttpVersion.HTTP2_AND_3,
      priceClass: PriceClass.PRICE_CLASS_100,
      defaultBehavior: toWebsite,
      additionalBehaviors: {
        "/_next/static/*": { ...toWebsite, allowedMethods: AllowedMethods.ALLOW_GET_HEAD, cachePolicy: CachePolicy.CACHING_OPTIMIZED },
        // How a bot signs in. AWS gives this header another name on the way.
        "/api/mcp": { ...toBackend, responseHeadersPolicy: headers("McpHeaders", { "WWW-Authenticate": "Bearer" }) },
        // The same for everybody, for as long as it says. The webhooks of a check are sent there, so it also takes a POST.
        "/api/github/ready": {
          ...toBackend,
          cachePolicy: new CachePolicy(this, "AsItSays", {
            minTtl: Duration.seconds(0),
            defaultTtl: Duration.seconds(0),
            maxTtl: Duration.minutes(1),
            headerBehavior: CacheHeaderBehavior.none(),
            queryStringBehavior: CacheQueryStringBehavior.none(),
          }),
        },
        ...Object.fromEntries(BACKEND_PATHS.map((path) => [path, toBackend])),
      },
    });
  }
}
