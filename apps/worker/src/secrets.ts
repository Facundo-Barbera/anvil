import { chmod, chown, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { GetParametersByPathCommand, SSMClient } from "@aws-sdk/client-ssm";
import type { TurnGrant } from "@anvil/protocol";
import type { AgentUser } from "./environment.js";

// In memory, so nothing of it stays when the machine goes off.
const DIRECTORY = "/run/anvil";
const VALUES = path.join(DIRECTORY, "secrets.sh");
const FILE = path.join(DIRECTORY, "before-command.sh");

export type Secrets = Record<string, string>;

// A later path wins, so a secret of the project replaces one of the person with the same name.
export async function readSecrets(grant: TurnGrant["secrets"]): Promise<Secrets> {
  if (!grant) return {};
  const { paths, region, credentials } = grant;
  const client = new SSMClient({ region, credentials });
  const readPath = async (from: string) => {
    const found: Secrets = {};
    let NextToken: string | undefined;
    do {
      const page = await client.send(new GetParametersByPathCommand({ Path: from, WithDecryption: true, NextToken }));
      for (const { Name, Value } of page.Parameters ?? []) if (Name && Value) found[Name.slice(from.length)] = Value;
      NextToken = page.NextToken;
    } while (NextToken);
    return found;
  };
  try {
    return Object.assign({}, ...(await Promise.all(paths.map(readPath)))) as Secrets;
  } catch (error) {
    throw new Error(`The secrets of this project could not be read: ${error instanceof Error ? error.name : "unknown"}`);
  } finally {
    client.destroy();
  }
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

export async function removeSecretsFile() {
  for (const file of [FILE, VALUES]) await rm(file, { force: true });
}

// The environment of Claude Code cannot have them: it keeps what is named like a token away from Bash, and its own
// process should not see them. With the token kept away it does not read BASH_ENV for a command either, only for the
// shells that the command starts. CLAUDE_ENV_FILE names a file whose text it puts before every command. That text only reads
// the values, because a command has at most 128 KB and others can see it.
export async function writeSecretsFile(secrets: Secrets, user: AgentUser) {
  await removeSecretsFile();
  const lines = Object.entries(secrets).map(([name, value]) => `export ${name}=${quote(value)}\n`);
  if (!lines.length) return null;
  await writeFile(VALUES, lines.join(""), { mode: 0o400, flag: "wx" });
  await writeFile(FILE, `. ${VALUES}\n`, { mode: 0o400, flag: "wx" });
  for (const file of [VALUES, FILE]) await chown(file, user.uid, user.gid);
  // The agent can open the file by its name, and not list what else is there.
  await chmod(DIRECTORY, 0o711);
  return FILE;
}
