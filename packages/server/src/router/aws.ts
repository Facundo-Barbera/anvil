import type { Credentials } from "@aws-sdk/client-sts";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";
import { claudeAccountSecrets, openCodeAccountSecrets, threadSessionTag, type AccountGrant, type Agent, type StorageReply, type TurnGrant } from "@anvil/protocol";
import { once } from "../once";

const SHORTEST_SESSION = 900;
const CHAINED_SESSION = 3600;

export type AwsAccess = { region: string; credentials: ReturnType<typeof awsCredentialsProvider> };

const REGION = "us-east-1";

// What AWS gives the backend, which already runs with the role that the website takes.
async function ownCredentials() {
  const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN: sessionToken } = process.env;
  if (!accessKeyId || !secretAccessKey) throw new Error("There is no access to AWS");
  return { accessKeyId, secretAccessKey, sessionToken };
}

let access: AwsAccess | undefined;
export function awsAccess() {
  const roleArn = process.env.ANVIL_AWS_APP_ROLE_ARN?.trim();
  return (access ??= { region: REGION, credentials: roleArn ? awsCredentialsProvider({ roleArn, clientConfig: { region: REGION } }) : ownCredentials });
}

const tokenService = (access: AwsAccess) =>
  once(async () => {
    const { AssumeRoleCommand, STSClient } = await import("@aws-sdk/client-sts");
    return { AssumeRoleCommand, sts: new STSClient(access) };
  });

// Calls one function of AWS.
export function invoker(access: AwsAccess, name: string) {
  const functions = once(async () => {
    const { InvokeCommand, LambdaClient } = await import("@aws-sdk/client-lambda");
    return { InvokeCommand, lambda: new LambdaClient(access) };
  });
  return {
    // Null when it did not answer.
    async ask(request: unknown): Promise<unknown> {
      const { InvokeCommand, lambda } = await functions();
      const { FunctionError, Payload } = await lambda.send(new InvokeCommand({ FunctionName: name, Payload: JSON.stringify(request) }));
      return FunctionError || !Payload ? null : JSON.parse(Payload.transformToString());
    },
    // Without waiting for what it does.
    async send(request: unknown) {
      const { InvokeCommand, lambda } = await functions();
      await lambda.send(new InvokeCommand({ FunctionName: name, InvocationType: "Event", Payload: JSON.stringify(request) }));
    },
  };
}

const sessionName = (threadId: string) => `thread-${threadId.replace(/[^\w=,.@-]/g, "-")}`.slice(0, 64);

function issued(credentials: Credentials | undefined) {
  if (!credentials?.AccessKeyId || !credentials.SecretAccessKey || !credentials.SessionToken) {
    throw new Error("STS returned no credentials");
  }
  return {
    accessKeyId: credentials.AccessKeyId,
    secretAccessKey: credentials.SecretAccessKey,
    sessionToken: credentials.SessionToken,
  };
}

// Credentials for one turn that can do nothing but this.
async function sessionFor(tokens: ReturnType<typeof tokenService>, threadId: string, roleArn: string, statements: object[]) {
  const { AssumeRoleCommand, sts } = await tokens();
  const { Credentials } = await sts.send(
    new AssumeRoleCommand({
      RoleArn: roleArn,
      RoleSessionName: sessionName(threadId),
      DurationSeconds: SHORTEST_SESSION,
      Policy: JSON.stringify({ Version: "2012-10-17", Statement: statements }),
    }),
  );
  return issued(Credentials);
}

export function accountSecretAccess(
  access: AwsAccess,
  { roleArn, secretArn: defaultArn }: { roleArn: string; secretArn: string },
) {
  const tokens = tokenService(access);

  return {
    // The access to the token or the key of one account, and to no other. Without a secret of its own it is the default one of Claude.
    async grant(threadId: string, ownArn: string | null): Promise<AccountGrant> {
      const secretArn = ownArn ?? defaultArn;
      const credentials = await sessionFor(tokens, threadId, roleArn, [
        { Effect: "Allow", Action: "secretsmanager:GetSecretValue", Resource: secretArn },
      ]);
      return { secretId: secretArn, region: access.region, credentials };
    },
  };
}

