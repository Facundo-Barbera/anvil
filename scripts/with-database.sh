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
# The CLI starts the plugin that listens, which would go on without it.
close() {
  [ -n "$tunnel" ] || return 0
  pkill -P "$tunnel" || true
  kill "$tunnel" 2> /dev/null || true
  wait "$tunnel" 2> /dev/null || true
  tunnel=
}
finish() {
  close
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
export PGHOST=127.0.0.1 PGPORT PGDATABASE="$database" PGSSLMODE=require PGUSER PGPASSWORD
PGUSER="$(jq -r .username <<< "$secret")"
PGPASSWORD="$(jq -r .password <<< "$secret")"
log="$(mktemp)"
# A session can end before it listens, also because somebody else took the port. Then the next one has another port.
for _ in 1 2 3 4 5; do
  PGPORT=$((20000 + RANDOM % 20000))
  aws ssm start-session --target "ecs:${cluster}_${task##*/}_$runtime" --document-name AWS-StartPortForwardingSessionToRemoteHost \
    --parameters "$(jq -c --arg local "$PGPORT" '{host: [.host], portNumber: [.port | tostring], localPortNumber: [$local]}' <<< "$secret")" > "$log" 2>&1 &
  tunnel=$!
  for _ in $(seq 40); do
    ! grep -q "Waiting for connections" "$log" || break 2
    kill -0 "$tunnel" 2> /dev/null || break
    sleep 0.5
  done
  close
done
grep -q "Waiting for connections" "$log" || { cat "$log" >&2; exit 1; }
"$@"
