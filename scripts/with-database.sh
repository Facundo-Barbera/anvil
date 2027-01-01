#!/bin/bash
# Runs a command with the database of RDS at hand, such as: bash scripts/with-database.sh rehearsal psql
# The first word is the name of the database, and the rest is the command, which gets the PG* variables. RDS has no public
# address, so this starts a small task next to it and goes through it with Session Manager. Both end with the command. It
# needs the AWS CLI with its session-manager-plugin.
set -euo pipefail
export AWS_REGION="${AWS_REGION:-us-east-1}"
database=$1
shift
stack="$(aws cloudformation describe-stacks --stack-name Anvil --query 'Stacks[0].Outputs' --output json)"
output() { jq -r --arg key "$1" '.[] | select(.OutputKey == $key).OutputValue' <<< "$stack"; }
cluster="$(output DataCluster)"
task="$(aws ecs run-task --cluster "$cluster" --task-definition "$(output DataTask)" --launch-type FARGATE --enable-execute-command \
  --network-configuration "awsvpcConfiguration={subnets=[$(output MachinesSubnet)],securityGroups=[$(output DataTaskSecurityGroup)],assignPublicIp=ENABLED}" \
  --query 'tasks[0].taskArn' --output text)"
tunnel=
finish() {
  [ -z "$tunnel" ] || kill "$tunnel" 2> /dev/null || true
  aws ecs stop-task --cluster "$cluster" --task "$task" > /dev/null
}
trap finish EXIT

for _ in $(seq 60); do
  read -r agent runtime <<< "$(aws ecs describe-tasks --cluster "$cluster" --tasks "$task" \
    --query 'tasks[0].containers[0].[managedAgents[0].lastStatus, runtimeId]' --output text)"
  [ "$agent" != RUNNING ] || break
  sleep 2
done
[ "$agent" = RUNNING ] || { echo "The task next to the database did not start" >&2; exit 1; }

secret="$(aws secretsmanager get-secret-value --secret-id anvil/database/postgres --query SecretString --output text)"
export PGHOST=127.0.0.1 PGPORT="${PGPORT:-15432}" PGDATABASE="$database" PGSSLMODE=require PGUSER PGPASSWORD
PGUSER="$(jq -r .username <<< "$secret")"
PGPASSWORD="$(jq -r .password <<< "$secret")"
log="$(mktemp)"
aws ssm start-session --target "ecs:${cluster}_${task##*/}_$runtime" --document-name AWS-StartPortForwardingSessionToRemoteHost \
  --parameters "$(jq -c --arg local "$PGPORT" '{host: [.host], portNumber: [.port | tostring], localPortNumber: [$local]}' <<< "$secret")" > "$log" 2>&1 &
tunnel=$!
for _ in $(seq 60); do
  ! grep -q "Waiting for connections" "$log" || break
  kill -0 "$tunnel" 2> /dev/null || break
  sleep 0.5
done
grep -q "Waiting for connections" "$log" || { cat "$log" >&2; exit 1; }
"$@"
