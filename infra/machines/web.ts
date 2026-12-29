import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import type { Tick } from "@anvil/protocol";

const ssm = new SSMClient();

export async function readToken() {
  const { Parameter } = await ssm.send(
    new GetParameterCommand({ Name: process.env.TOKEN_PARAMETER, WithDecryption: true }),
  );
  if (!Parameter?.Value) throw new Error("The cleanup token is empty");
  return Parameter.Value;
}

export async function tellWeb(tick: Tick): Promise<unknown> {
  const token = await readToken();
  const response = await fetch(process.env.TICK_URL!, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(tick),
    redirect: "error",
    signal: AbortSignal.timeout(55_000),
  });
  if (!response.ok) throw new Error(`anvil answered ${response.status} to the ${tick.kind}`);
  return response.json();
}
