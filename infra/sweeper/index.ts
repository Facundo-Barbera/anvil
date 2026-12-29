import {
  EC2Client,
  paginateDescribeInstances,
  StopInstancesCommand,
  TerminateInstancesCommand,
  type Instance,
} from "@aws-sdk/client-ec2";
import { GetParameterCommand, ParameterNotFound, SSMClient } from "@aws-sdk/client-ssm";
import { machineTags, type SweeperTick, type SweptMachine } from "../contracts/pr8";
import { decide } from "./policy";

const ec2 = new EC2Client();
const ssm = new SSMClient();

function environment(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function managedInstances() {
  const instances: Instance[] = [];
  const pages = paginateDescribeInstances(
    { client: ec2 },
    {
      Filters: [
        { Name: `tag:${machineTags.managed}`, Values: ["true"] },
        { Name: "instance-state-name", Values: ["running", "stopped"] },
      ],
    },
  );
  for await (const page of pages) {
    instances.push(...(page.Reservations ?? []).flatMap((reservation) => reservation.Instances ?? []));
  }
  return instances;
}

async function sweep(instance: Instance, now: number, errors: string[]): Promise<SweptMachine> {
  const instanceId = instance.InstanceId!;
  const tags = Object.fromEntries((instance.Tags ?? []).map(({ Key, Value }) => [Key, Value]));
  const { action, reason } = decide(
    { running: instance.State?.Name === "running", startedAt: instance.LaunchTime!.getTime(), tags },
    now,
  );
  let succeeded = true;
  try {
    if (action === "stop") await ec2.send(new StopInstancesCommand({ InstanceIds: [instanceId] }));
    if (action === "terminate") await ec2.send(new TerminateInstancesCommand({ InstanceIds: [instanceId] }));
  } catch (error) {
    succeeded = false;
    errors.push(`${action} ${instanceId}: ${error instanceof Error ? error.name : "unknown"}`);
  }
  return { instance_id: instanceId, thread_id: tags[machineTags.thread] ?? null, action, reason, succeeded };
}

async function readToken() {
  try {
    const { Parameter } = await ssm.send(
      new GetParameterCommand({ Name: environment("TOKEN_PARAMETER"), WithDecryption: true }),
    );
    return Parameter?.Value ?? null;
  } catch (error) {
    if (error instanceof ParameterNotFound) return null;
    throw error;
  }
}

async function sendTick(tick: SweeperTick) {
  const token = await readToken();
  if (!token) {
    console.log(JSON.stringify({ tick: "skipped", reason: "no token stored" }));
    return;
  }
  const response = await fetch(environment("TICK_URL"), {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(tick),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
}

export async function handler() {
  const now = Date.now();
  const errors: string[] = [];
  const instances = await managedInstances();
  const machines = await Promise.all(instances.map((instance) => sweep(instance, now, errors)));
  console.log(JSON.stringify({ machines }));

  try {
    await sendTick({ occurred_at: new Date(now).toISOString(), machines });
  } catch (error) {
    errors.push(`tick: ${error instanceof Error ? error.message : "unknown"}`);
  }
  if (errors.length) throw new Error(errors.join("; "));
}
