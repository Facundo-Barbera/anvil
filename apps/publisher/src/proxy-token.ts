import type { ActionRequest, ProxyToken } from "@anvil/protocol";
import type { GitHubApp } from "./app";
import { onlyOf, type Authorized } from "./authorize";

// GitHub says this about every installation: what the account accepted, and the page where it accepts more.
type Accepted = Authorized & { permissions: Record<string, string>; html_url: string };

// One token for one operation of a machine. Whoever asked for it revokes it.
export async function proxyToken(
  app: GitHubApp,
  { caller, repository, permission }: Extract<ActionRequest, { action: "proxy-token" }>,
): Promise<ProxyToken> {
  const installation = (await app.authorize(caller, repository, "read")) as Accepted;
  // GitHub refuses a token that asks for more than the account accepted.
  const accepted = permission in installation.permissions;
  const { token } = await app.installationToken(installation, {
    ...onlyOf(installation, repository),
    permissions: { metadata: "read", ...(accepted ? { [permission]: "read" } : {}) },
  });
  const name = `${permission[0]!.toUpperCase()}${permission.slice(1).replace("_", " ")}`;
  return {
    token,
    missing: accepted ? null : `The GitHub App has no ${name}: read on this account yet. It is accepted at ${installation.html_url}`,
  };
}
