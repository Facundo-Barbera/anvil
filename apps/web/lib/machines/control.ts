import "server-only";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import type { Boot, MachinesReply, MachinesRequest, RunsOn } from "@anvil/protocol";
import type { AwsAccess } from "@/lib/router/aws";
import { adminClient } from "@/lib/supabase/admin";

const ALIVE_WITHIN = 60_000;

export class MachineRefused extends Error {}

export function machinesControl(access: AwsAccess, functionName: string) {
  const lambda = new LambdaClient(access);

  async function ask(request: MachinesRequest) {
    const { FunctionError, Payload } = await lambda.send(
      new InvokeCommand({ FunctionName: functionName, Payload: JSON.stringify(request) }),
    );
    if (FunctionError || !Payload) throw new MachineRefused("The machines function did not answer");
    const reply = JSON.parse(Payload.transformToString()) as MachinesReply;
    if (!reply.ok) throw new MachineRefused(reply.message);

    if (reply.machine) {
      const { error } = await adminClient().rpc("record_machines", {
        p_machines: [reply.machine],
        p_observed_at: reply.observedAt,
      });
      if (error) console.error("The machine was not recorded", error.code);
    }
    return reply.outcome;
  }

  async function isAlive(threadId: string) {
    const { data, error } = await adminClient()
      .from("machines")
      .select("id")
      .eq("thread_id", threadId)
      .in("state", ["starting", "running"])
      .gt("seen_at", new Date(Date.now() - ALIVE_WITHIN).toISOString())
      .limit(1);
    if (error) throw new Error(`Loading the machine failed: ${error.code}`);
    return data.length > 0;
  }

  return {
    async start(threadId: string, runsOn: RunsOn, boot: Boot) {
      return ask({ action: "start", threadId, runsOn, alive: await isAlive(threadId), boot });
    },
    stop: (threadId: string) => ask({ action: "stop", threadId }),
  };
}

export type MachinesControl = ReturnType<typeof machinesControl>;