// The access to the secrets under these paths of Parameter Store, and to no others.
export function turnSecretAccess(access: AwsAccess, roleArn: string) {
  const tokens = tokenService(access);
  return async (threadId: string, paths: string[]): Promise<TurnGrant["secrets"]> => {
    if (!paths.length) return null;
    const credentials = await sessionFor(tokens, threadId, roleArn, [
      { Effect: "Allow", Action: "ssm:GetParametersByPath", Resource: paths.map((path) => `arn:aws:ssm:${access.region}:*:parameter${path}*`) },
      {
        Effect: "Allow",
        Action: "kms:Decrypt",
        Resource: "*",
        Condition: { StringEquals: { "kms:ViaService": `ssm.${access.region}.amazonaws.com` } },
      },
    ]);
    return { paths, region: access.region, credentials };
  };
}

export type TurnSecretAccess = ReturnType<typeof turnSecretAccess>;

// Stores and removes the secrets of people. Nothing here can read one.
export function secretStore(access: AwsAccess) {
  const parameters = once(async () => {
    const { SSMClient, ...commands } = await import("@aws-sdk/client-ssm");
    return { ...commands, client: new SSMClient(access) };
  });

  return {
    async put(name: string, value: string) {
      const { client, PutParameterCommand } = await parameters();
      // AWS charges only for a value over 4 KB, and picks that type by itself.
      await client.send(new PutParameterCommand({ Name: name, Value: value, Type: "SecureString", Tier: "Intelligent-Tiering", Overwrite: true }));
    },
    // One that is already gone is no error.
    async remove(name: string) {
      const { client, DeleteParameterCommand, ParameterNotFound } = await parameters();
      try {
        await client.send(new DeleteParameterCommand({ Name: name }));
      } catch (error) {
        if (!(error instanceof ParameterNotFound)) throw error;
      }
    },
  };
}

const secretsOf: Record<Agent, string> = { claude: claudeAccountSecrets, opencode: openCodeAccountSecrets };

// Stores and removes the tokens and keys of the accounts. Nothing here can read one.
export function accountSecretStore(access: AwsAccess, defaultArn: string) {
  const secrets = once(async () => {
    const { SecretsManagerClient, ...commands } = await import("@aws-sdk/client-secrets-manager");
    return { ...commands, client: new SecretsManagerClient(access) };
  });

  return {
    async create(agent: Agent, accountId: string, token: string) {
      const { client, CreateSecretCommand } = await secrets();
      const { ARN } = await client.send(new CreateSecretCommand({ Name: `${secretsOf[agent]}${accountId}`, SecretString: token }));
      if (!ARN) throw new Error("The secret has no ARN");
      return ARN;
    },
    async replace(ownArn: string | null, token: string) {
      const { client, PutSecretValueCommand } = await secrets();
      await client.send(new PutSecretValueCommand({ SecretId: ownArn ?? defaultArn, SecretString: token }));
    },
    // One that is already gone is no error.
    async remove(arn: string) {
      const { client, DeleteSecretCommand } = await secrets();
      await client.send(new DeleteSecretCommand({ SecretId: arn, ForceDeleteWithoutRecovery: true }));
    },
  };
}

// The hash is a tag of the secret, so the token never reaches anvil and deleting the secret ends the access.
export function e2eTokenHash(access: AwsAccess) {
  return async () => {
    const { DescribeSecretCommand, ResourceNotFoundException, SecretsManagerClient } = await import("@aws-sdk/client-secrets-manager");
    const secrets = new SecretsManagerClient(access);
    try {
      const { DeletedDate, Tags } = await secrets.send(new DescribeSecretCommand({ SecretId: "anvil/e2e-token" }));
      const hash = Tags?.find(({ Key }) => Key === "sha256")?.Value ?? "";
      return !DeletedDate && /^[0-9a-f]{64}$/.test(hash) ? hash : null;
    } catch (error) {
      if (error instanceof ResourceNotFoundException) return null;
      throw error;
    }
  };
}

export type AccountSecretAccess = ReturnType<typeof accountSecretAccess>;

export function threadStorageAccess(
  access: AwsAccess,
  { roleArn, bucket }: { roleArn: string; bucket: string },
) {
  const tokens = tokenService(access);

  return {
    bucket,
    region: access.region,
    async issue(threadId: string): Promise<StorageReply> {
      const { AssumeRoleCommand, sts } = await tokens();
      const { Credentials } = await sts.send(
        new AssumeRoleCommand({
          RoleArn: roleArn,
          RoleSessionName: sessionName(threadId),
          DurationSeconds: CHAINED_SESSION,
          Tags: [{ Key: threadSessionTag, Value: threadId }],
        }),
      );
      if (!Credentials?.Expiration) throw new Error("STS returned no expiration");
      return { ...issued(Credentials), expiration: Credentials.Expiration.toISOString() };
    },
  };
}

export type ThreadStorageAccess = ReturnType<typeof threadStorageAccess>;
