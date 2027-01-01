import { fileURLToPath } from "node:url";
import { ArnFormat, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { Alarm, Metric, TreatMissingData } from "aws-cdk-lib/aws-cloudwatch";
import { LambdaAction } from "aws-cdk-lib/aws-cloudwatch-actions";
import { PolicyStatement, type IGrantable, type Role } from "aws-cdk-lib/aws-iam";
import { Architecture, Code, Function as Lambda, RecursiveLoop, FunctionUrlAuthType, InvokeMode, Runtime, type FunctionUrl } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Schedule, ScheduleExpression, ScheduleTargetInput } from "aws-cdk-lib/aws-scheduler";
import { LambdaInvoke } from "aws-cdk-lib/aws-scheduler-targets";
import { Construct } from "constructs";
import { backendName, backendSettings, flowsName, rehearsalSettings, troubleAlarm, troubleMetric, type FlowsRequest } from "@anvil/protocol";

const tokenParameter = "/anvil/sweeper-token";

interface BackendProps {
  // The role that the website takes too: both run the same code of packages/server.
  readonly role: Role;
  // Who else may call them directly.
  readonly callers: IGrantable[];
  readonly environment: Record<string, string>;
  // For a copy of the data: with names and settings of its own, and nothing that calls it by itself.
  readonly isRehearsal?: boolean;
}

export const rehearsalFlows = `${flowsName}-rehearsal`;

export class Backend extends Construct {
  readonly url: FunctionUrl;

  constructor(scope: Construct, id: string, { role, callers, environment, isRehearsal = false }: BackendProps) {
    super(scope, id);
    const stack = Stack.of(this);

    // Two functions from one bundle. The first keeps the id it always had, because another one would change its address.
    const create = (id: string, functionName: string, file: string, description: string) => {
      const logGroup = new LogGroup(this, `${id}Logs`, { retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY });
      logGroup.grantWrite(role);
      return new Lambda(this, `${id}Function`, {
        functionName,
        description,
        code: Code.fromAsset(fileURLToPath(new URL("../../apps/backend/dist", import.meta.url))),
        handler: `${file}.handler`,
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        role,
        memorySize: 1024,
        timeout: Duration.minutes(5),
        // The next minute does what a failed call left.
        retryAttempts: 0,
        // flows calls itself while the database does not answer, and ends with that. See recovery.ts of packages/server.
        recursiveLoop: RecursiveLoop.ALLOW,
        environment: { ...environment, TOKEN_PARAMETER: tokenParameter, ...(isRehearsal && { ANVIL_FLOWS_NAME: rehearsalFlows, ANVIL_SETTINGS_NAME: rehearsalSettings }) },
        logGroup,
      });
    };
    const [name, flowsOf, settings] = isRehearsal ? [`${backendName}-rehearsal`, rehearsalFlows, rehearsalSettings] : [backendName, flowsName, backendSettings];
    const handler = create("", name, "index", "The MCP server, the API of machines, the GitHub proxy and the webhook of GitHub of anvil");
    const flows = create("Flows", flowsOf, "flows", "The flows of anvil, its threads that wait, its webhooks and its job of every minute");
    if (!isRehearsal) this.runByItself(flows, role);
    // Anybody reaches the address, like that of the website, and every route asks who it is.
    this.url = handler.addFunctionUrl({ authType: FunctionUrlAuthType.NONE, invokeMode: InvokeMode.RESPONSE_STREAM });

    const parameter = (name: string) => stack.formatArn({ service: "ssm", resource: "parameter", resourceName: name.slice(1) });
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["ssm:GetParameter", "ssm:PutParameter"], resources: [parameter(settings)] }));
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["ssm:GetParameter"], resources: [parameter(tokenParameter)] }));
    // By their names, because the functions wait for the policy of their role, which is one of the callers.
    const named = [name, flowsOf].map((resourceName) =>
      stack.formatArn({ service: "lambda", resource: "function", resourceName, arnFormat: ArnFormat.COLON_RESOURCE_NAME }),
    );
    for (const caller of callers) {
      caller.grantPrincipal.addToPrincipalPolicy(new PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: named }));
    }
  }

  // The minute, and the alarm of the database.
  private runByItself(flows: Lambda, role: Role) {
    const minute: FlowsRequest = { minute: true };
    new Schedule(this, "Minute", {
      description: "Asks the database of anvil whether anything is due",
      schedule: ScheduleExpression.rate(Duration.minutes(1)),
      // The next minute asks again.
      target: new LambdaInvoke(flows, { input: ScheduleTargetInput.fromObject(minute), retryAttempts: 0, maxEventAge: Duration.minutes(1) }),
    });
    // One alarm for each time that the database fails or is slow: it goes on at once. Silence keeps it as it is, and it
    // ends after minutes in which flows asked the database and got an answer.
    const trouble = new Alarm(this, "DatabaseTrouble", {
      alarmDescription: "The database of anvil fails or is slow. anvil-flows tells a bot, also when it is over",
      alarmName: troubleAlarm.name,
      metric: new Metric({ ...troubleMetric, statistic: "Sum", period: Duration.minutes(1) }),
      threshold: troubleAlarm.threshold,
      evaluationPeriods: 5,
      datapointsToAlarm: 1,
      treatMissingData: TreatMissingData.IGNORE,
    });
    trouble.addAlarmAction(new LambdaAction(flows));
    trouble.addOkAction(new LambdaAction(flows));
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["cloudwatch:PutMetricData"],
        resources: ["*"],
        conditions: { StringEquals: { "cloudwatch:namespace": troubleMetric.namespace } },
      }),
    );
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["cloudwatch:DescribeAlarms"], resources: ["*"] }));
  }
}
