import "server-only";
import { call, row, rows } from "./database/client";
import { sql } from "./database/sql";
import { personSecrets, projectSecrets, shortestHidden } from "@anvil/protocol";
import { refusalOf } from "./passing";
import { connection } from "./router/server";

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
  const found = await row<Place>("Loading the secret", sql`select name, project_id from secrets where id = ${id} and owner_id = ${ownerId}`);
  if (!found) throw new SecretError(GONE);
  return found;
}

export const listSecrets = (ownerId: string) =>
  rows<Secret>("Loading the secrets", sql`
    select s.id, s.name, s.project_id, s.too_short, s.updated_at,
      case when p.id is not null then json_build_object('name', p.name) end as project
    from secrets s left join projects p on p.id = s.project_id
    where s.owner_id = ${ownerId} order by s.name`);

export const missingSecrets = (ownerId: string) => call<MissingSecret[]>("missing_secrets", { p_owner: ownerId }, "Loading the missing secrets");

export async function addSecret(ownerId: string, place: Place, text: string) {
  const { name, project_id } = place;
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) throw new SecretError("A name has only letters, digits and _, and does not start with a digit.");
  if (BREAKS.test(name)) throw new SecretError(`${name} would break the machine, so it cannot be a secret.`);
  const { value, too_short } = readValue(text);
  if (project_id !== null) {
    const project = await row("Loading the project", sql`select id from projects where id = ${project_id} and owner_id = ${ownerId}`);
    if (!project) throw new SecretError("There is no such project.");
  }
  // The row first, so that nobody writes over a value that is there, and none is in AWS that the page does not show.
  const added = await row<{ id: string }>("Adding the secret", sql`
    insert into secrets (owner_id, project_id, name, too_short) values (${ownerId}, ${project_id}, ${name}, ${too_short}) returning id`).catch((error) => {
    if (refusalOf(error).code === "23505") throw new SecretError(`${name} is already stored there. Replace it instead.`);
    throw error;
  });
  try {
    await store().put(parameterOf(ownerId, place), value);
  } catch (failure) {
    await rows("Taking the secret back", sql`delete from secrets where id = ${added!.id}`);
    throw failure;
  }
}

export async function replaceSecret(ownerId: string, id: string, text: string) {
  const { value, too_short } = readValue(text);
  await store().put(parameterOf(ownerId, await secretOf(ownerId, id)), value);
  await rows("Recording the secret", sql`update secrets set too_short = ${too_short}, updated_at = now() where id = ${id} and owner_id = ${ownerId}`);
}

// The value goes first, so that a try that broke can be repeated.
export async function removeSecret(ownerId: string, id: string) {
  await store().remove(parameterOf(ownerId, await secretOf(ownerId, id)));
  await rows("Removing the secret", sql`delete from secrets where id = ${id} and owner_id = ${ownerId}`);
}

// Where the secrets of a turn are, the ones that win last. Empty when nothing is stored for it.
export async function secretPaths(ownerId: string, projectId: string | null) {
  const stored = await listSecrets(ownerId);
  return [
    ...(stored.some(({ project_id }) => project_id === null) ? [personSecrets(ownerId)] : []),
    ...(projectId !== null && stored.some(({ project_id }) => project_id === projectId) ? [projectSecrets(ownerId, projectId)] : []),
  ];
}
