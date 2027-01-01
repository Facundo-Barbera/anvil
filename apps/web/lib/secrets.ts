import "server-only";
import { personSecrets, projectSecrets, shortestHidden } from "@anvil/protocol";
import { databaseError } from "@/lib/passing";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";

// Null is every project of the person.
type Place = { name: string; project_id: string | null };

export type Secret = Place & { id: string; too_short: boolean; updated_at: string; project: { name: string } | null };

export type MissingSecret = { project_id: string; project: string; name: string };

export class SecretError extends Error {}

const LONGEST = 8 * 1024;
const GONE = "There is no such secret.";

// Without the first group the machine does not work, and Bash refuses to set the second.
const BREAKS = /^(PATH|HOME|BASH_ENV|LD_.*|UID|EUID|PPID|BASHOPTS|SHELLOPTS)$/;

function store() {
  const found = connection()?.secrets;
  if (!found) throw new SecretError("AWS is not connected yet, so anvil cannot store a secret.");
  return found;
}

const parameterOf = (ownerId: string, { name, project_id }: Place) =>
  `${project_id === null ? personSecrets(ownerId) : projectSecrets(ownerId, project_id)}${name}`;

function readValue(text: string) {
  // A form sends every line break as two characters.
  const value = text.replaceAll("\r\n", "\n").trim();
  if (!value) throw new SecretError("Write the value.");
  if (Buffer.byteLength(value) > LONGEST) throw new SecretError("A value has at most 8 KB.");
  return { value, too_short: value.length < shortestHidden };
}

async function secretOf(ownerId: string, id: string) {
  const { data, error } = await adminClient().from("secrets").select("name, project_id").eq("id", id).eq("owner_id", ownerId).maybeSingle<Place>();
  if (error) throw new Error(`Loading the secret failed: ${error.code}`);
  if (!data) throw new SecretError(GONE);
  return data;
}

export async function listSecrets(ownerId: string): Promise<Secret[]> {
  const { data, error } = await adminClient()
    .from("secrets")
    .select("id, name, project_id, too_short, updated_at, project:projects(name)")
    .eq("owner_id", ownerId)
    .order("name")
    .returns<Secret[]>();
  if (error) throw databaseError("Loading the secrets", error);
  return data;
}

export async function missingSecrets(ownerId: string): Promise<MissingSecret[]> {
  const { data, error } = await adminClient().rpc("missing_secrets", { p_owner: ownerId }, { get: true });
  if (error) throw new Error(`Loading the missing secrets failed: ${error.code}`);
  return data;
}

export async function addSecret(ownerId: string, place: Place, text: string) {
  const { name, project_id } = place;
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) throw new SecretError("A name has only letters, digits and _, and does not start with a digit.");
  if (BREAKS.test(name)) throw new SecretError(`${name} would break the machine, so it cannot be a secret.`);
  const { value, too_short } = readValue(text);
  const admin = adminClient();
  if (project_id !== null) {
    const { data, error } = await admin.from("projects").select("id").eq("id", project_id).eq("owner_id", ownerId).maybeSingle();
    if (error) throw new Error(`Loading the project failed: ${error.code}`);
    if (!data) throw new SecretError("There is no such project.");
  }
  // The row first, so that nobody writes over a value that is there, and none is in AWS that the page does not show.
  const { data, error } = await admin.from("secrets").insert({ owner_id: ownerId, project_id, name, too_short }).select("id").single<{ id: string }>();
  if (error?.code === "23505") throw new SecretError(`${name} is already stored there. Replace it instead.`);
  if (error) throw new Error(`Adding the secret failed: ${error.code}`);
  try {
    await store().put(parameterOf(ownerId, place), value);
  } catch (failure) {
    await admin.from("secrets").delete().eq("id", data.id);
    throw failure;
  }
}

export async function replaceSecret(ownerId: string, id: string, text: string) {
  const { value, too_short } = readValue(text);
  await store().put(parameterOf(ownerId, await secretOf(ownerId, id)), value);
  const { error } = await adminClient().from("secrets").update({ too_short, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(`Recording the secret failed: ${error.code}`);
}

// The value goes first, so that a try that broke can be repeated.
export async function removeSecret(ownerId: string, id: string) {
  await store().remove(parameterOf(ownerId, await secretOf(ownerId, id)));
  const { error } = await adminClient().from("secrets").delete().eq("id", id);
  if (error) throw new Error(`Removing the secret failed: ${error.code}`);
}

// Where the secrets of a turn are, the ones that win last. Empty when nothing is stored for it.
export async function secretPaths(ownerId: string, projectId: string | null) {
  const stored = await listSecrets(ownerId);
  return [
    ...(stored.some(({ project_id }) => project_id === null) ? [personSecrets(ownerId)] : []),
    ...(projectId !== null && stored.some(({ project_id }) => project_id === projectId) ? [projectSecrets(ownerId, projectId)] : []),
  ];
}
