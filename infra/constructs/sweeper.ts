import { fileURLToPath } from "node:url";
import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { Architecture, Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Schedule, ScheduleExpression } from "aws-cdk-lib/aws-scheduler";
import { LambdaInvoke } from "aws-cdk-lib/aws-scheduler-targets";
import { Construct } from "constructs";
import { machineTags, sweeperTickPath } from "../contracts/pr8";

const tokenParameter = "/anvil/sweeper-token";

export class Sweeper extends Construct {
  readonly handler: NodejsFunction;

  constructor(scope: Construct, id: string, props: { appUrl: string }) {
    super(scope, id);
    const stack = Stack.of(this);

    this.handler = new NodejsFunction(this, "Function", {
      description: "Stops and ends anvil machines, then ticks the app",
      entry: fileURLToPath(new URL("../sweeper/index.ts", import.meta.url)),
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.minutes(1),
      memorySize: 256,
      bundling: { format: OutputFormat.ESM, minify: true },
      environment: {
        TICK_URL: new URL(sweeperTickPath, props.appUrl).toString(),
        TOKEN_PARAMETER: tokenParameter,
      },
      logGroup: new LogGroup(this, "Logs", {
        retention: RetentionDays.TWO_WEEKS,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });

    this.handler.addToRolePolicy(
      new PolicyStatement({ actions: ["ec2:DescribeInstances"], resources: ["*"] }),
    );
    this.handler.addToRolePolicy(
      new PolicyStatement({
        actions: ["ec2:StopInstances", "ec2:TerminateInstances"],
        resources: [stack.formatArn({ service: "ec2", resource: "instance", resourceName: "*" })],
        conditions: { StringEquals: { [`aws:ResourceTag/${machineTags.managed}`]: "true" } },
      }),
    );
    this.handler.addToRolePolicy(
      new PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [
          stack.formatArn({ service: "ssm", resource: "parameter", resourceName: tokenParameter.slice(1) }),
        ],
      }),
    );

    new Schedule(this, "Schedule", {
      description: "anvil sweeper",
      schedule: ScheduleExpression.rate(Duration.minutes(5)),
      target: new LambdaInvoke(this.handler, { retryAttempts: 0 }),
    });
  }
}
