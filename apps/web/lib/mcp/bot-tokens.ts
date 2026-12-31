import "server-only";
import { hasWriteGrant } from "@/lib/github/write-grants";
import { adminClient } from "@/lib/supabase/admin";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { botHandle } from "@/lib/tokens/bot-name";
import { listNamedTokens } from "@/lib/tokens/named";
import { createToken } from "@/lib/tokens/token";
import { ToolError } from "./errors";
import { WRITE_ACCESS_URL } from "./links";
import { findProject } from "./threads";

const notAdmin = () =>
  new ToolError(
    "not_project_admin",
    `There are two ways to do this. One: administer every project of the token, which means that the owner turned on your write access there, at ${WRITE_ACCESS_URL}. list_projects shows yours as write_access. Two: administer the project anvil itself. You can then issue a token for any bot that exists, in projects where its write access is already on, or that it can already read if write_access is false, and list and revoke the tokens issued this way. This never turns on write access. A token with the same bot and token_name that you cannot revoke is not replaced: choose another token_name.`,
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
  async issue(caller: BotIdentity, { bot: written, name, projects, writeAccess }: Issuing) {
    const bot = botHandle(written);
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
    const { data, error } = await adminClient().rpc("revoke_bot_token", { p_token_id: caller.tokenId, p_bot: botHandle(bot), p_name: name });
    check(error, "Revoking a token");
    return data === true;
  },

  async list(caller: BotIdentity) {
    const admin = adminClient();
    const [manageable, tokens] = await Promise.all([
      admin.rpc("manageable_tokens", { p_token_id: caller.tokenId }),
      listNamedTokens(admin, caller.ownerId),
    ]);
    check(manageable.error, "Loading the tokens of bots");
    const ids = manageable.data as string[];
    return tokens
      .filter(({ id }) => ids.includes(id))
      .map(({ bot, name, hint, issued_by, projects, state, created_at, expires_at, last_used_at, revoked_at }) => ({
        bot, token_name: name, ends_in: hint, issued_by, projects, state, created_at, expires_at, last_used_at, revoked_at,
      }));
  },
};
