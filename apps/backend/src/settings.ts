import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { settingsPath, type ReleaseSettings } from "@anvil/protocol";
import { ORIGIN } from "@anvil/server/mcp/links";
import { connection } from "@anvil/server/router/server";
import { changeSettings, readSettings, takeSettings } from "@anvil/server/settings";
import { adminClient } from "@anvil/server/supabase/admin";
import { keepAlertedEndpoint } from "@anvil/server/webhooks/endpoints";
import { askRecovery } from "@anvil/server/webhooks/recovery";

// So that a new worker or a new key counts soon, also where the function goes on running.
const KEPT_MS = 60_000;
let takenAt = 0;

// The website has them, and stores them for the backend.
async function askWebsite() {
  const { Parameter } = await new SSMClient().send(new GetParameterCommand({ Name: process.env.TOKEN_PARAMETER, WithDecryption: true }));
  const response = await fetch(new URL(settingsPath, ORIGIN), {
    method: "POST",
    headers: { authorization: `Bearer ${Parameter?.Value ?? ""}` },
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`The website answered ${response.status} when it was asked for the settings`);
}

// What an earlier release stored can lack something that this one needs, and then the website is asked at once too.
const isComplete = async () => (await takeSettings()) && connection() !== null;

export async function settle() {
  if (Date.now() - takenAt < KEPT_MS) return;
  if (!(await isComplete())) {
    await askWebsite();
    if (!(await isComplete())) throw new Error("The website stored too few settings");
  }
  takenAt = Date.now();
}

// After a release, which also tells the database where to call. The website costs computing time, so it is only asked when a variable changed in Vercel since then.
export async function onRelease({ variables, worker }: ReleaseSettings) {
  if ((await readSettings())?.variables !== variables) await askWebsite();
  await changeSettings({ ...worker, variables });
  takenAt = 0;
  await settle();
  await keepAlertedEndpoint();
  // An incident that lost who looks for its end gets another one.
  await askRecovery();
  const url = new URL("/api/ring", process.env.ANVIL_AWS_BACKEND_URL);
  const { error } = await adminClient().rpc("set_waking", { p_url: url.href });
  if (error) throw new Error(`The database did not take the address of the backend: ${error.code}`);
}
