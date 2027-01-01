import { fileURLToPath } from "node:url";
import { ArnFormat, Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import { PolicyStatement, type IGrantable, type Role } from "aws-cdk-lib/aws-iam";
import { Architecture, Code, Function as Lambda, FunctionUrlAuthType, InvokeMode, Runtime, type FunctionUrl } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";
import { backendName, backendSettings } from "@anvil/protocol";

const tokenParameter = "/anvil/sweeper-token";

interface BackendProps {
  // The role that the website takes too: both run the same code of packages/server.
  readonly role: Role;
  // Who else may call it directly.
  readonly callers: IGrantable[];
  readonly environment: Record<string, string>;
}

export class Backend extends Construct {
  readonly url: FunctionUrl;

  constructor(scope: Construct, id: string, { role, callers, environment }: BackendProps) {
    super(scope, id);
    const stack = Stack.of(this);

    const logGroup = new LogGroup(this, "Logs", { retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY });
    logGroup.grantWrite(role);
    const handler = new Lambda(this, "Function", {
      functionName: backendName,
      description: "The MCP server, the API of machines, the GitHub proxy and the flows of anvil",
      code: Code.fromAsset(fileURLToPath(new URL("../../apps/backend/dist", import.meta.url))),
      handler: "index.handler",
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      role,
      memorySize: 1024,
      timeout: Duration.minutes(5),
      // The next minute does what a failed call left.
      retryAttempts: 0,
      environment: { ...environment, TOKEN_PARAMETER: tokenParameter },
      logGroup,
    });
    // Anybody reaches the address, like that of the website, and every route asks who it is.
    this.url = handler.addFunctionUrl({ authType: FunctionUrlAuthType.NONE, invokeMode: InvokeMode.RESPONSE_STREAM });

    const parameter = (name: string) => stack.formatArn({ service: "ssm", resource: "parameter", resourceName: name.slice(1) });
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["ssm:GetParameter", "ssm:PutParameter"], resources: [parameter(backendSettings)] }));
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["ssm:GetParameter"], resources: [parameter(tokenParameter)] }));
    // By its name, because the function waits for the policy of its role, which is one of the callers.
    const named = stack.formatArn({ service: "lambda", resource: "function", resourceName: backendName, arnFormat: ArnFormat.COLON_RESOURCE_NAME });
    for (const caller of callers) {
      caller.grantPrincipal.addToPrincipalPolicy(new PolicyStatement({ actions: ["lambda:InvokeFunction"], resources: [named] }));
    }
  }
}
