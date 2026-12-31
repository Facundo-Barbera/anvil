# AWS access for GitHub Actions

`anvil-github-oidc.yaml` lets the workflows deploy the `Anvil` stack without stored AWS keys. The owner runs it once, in CloudShell. It creates:

- GitHub's OIDC provider, unless the account already has one.
- The role `anvil-github-deploy`. It can `sts:AssumeRole` on four CDK bootstrap roles in `us-east-1` (deploy, file publishing, image publishing and lookup; image publishing is needed only because the GitHub Lambda is an ARM Docker image), and it can create and replace the secrets under `anvil/bots/`, which it cannot read.

GitHub can assume the role only from a job in the `production` environment of this repository, on `main`. The trust policy checks both. The environment's own branch rule must also allow only `main`; see [docs/deploy.md](../../docs/deploy.md).

The subject contains the numeric ids of the owner and the repository, because GitHub uses that format for repositories created after July 15, 2026. It also contains their names, so renaming either one means updating the template. This shows the current prefix:

```sh
gh api repos/Facundo-Barbera/anvil/actions/oidc/customization/sub --jq .sub_claim_prefix
```

## Steps

The account is already bootstrapped for CDK in `us-east-1` (version 32, qualifier `hnb659fds`). Do not bootstrap it again.

1. Sign in to account `800407728644`, choose the region `us-east-1`, and open CloudShell.
2. Choose Actions, Upload file, and upload `anvil-github-oidc.yaml`.
3. Look for an existing GitHub provider. No output means there is none:

   ```sh
   PROVIDER="$(aws iam list-open-id-connect-providers \
     --query "OpenIDConnectProviderList[?ends_with(Arn, 'oidc-provider/token.actions.githubusercontent.com')].Arn" \
     --output text)"
   echo "$PROVIDER"
   ```

   If there is one, this must list `sts.amazonaws.com`:

   ```sh
   aws iam get-open-id-connect-provider --open-id-connect-provider-arn "$PROVIDER" --query ClientIDList
   ```

4. Create the stack, in the same session:

   ```sh
   aws cloudformation deploy \
     --region us-east-1 \
     --stack-name anvil-github-oidc \
     --template-file anvil-github-oidc.yaml \
     --capabilities CAPABILITY_NAMED_IAM \
     --parameter-overrides "ExistingOidcProviderArn=$PROVIDER"
   ```

5. Read the role ARN, and store it as `AWS_DEPLOY_ROLE_ARN` in the GitHub environment:

   ```sh
   aws cloudformation describe-stacks \
     --region us-east-1 \
     --stack-name anvil-github-oidc \
     --query "Stacks[0].Outputs[?OutputKey=='DeployRoleArn'].OutputValue" \
     --output text
   ```

To apply a later change of the template, run steps 2 to 4 again.

Deleting the stack keeps the provider, because other roles may use it.

## What a deploy can do

The role itself can do little, but CloudFormation applies the stack with the CDK execution role, which has `AdministratorAccess`. **A release can therefore change anything in the account.** The protection is the `main` rule and who can write to the repository.

## Optional: limit the execution role

This is not needed for a release, and the policy below has not been tested. It replaces the permissions of the execution role for every CDK stack in this account and region, so check first that no other stack depends on them.

```sh
cat > anvil-cfn-exec.json <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["budgets:*", "ec2:*", "lambda:*", "logs:*", "scheduler:*", "secretsmanager:*"],
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": "iam:*",
      "Resource": [
        "arn:aws:iam::800407728644:role/Anvil-*",
        "arn:aws:iam::800407728644:instance-profile/Anvil-*",
        "arn:aws:iam::800407728644:oidc-provider/oidc.vercel.com/*"
      ]
    },
    { "Effect": "Allow", "Action": "s3:*", "Resource": "arn:aws:s3:::anvil-*" },
    { "Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::cdk-hnb659fds-assets-800407728644-us-east-1/*" },
    {
      "Effect": "Allow",
      "Action": ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer", "ecr:GetRepositoryPolicy", "ecr:SetRepositoryPolicy"],
      "Resource": "arn:aws:ecr:us-east-1:800407728644:repository/cdk-hnb659fds-container-assets-800407728644-us-east-1"
    },
    { "Effect": "Allow", "Action": "ssm:GetParameters", "Resource": "*" },
    { "Effect": "Allow", "Action": "ssm:*", "Resource": "arn:aws:ssm:us-east-1:800407728644:parameter/anvil/github-accounts" }
  ]
}
JSON
aws iam create-policy --policy-name anvil-cfn-exec --policy-document file://anvil-cfn-exec.json
npx cdk@2.1152.0 bootstrap aws://800407728644/us-east-1 \
  --cloudformation-execution-policies arn:aws:iam::800407728644:policy/anvil-cfn-exec
```

It narrows mistakes, but it is not a hard limit: the policy can still give any permission to a role named `Anvil-*`. `--trust` is not used because it accepts whole accounts, not roles, and this account already trusts itself.

If the bootstrap stack `CDKToolkit` is ever lost, the same `cdk bootstrap` command restores it. Without the last option it uses `AdministratorAccess` again.
