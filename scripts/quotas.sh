#!/bin/bash
set -uo pipefail

# Prints the quotas of the AWS account that machines use. Only information: nothing reads it, and it limits
# nothing. Needs the role Anvil-github-release.
quota() {
  aws service-quotas get-service-quota --service-code "$1" --quota-code "$2" \
    --query 'Quota.[Value, Unit]' --output json | jq -er '"\(.[0]) \(.[1] // "" | if . == "None" then "" else . end)" | rtrimstr(" ")' ||
    echo "not readable"
}

# Only running instances count, and spot ones have a quota of their own.
used() {
  aws ec2 describe-instances --filters Name=instance-state-name,Values=running --output json | jq -er '
    [.Reservations[].Instances[]
      | select(.InstanceLifecycle == null and (.InstanceType | test("^(a|c|d|h|i|im|is|m|r|t|z)[0-9]")))
      | .CpuOptions.CoreCount * .CpuOptions.ThreadsPerCore] | "\(add // 0) in use by \(length) running instances"' ||
    echo "use not readable"
}

message="AWS quotas in us-east-1: On-Demand Standard vCPUs (L-1216C47A) $(quota ec2 L-1216C47A), $(used). gp3 storage (L-7A658B76) $(quota ebs L-7A658B76)."
echo "::notice title=AWS quotas::$message"
echo "$message" >> "$GITHUB_STEP_SUMMARY"
