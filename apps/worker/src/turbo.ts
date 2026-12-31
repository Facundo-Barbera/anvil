import path from "node:path";
import { serveTurboCache } from "@anvil/turbo-cache";
import { writeAs } from "../lifecycle/run-as.js";
import type { AgentUser } from "./environment.js";

// Gives the turbo of the agent the shared cache. The address is in the settings of turbo and not in the environment,
// because Claude Code keeps every variable that is named like a token away from commands.
export async function shareTurboCache(user: AgentUser, repository: string, ownerId: string | undefined) {
  const own = ownerId ? (`threads/${ownerId}` as const) : null;
  const url = await serveTurboCache({ repository, readFrom: own ? ["ci", own] : ["ci"], writeAs: own });
  const settings = { apiUrl: url, teamSlug: "anvil", token: "local" };
  const file = path.join(user.home, ".config/turborepo/config.json");
  await writeAs({ dir: user.home, user }, file, JSON.stringify(settings));
}
