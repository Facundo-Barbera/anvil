import path from "node:path";
import type { RepositoryGrant } from "@anvil/protocol";
import { serveTurboCache } from "@anvil/turbo-cache";
import { shell } from "../lifecycle/run-as.js";
import type { AgentUser } from "./environment.js";

// Written as the agent, because the agent can change that folder.
const CONFIGURE = `mkdir -p "$(dirname "$1")" && printf '%s' "$2" > "$1"`;

// Gives the turbo of the agent the shared cache. The address is in the settings of turbo and not in the environment,
// because Claude Code keeps every variable that is named like a token away from commands.
export async function shareTurboCache(user: AgentUser, { cloneUrl }: RepositoryGrant, ownerId: string | undefined) {
  const repository = new URL(cloneUrl).pathname.slice(1).replace(/\.git$/, "");
  const own = ownerId ? (`threads/${ownerId}` as const) : null;
  const url = await serveTurboCache({ repository, readFrom: own ? ["ci", own] : ["ci"], writeAs: own });
  const settings = { apiUrl: url, teamSlug: "anvil", token: "local" };
  const file = path.join(user.home, ".config/turborepo/config.json");
  await shell({ dir: user.home, user }, CONFIGURE, file, JSON.stringify(settings));
}
