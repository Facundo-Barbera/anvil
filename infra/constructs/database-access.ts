import { fileURLToPath } from "node:url";
import { Duration, RemovalPolicy } from "aws-cdk-lib";
import { SecurityGroup, SubnetType, type IVpc } from "aws-cdk-lib/aws-ec2";
import { ManagedPolicy, Role, ServicePrincipal, type IGrantable } from "aws-cdk-lib/aws-iam";
import { Architecture, Code, Function as Lambda, Runtime } from "aws-cdk-lib/aws-lambda";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import type { DatabaseInstance } from "aws-cdk-lib/aws-rds";
import { Construct } from "constructs";

const user = "anvil_app";

interface DatabaseAccessProps {
  readonly vpc: IVpc;
  readonly database: DatabaseInstance;
  readonly caller: IGrantable;
}

// How the backend reaches the database. A function in the network of RDS has no internet without a NAT, which costs money each
// hour, and the backend needs GitHub. So the backend stays outside and asks a function that is inside. It runs what it is given,
// so it can do nothing else: connect as one user and write its log.
export class DatabaseAccess extends Construct {
  readonly production: Lambda;
  readonly rehearsal: Lambda;
  // For who is in the network of RDS and asks it directly.
  readonly direct: Record<string, string>;

  constructor(scope: Construct, id: string, { vpc, database, caller }: DatabaseAccessProps) {
    super(scope, id);
    const securityGroup = new SecurityGroup(this, "Group", { vpc, description: "The function that asks the database of anvil" });
    database.connections.allowDefaultPortFrom(securityGroup);
    const role = new Role(this, "Role", {
      assumedBy: new ServicePrincipal("lambda.amazonaws.com"),
      managedPolicies: [ManagedPolicy.fromAwsManagedPolicyName("service-role/AWSLambdaVPCAccessExecutionRole")],
    });
    database.grantConnect(role, user);

    const place = (name: string) => ({ DATABASE_HOST: database.dbInstanceEndpointAddress, DATABASE_NAME: name, DATABASE_USER: user });
    this.direct = place("anvil");
    const create = (id: string, functionName: string, name: string) =>
      new Lambda(this, id, {
        functionName,
        description: `Asks the database ${name} for the backend of anvil`,
        code: Code.fromAsset(fileURLToPath(new URL("../../apps/backend/dist", import.meta.url))),
        handler: "database.handler",
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        role,
        memorySize: 512,
        timeout: Duration.seconds(15),
        vpc,
        vpcSubnets: { subnetType: SubnetType.PRIVATE_ISOLATED },
        securityGroups: [securityGroup],
        environment: place(name),
        logGroup: new LogGroup(this, `${id}Logs`, { retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
      });
    this.production = create("Function", "anvil-database", "anvil");
    this.production.grantInvoke(caller);
    // The same for a copy of the data, where a change is tried. Only the rehearsal of the backend asks it.
    this.rehearsal = create("Rehearsal", "anvil-database-rehearsal", "rehearsal");
    this.rehearsal.grantInvoke(caller);
  }
}
