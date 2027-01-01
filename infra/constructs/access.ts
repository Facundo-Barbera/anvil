import { Duration, Stack } from "aws-cdk-lib";
import {
  ArnPrincipal,
  CompositePrincipal,
  OidcProviderNative,
  PolicyStatement,
  Role,
  ServicePrincipal,
  SessionTagsPrincipal,
  WebIdentityPrincipal,
} from "aws-cdk-lib/aws-iam";
import type { IBucket } from "aws-cdk-lib/aws-s3";
import type { CfnSecret } from "aws-cdk-lib/aws-secretsmanager";
import { Construct } from "constructs";
import { claudeAccountSecrets, passingFiles, personSecrets, projectSecrets, threadSessionTag } from "@anvil/protocol";

interface AccessProps {
  readonly vercelTeam: string;
  readonly vercelProject: string;
  readonly bucket: IBucket;
  readonly claudeToken: CfnSecret;
}

export class Access extends Construct {
  readonly appRole: Role;
  readonly machineRole: Role;
  readonly threadStorageRole: Role;
  readonly claudeTokenRole: Role;
  readonly secretsRole: Role;
  readonly releaseRole: Role;
  readonly ciRole: Role;
  readonly pullRequestRole: Role;

  constructor(scope: Construct, id: string, props: AccessProps) {
    super(scope, id);

    this.machineRole = this.createMachineRole();
    this.appRole = this.createAppRole(props);
    this.claudeTokenRole = this.createClaudeTokenRole(props.claudeToken);
    this.secretsRole = this.createSecretsRole();
    this.threadStorageRole = this.createThreadStorageRole(props.bucket);
    this.createBrowserCheckRole();
    this.releaseRole = this.createReleaseRole();
    this.ciRole = this.createWorkflowRole(
      "CiRole",
      "Anvil-github-ci",
      "CI of main: reads and writes the shared turbo cache",
      "ref:refs/heads/main",
    );
    this.pullRequestRole = this.createWorkflowRole(
      "PullRequestRole",
      "Anvil-github-pull-request",
      "CI of a pull request: only reads the shared turbo cache",
      "pull_request",
    );
  }

  // Without a subject it trusts what infra/bootstrap trusts: jobs of main in the production environment.
  createWorkflowRole(id: string, roleName: string, description: string, subject = "environment:production") {
    const issuer = "token.actions.githubusercontent.com";
    const { account } = Stack.of(this);
    return new Role(this, id, {
      roleName,
      description,
      maxSessionDuration: Duration.hours(1),
      assumedBy: new WebIdentityPrincipal(`arn:aws:iam::${account}:oidc-provider/${issuer}`, {
        StringEquals: {
          [`${issuer}:aud`]: "sts.amazonaws.com",
          [`${issuer}:sub`]: `repo:Facundo-Barbera@51800760/anvil@1516023187:${subject}`,
          ...(subject === "pull_request" ? {} : { [`${issuer}:ref`]: "refs/heads/main" }),
        },
      }),
    });
  }

