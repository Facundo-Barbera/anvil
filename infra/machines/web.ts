import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { askDatabase, type Direct, type Tick, type Watched } from "@anvil/protocol";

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

type Review = Extract<Tick, { kind: "review" }>;

// The same question to the database, which costs the website nothing. Null when it has no good answer.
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
