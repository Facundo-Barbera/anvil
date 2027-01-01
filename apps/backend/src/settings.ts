import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { settingsPath, type ReleaseSettings } from "@anvil/protocol";
import { ORIGIN } from "@anvil/server/mcp/links";
import { connection } from "@anvil/server/router/server";
import { changeSettings, readSettings, takeSettings } from "@anvil/server/settings";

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
  if (Date.now() - takenAt >= KEPT_MS) await takeThem();
}

// Also before they are old, so that whoever comes in the next minute does not wait for them.
export async function takeThem() {
  if (!(await isComplete())) {
    await askWebsite();
    if (!(await isComplete())) throw new Error("The website stored too few settings");
  }
  takenAt = Date.now();
}

// After a release. The website costs computing time, so it is only asked when a variable changed in Vercel since then.
export async function onRelease({ variables, worker }: ReleaseSettings) {
  if ((await readSettings())?.variables !== variables) await askWebsite();
  await changeSettings({ ...worker, variables });
  await takeThem();
}
