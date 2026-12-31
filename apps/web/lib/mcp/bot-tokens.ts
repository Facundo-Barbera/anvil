import "server-only";
import { hasWriteGrant } from "@/lib/github/write-grants";
import { adminClient } from "@/lib/supabase/admin";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { listNamedTokens } from "@/lib/tokens/named";
import { createToken } from "@/lib/tokens/token";
import { ToolError } from "./errors";
import { WRITE_ACCESS_URL } from "./links";
import { findProject } from "./threads";

const notAdmin = () =>
  new ToolError(
    "not_project_admin",
    `Only a bot that administers every project of the token can do this. A bot administers the projects where the owner turned on its write access, at ${WRITE_ACCESS_URL}. list_projects shows yours as write_access.`,
  );

function check(error: { code: string; message: string } | null, what: string) {
  if (!error) return;
  if (error.message === "not_project_admin") throw notAdmin();
  if (error.message === "not_found") throw new ToolError("not_found", "There is no such token. list_bot_tokens shows them.");
  throw new Error(`${what} failed: ${error.code}`);
}

type Issuing = { bot: string; name: string; projects: string[]; writeAccess: boolean };

export const botTokens = {
  // The only place that has the token is the answer.
  async issue(caller: BotIdentity, { bot, name, projects, writeAccess }: Issuing) {
    const found = await Promise.all(projects.map((project) => findProject(caller, project)));
    const chosen = [...new Map(found.map((project) => [project.id, project])).values()];
    const { token, hash, hint } = createToken();
    const { data, error } = await adminClient()
      .rpc("issue_bot_token", {
        p_token_id: caller.tokenId,
        p_bot: bot,
        p_name: name,
        p_project_ids: chosen.map(({ id }) => id),
        p_write: writeAccess,
        p_hash: hash,
        p_hint: hint,
      })
      .maybeSingle<{ bot_id: string; expiry: string; replaced: boolean }>();
    check(error, "Issuing a token");
    if (!data) throw new Error("Issuing a token returned nothing");
    return {
      token,
      bot,
      token_name: name,
      projects: await Promise.all(
        chosen.map(async (project) => ({ project: project.name, write_access: await hasWriteGrant(project.id, data.bot_id) })),
      ),
      expires_at: data.expiry,
      replaced: data.replaced,
    };
  },

  async revoke(caller: BotIdentity, bot: string, name: string): Promise<boolean> {
    const { data, error } = await adminClient().rpc("revoke_bot_token", { p_token_id: caller.tokenId, p_bot: bot, p_name: name });
    check(error, "Revoking a token");
    return data === true;
  },

  async list(caller: BotIdentity) {
    const admin = adminClient();
    const [administered, tokens] = await Promise.all([
      admin.rpc("administered_projects", { p_token_id: caller.tokenId }),
      listNamedTokens(admin, caller.ownerId),
    ]);
    check(administered.error, "Loading the projects of a token");
    const ids = administered.data as string[];
    if (!ids.length) throw notAdmin();
    return tokens
      .filter(({ project_ids }) => project_ids.every((id) => ids.includes(id)))
      .map(({ bot, name, hint, projects, state, created_at, expires_at, last_used_at, revoked_at }) => ({
        bot, token_name: name, ends_in: hint, projects, state, created_at, expires_at, last_used_at, revoked_at,
      }));
  },
};