  // It can only sign in as the e2e user.
  private createBrowserCheckRole() {
    const role = this.createWorkflowRole(
      "BrowserCheckRole",
      "Anvil-github-e2e",
      "The browser check of anvil workflows: reads the e2e token",
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["secretsmanager:GetSecretValue"], resources: [this.e2eToken()] }),
    );
  }

  // It can only sign in to the user pool of that check, which the stack grants, and as the test people.
  createSignInCheckRole() {
    const role = this.createWorkflowRole("SignInCheckRole", "Anvil-github-sign-in", "The workflow Sign-in: signs in to the user pool anvil-rehearsal");
    role.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["secretsmanager:DescribeSecret", "secretsmanager:GetSecretValue"], resources: [this.e2eToken()] }),
    );
    // It finds the pool by its name.
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["cognito-idp:ListUserPools"], resources: ["*"] }));
    return role;
  }

  // It can only call the publisher, which the stack grants, read its name from the outputs of the stack,
  // and read two quotas and the instances that use them.
  private createReleaseRole() {
    const role = this.createWorkflowRole(
      "ReleaseRole",
      "Anvil-github-release",
      "The Release workflow of anvil: asks the publisher to tag a release",
    );
    const stack = Stack.of(this);
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["cloudformation:DescribeStacks"],
        resources: [stack.formatArn({ service: "cloudformation", resource: "stack", resourceName: `${stack.stackName}/*` })],
      }),
    );
    // For scripts/quotas.sh, which only prints them.
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["servicequotas:GetServiceQuota"],
        resources: ["ec2/L-1216C47A", "ebs/L-7A658B76"].map((resource) =>
          stack.formatArn({ service: "servicequotas", resource }),
        ),
      }),
    );
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["ec2:DescribeInstances"], resources: ["*"] }));
    return role;
  }

  private e2eToken() {
    return Stack.of(this).formatArn({ service: "secretsmanager", resource: "secret:anvil/e2e-token*" });
  }

  private createMachineRole() {
    const role = new Role(this, "MachineRole", {
      description: "anvil machines: Session Manager and the shared turbo cache",
      assumedBy: new ServicePrincipal("ec2.amazonaws.com"),
    });
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: [
          "ssm:UpdateInstanceInformation",
          "ssmmessages:CreateControlChannel",
          "ssmmessages:CreateDataChannel",
          "ssmmessages:OpenControlChannel",
          "ssmmessages:OpenDataChannel",
        ],
        resources: ["*"],
      }),
    );
    return role;
  }

  private createAppRole({ vercelTeam, vercelProject, bucket, claudeToken }: AccessProps) {
    const issuer = `oidc.vercel.com/${vercelTeam}`;
    const provider = new OidcProviderNative(this, "Vercel", {
      url: `https://${issuer}`,
      clientIds: [`https://vercel.com/${vercelTeam}`],
    });
    const role = new Role(this, "AppRole", {
      description: "anvil on Vercel, production only, and its website and backend on AWS",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new CompositePrincipal(
        new WebIdentityPrincipal(provider.oidcProviderArn, {
          StringEquals: {
            [`${issuer}:aud`]: `https://vercel.com/${vercelTeam}`,
            [`${issuer}:sub`]: `owner:${vercelTeam}:project:${vercelProject}:environment:production`,
          },
        }),
        new ServicePrincipal("lambda.amazonaws.com"),
        new ServicePrincipal("ecs-tasks.amazonaws.com"),
      ),
    });
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: ["plans/*", "attachments/*", "environments/*"].map((files) => bucket.arnForObjects(files)),
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["s3:GetObject"], resources: [bucket.arnForObjects("artifacts/*")] }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload"],
        resources: [bucket.arnForObjects(`${passingFiles}*`)],
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["secretsmanager:DescribeSecret"],
        resources: [this.e2eToken()],
      }),
    );
    // It stores and removes the tokens of Claude accounts, and cannot read them.
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["secretsmanager:CreateSecret", "secretsmanager:PutSecretValue", "secretsmanager:DeleteSecret"],
        resources: [this.claudeAccountTokens()],
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["secretsmanager:PutSecretValue"], resources: [claudeToken.ref] }),
    );
    // It stores and removes the secrets of people, and cannot read them.
    role.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["ssm:PutParameter", "ssm:DeleteParameter"], resources: this.secretParameters() }),
    );
    return role;
  }

  // The secrets of every person and project.
  private secretParameters() {
    return [personSecrets("*"), projectSecrets("*", "*")].map((path) =>
      Stack.of(this).formatArn({ service: "ssm", resource: "parameter", resourceName: `${path.slice(1)}*` }),
    );
  }

  // anvil takes it for one turn with a policy that names only the paths of the person and the project of that turn.
  private createSecretsRole() {
    const role = new Role(this, "SecretsRole", {
      description: "Reads the secrets of one person and project, once per turn",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new ArnPrincipal(this.appRole.roleArn),
    });
    role.addToPrincipalPolicy(new PolicyStatement({ actions: ["ssm:GetParametersByPath"], resources: this.secretParameters() }));
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["kms:Decrypt"],
        resources: ["*"],
        conditions: { StringEquals: { "kms:ViaService": `ssm.${Stack.of(this).region}.amazonaws.com` } },
      }),
    );
    role.grantAssumeRole(this.appRole);
    return role;
  }

  private claudeAccountTokens() {
    return Stack.of(this).formatArn({ service: "secretsmanager", resource: `secret:${claudeAccountSecrets}*` });
  }

  // anvil takes it for one turn with a policy that names only the secret of the account of that turn.
  private createClaudeTokenRole(claudeToken: CfnSecret) {
    const role = new Role(this, "ClaudeTokenRole", {
      description: "Reads the token of one Claude account, once per turn",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new ArnPrincipal(this.appRole.roleArn),
    });
    role.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["secretsmanager:GetSecretValue"], resources: [claudeToken.ref, this.claudeAccountTokens()] }),
    );
    role.grantAssumeRole(this.appRole);
    return role;
  }

  private createThreadStorageRole(bucket: IBucket) {
    const ofThread = (prefix: string) => `${prefix}/\${aws:PrincipalTag/${threadSessionTag}}/*`;
    const role = new Role(this, "ThreadStorageRole", {
      description: "Files of one thread, selected by the thread_id session tag",
      maxSessionDuration: Duration.hours(1),
      assumedBy: new SessionTagsPrincipal(
        new ArnPrincipal(this.appRole.roleArn).withConditions({
          StringLike: { [`aws:RequestTag/${threadSessionTag}`]: "?*" },
        }),
      ),
    });
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload"],
        resources: [bucket.arnForObjects(ofThread("sessions"))],
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:PutObject", "s3:AbortMultipartUpload"],
        resources: [bucket.arnForObjects(ofThread("artifacts"))],
      }),
    );
    role.addToPrincipalPolicy(
      new PolicyStatement({
        actions: ["s3:ListBucket"],
        resources: [bucket.bucketArn],
        conditions: { StringLike: { "s3:prefix": ofThread("sessions") } },
      }),
    );
    this.appRole.addToPrincipalPolicy(
      new PolicyStatement({ actions: ["sts:AssumeRole", "sts:TagSession"], resources: [role.roleArn] }),
    );
    return role;
  }
}
