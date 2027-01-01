import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { askDatabase, backendName, flowsName, type BackendRequest, type Direct, type FlowsRequest, type Tick, type Watched } from "@anvil/protocol";

const lambda = new LambdaClient();

const call = (FunctionName: string, request: BackendRequest | FlowsRequest, InvocationType: "Event" | "RequestResponse") =>
  lambda.send(new InvokeCommand({ FunctionName, InvocationType, Payload: JSON.stringify(request) }), {
    abortSignal: AbortSignal.timeout(55_000),
  });

// AWS takes away an instance that nobody called for some minutes, and the next caller waits a second for another one.
export const keepWarm = () => call(backendName, { warm: true }, "Event");

export async function tellBackend(tick: Tick): Promise<unknown> {
  const { FunctionError, Payload } = await call(flowsName, { tick }, "RequestResponse");
  const reply = Payload?.transformToString();
  if (FunctionError || !reply) throw new Error(`anvil did not take the ${tick.kind}: ${FunctionError ?? "no answer"}`);
  return JSON.parse(reply);
}

// The flows go on, the threads that wait get a machine, and the webhooks that are due go out. Nobody waits for it.
export const wakeFlows = () => call(flowsName, { wake: { kind: "recipes" } }, "Event");

type Review = Extract<Tick, { kind: "review" }>;

// The same question to the database, without the backend. Null when it has no good answer.
export async function askWatch({ key, ...database }: Direct, { machines, ended, observed_at }: Review) {
  try {
    const args = { p_key: key, p_machines: machines, p_observed_at: observed_at, p_ended: ended };
    const response = await askDatabase(database, "watch_machines", args, 20_000);
    if (response.ok) return (await response.json()) as Watched | null;
    console.error(`The database answered ${response.status} to the review`);
  } catch (error) {
    console.error(`The database did not answer the review: ${error instanceof Error ? error.message : "unknown"}`);
  }
  return null;
}
