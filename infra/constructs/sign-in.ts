import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Duration, RemovalPolicy, Stack } from "aws-cdk-lib";
import {
  AccountRecovery,
  ClientAttributes,
  FeaturePlan,
  Mfa,
  PasskeyUserVerification,
  StringAttribute,
  UserPool,
  UserPoolOperation,
} from "aws-cdk-lib/aws-cognito";
import { PolicyStatement, type IGrantable } from "aws-cdk-lib/aws-iam";
import { Key } from "aws-cdk-lib/aws-kms";
import { Architecture, Code, Function as Lambda, Runtime } from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";
import { passkeyAttribute, type SignInMethod } from "@anvil/protocol";

const CODE_LASTS = Duration.minutes(10);
const logs = { retention: RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY };

interface SignInProps {
  readonly name: string;
  // Where passkeys work. Another one would make all of them useless.
  readonly domain: string;
  // Who signs people in: the website, or the check of the sign-in.
  readonly caller: IGrantable;
  // Codes go to parameters under this name and not to people, so that a check can read them.
  readonly codes?: string;
}

// Who can sign in to anvil, by a passkey or a code from an email. The name of a user is the id that the database knows.
export class SignIn extends Construct {
  readonly pool: UserPool;

  constructor(scope: Construct, id: string, { name, domain, caller, codes }: SignInProps) {
    super(scope, id);

    const key = codes && new Key(this, "CodeKey", { description: `The codes of the user pool ${name}`, removalPolicy: RemovalPolicy.DESTROY });
    this.pool = new UserPool(this, "Pool", {
      userPoolName: name,
      featurePlan: FeaturePlan.ESSENTIALS,
      selfSignUpEnabled: false,
      signInAliases: { username: true, email: true },
      signInCaseSensitive: false,
      autoVerify: { email: true },
      // Everybody has one. If it were required, every client would have to let people change theirs.
      standardAttributes: { email: { required: false, mutable: true } },
      customAttributes: { [passkeyAttribute]: new StringAttribute({ mutable: true, maxLen: 3 }) },
      // Cognito demands password here. Nobody has one, and no client takes one.
      signInPolicy: { allowedFirstAuthFactors: { password: true, emailOtp: true, passkey: true } },
      passkeyRelyingPartyId: domain,
      passkeyUserVerification: PasskeyUserVerification.REQUIRED,
      passwordPolicy: { minLength: 32 },
      mfa: Mfa.OFF,
      ...(key ? { customSenderKmsKey: key } : {}),
      accountRecovery: AccountRecovery.NONE,
      deletionProtection: !codes,
      removalPolicy: codes ? RemovalPolicy.DESTROY : RemovalPolicy.RETAIN,
    });
    // Cognito has a setting for this text, which it only takes together with a second factor.
    const email = { emailSubject: "Your anvil code", emailMessage: readFileSync(new URL("../sign-in/code.html", import.meta.url), "utf8") };
    this.pool.addTrigger(
      UserPoolOperation.CUSTOM_MESSAGE,
      this.addAnswer("Message", "Writes the email with the code to sign in to anvil", email),
    );

    // The client for this has a secret, and only the website and its check can read it.
    this.pool.addTrigger(
      UserPoolOperation.DEFINE_AUTH_CHALLENGE,
      this.addAnswer("Trust", "Lets the server of anvil start a session for who it already knows", { issueTokens: true, failAuthentication: false }),
    );
    if (codes && key) this.keepCodes(key, codes, caller);

    this.addClient("code", Duration.hours(1));
    this.addClient("passkey", Duration.days(7));
    this.addClient("server", Duration.days(7));

    caller.grantPrincipal.addToPrincipalPolicy(
      new PolicyStatement({
        actions: [
          "cognito-idp:AdminCreateUser",
          "cognito-idp:AdminGetUser",
          "cognito-idp:AdminInitiateAuth",
          "cognito-idp:AdminUpdateUserAttributes",
          "cognito-idp:DescribeUserPoolClient",
          "cognito-idp:ListUserPoolClients",
        ],
        resources: [this.pool.userPoolArn],
      }),
    );
  }

  // A function that always gives Cognito the same answer.
  private addAnswer(id: string, description: string, answer: Record<string, unknown>) {
    return new Lambda(this, id, {
      description,
      code: Code.fromInline(`exports.handler = async (event) => ({ ...event, response: { ...event.response, ...${JSON.stringify(answer)} } });`),
      handler: "index.handler",
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      logGroup: new LogGroup(this, `${id}Logs`, logs),
    });
  }

  private addClient(method: SignInMethod, lasts: Duration) {
    this.pool.addClient(method, {
      userPoolClientName: method,
      generateSecret: true,
      authFlows: method === "server" ? { custom: true } : { user: true },
      disableOAuth: true,
      preventUserExistenceErrors: true,
      authSessionValidity: CODE_LASTS,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: lasts,
      // A person changes nothing here by themselves.
      writeAttributes: new ClientAttributes().withStandardAttributes({ locale: true }),
    });
  }

  private keepCodes(key: Key, codes: string, caller: IGrantable) {
    const keeper = new NodejsFunction(this, "Codes", {
      description: "Keeps the codes of a sign-in for the check of it, in place of an email",
      entry: fileURLToPath(new URL("../sign-in/codes.ts", import.meta.url)),
      depsLockFilePath: fileURLToPath(new URL("../../package-lock.json", import.meta.url)),
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(5),
      bundling: { format: OutputFormat.CJS, minify: true },
      environment: { KEY_ARN: key.keyArn, CODES: codes },
      logGroup: new LogGroup(this, "CodesLogs", logs),
    });
    key.grantDecrypt(keeper);
    this.pool.addTrigger(UserPoolOperation.CUSTOM_EMAIL_SENDER, keeper);
    const resources = [Stack.of(this).formatArn({ service: "ssm", resource: "parameter", resourceName: `${codes.slice(1)}/*` })];
    keeper.addToRolePolicy(new PolicyStatement({ actions: ["ssm:PutParameter"], resources }));
    caller.grantPrincipal.addToPrincipalPolicy(new PolicyStatement({ actions: ["ssm:GetParameter", "ssm:DeleteParameter"], resources }));
    // The check makes its people and takes them away again.
    caller.grantPrincipal.addToPrincipalPolicy(new PolicyStatement({ actions: ["cognito-idp:AdminDeleteUser"], resources: [this.pool.userPoolArn] }));
  }
}
