#!/bin/bash
# Makes the database $2 on RDS from the copy in the folder $1, next to RDS, and shows what it said.
set -euo pipefail
folder=$1 database=$2
aws s3 cp --only-show-errors infra/database/restore.sh "$folder.sh"
stack="$(aws cloudformation describe-stacks --stack-name Anvil --query 'Stacks[0].Outputs' --output json)"
output() { jq -r --arg key "$1" '.[] | select(.OutputKey == $key).OutputValue' <<< "$stack"; }
cluster="$(output DataCluster)"
task="$(aws ecs run-task --cluster "$cluster" --task-definition "$(output DataTask)" --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$(output MachinesSubnet)],securityGroups=[$(output DataTaskSecurityGroup)],assignPublicIp=ENABLED}" \
  --overrides "$(jq -nc --arg from "$folder" --arg database "$database" \
    '{containerOverrides: [{name: "tools", environment: [{name: "FROM", value: $from}, {name: "SCRIPT", value: ($from + ".sh")}, {name: "DATABASE", value: $database}]}]}')" \
  --query 'tasks[0].taskArn' --output text)"
aws ecs wait tasks-stopped --cluster "$cluster" --tasks "$task"
aws logs get-log-events --log-group-name "$(output DataLogs)" --log-stream-name "tools/tools/${task##*/}" --start-from-head --query 'events[].message' --output json | jq -r '.[]'
[ "$(aws ecs describe-tasks --cluster "$cluster" --tasks "$task" --query 'tasks[0].containers[0].exitCode' --output text)" = 0 ]
