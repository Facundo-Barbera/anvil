import { createSign } from "node:crypto";
import { RepositoryError, type AvailableRepository, type Caller, type GitHubUser, type RepositoryChange, type RepositoryChanged } from "@anvil/protocol";
import { answered, authorization, isIn, onlyOf, reachOf, type Installation } from "./authorize";
import { userTokens } from "./user-tokens";

export interface AppConfig {
  appId: string;
  privateKey: string;
  // Turns on the sign-in with GitHub.
  clientSecret: string | null;
}

export interface InstallationToken {
  token: string;
  expiresAt: string;
}

type Address = { email: string; primary: boolean; verified: boolean };

type Repository = { id: number; full_name: string; private: boolean; archived: boolean };

export type Permissions = Record<string, "read" | "write">;

// The branches whose pull requests anvil opens only to run CI. See stageCommit in helpers.ts of packages/recipes.
export const isTemporary = (branch: string) => /^anvil-(check|staging)\//.test(branch);

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function gitHubApp(config: AppConfig) {
  function appToken() {
    const now = Math.floor(Date.now() / 1000);
    const content = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({
      iat: now - 60,
      exp: now + 540,
      iss: config.appId,
    })}`;
    const signature = createSign("RSA-SHA256").update(content).sign(config.privateKey, "base64url");
    return `${content}.${signature}`;
  }

  async function api(method: string, path: string, token: string, body?: unknown) {
    const response = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    // An outage or a limit can answer with a page.
    const isJson = response.headers.get("content-type")?.includes("json") && response.status < 500;
    return { status: response.status, headers: response.headers, data: text && isJson ? JSON.parse(text) : null };
  }

  async function request(method: string, path: string, token: string, body?: unknown) {
    const answer = await api(method, path, token, body);
    if (answer.status < 200 || answer.status > 299) throw answered(answer);
    return answer.data;
  }

  async function pages<Item>(path: string, token: string, key?: string) {
    const items: Item[] = [];
    for (let page = 1; ; page++) {
      const data = await request("GET", `${path}?per_page=100&page=${page}`, token);
      const found: Item[] = key ? data[key] : data;
      items.push(...found);
      if (found.length < 100) return items;
    }
  }

  // ref is heads/<branch> or tags/<tag>. It can be repeated: a ref that is already at the commit is fine.
  async function createRef(repository: string, token: string, ref: string, commit: string) {
    const created = await api("POST", `/repos/${repository}/git/refs`, token, { ref: `refs/${ref}`, sha: commit });
    if (created.status === 201) return;
    const present = await api("GET", `/repos/${repository}/git/ref/${ref}`, token);
    if (present.data?.object?.sha !== commit) throw answered(created);
  }

  async function change(repository: string, token: string, wanted: RepositoryChange): Promise<RepositoryChanged> {
    const nothing = { commit: null, pullRequestUrl: null, refused: null };
    const repo = `/repos/${repository}`;
    const refOf = (branch: string) => `${repo}/git/ref/heads/${branch}`;

    switch (wanted.kind) {
      case "create-branch": {
        const { branch, commit } = wanted;
        await createRef(repository, token, `heads/${branch}`, commit);
        return { ...nothing, commit };
      }
      case "merge-into-branch": {
        const { branch, commit } = wanted;
        const merged = await api("POST", `${repo}/merges`, token, { base: branch, head: commit });
        if (merged.status === 201) return { ...nothing, commit: merged.data.sha };
        if (merged.status === 409) return { ...nothing, refused: "It conflicts with what is already there" };
        if (merged.status !== 204) throw answered(merged);
        return { ...nothing, commit: (await request("GET", refOf(branch), token)).object.sha };
      }
      case "forward-branch": {
        const { branch, commit } = wanted;
        const moved = await api("PATCH", `${repo}/git/refs/heads/${branch}`, token, { sha: commit, force: false });
        if (moved.status === 200) return { ...nothing, commit };
        if (moved.status === 422) return { ...nothing, refused: moved.data?.message ?? "The branch moved" };
        throw answered(moved);
      }
      case "delete-branch": {
        // GitHub can leave a pull request open after its branch is gone. This also finds the one of a branch that was deleted.
        if (isTemporary(wanted.branch)) {
          const query = new URLSearchParams({ state: "open", head: `${repository.split("/")[0]}:${wanted.branch}` });
          const open: { number: number }[] = await request("GET", `${repo}/pulls?${query}`, token);
          for (const { number } of open) await request("PATCH", `${repo}/pulls/${number}`, token, { state: "closed" });
        }
        const deleted = await api("DELETE", `${repo}/git/refs/heads/${wanted.branch}`, token);
        if ([204, 404, 422].includes(deleted.status)) return nothing;
        throw answered(deleted);
      }
      case "open-pull-request": {
        const { branch: head, base, title, body } = wanted;
        return { ...nothing, pullRequestUrl: await openPullRequest(repository, token, { head, base, title, body, draft: false }) };
      }
      case "close-pull-request": {
        const closed = await request("PATCH", `${repo}/pulls/${wanted.number}`, token, { state: "closed" });
        return { ...nothing, pullRequestUrl: closed.html_url, refused: closed.merged ? "It was already merged" : null };
      }
      case "merge-pull-request": {
        const path = `${repo}/pulls/${wanted.number}`;
        const merged = await api("PUT", `${path}/merge`, token, { sha: wanted.commit });
        if (merged.status === 200) return { ...nothing, commit: merged.data.sha };
        const known = await request("GET", path, token);
        if (known.merged && known.head.sha === wanted.commit) return { ...nothing, commit: known.merge_commit_sha };
        if ([405, 409, 422].includes(merged.status)) return { ...nothing, refused: merged.data?.message ?? "It cannot be merged" };
        throw answered(merged);
      }
    }
  }

  async function openPullRequest(
    repository: string,
    token: string,
    input: { title: string; body: string; head: string; base: string; draft: boolean },
  ): Promise<string> {
    const head = `${repository.split("/")[0]}:${input.head}`;
    const query = new URLSearchParams({ state: "open", head, base: input.base });
    const open = await request("GET", `/repos/${repository}/pulls?${query}`, token);
    if (open.length > 0) return open[0].html_url;
    return (await request("POST", `/repos/${repository}/pulls`, token, input)).html_url;
  }

  const revoke = (token: string) => api("DELETE", "/installation/token", token).catch(() => null);

  async function installationOf(repository: string): Promise<Installation> {
    const installation = await api("GET", `/repos/${repository}/installation`, appToken());
    if (installation.status === 404) {
      throw new RepositoryError("repository_not_installed", "The GitHub App is not installed on this repository");
    }
    if (installation.status !== 200) throw answered(installation);
    return installation.data;
  }

  let clientId: Promise<string> | undefined;

  async function oauthApp() {
    const { clientSecret } = config;
    if (!clientSecret) return null;
    clientId ??= request("GET", "/app", appToken()).then((app) => app.client_id as string);
    return { clientId: await clientId, clientSecret };
  }

  const tokens = userTokens(config.privateKey, oauthApp);

  const authorize = authorization(installationOf, (path, token) => api("GET", path, token), tokens);

  const installationToken = (installation: Installation, body: unknown) =>
    request("POST", `/app/installations/${installation.id}/access_tokens`, appToken(), body);

  async function createToken(caller: Caller | undefined, repository: string, permissions: Permissions): Promise<InstallationToken> {
    const wants = Object.values(permissions).includes("write") ? "write" : "read";
    const installation = await authorize(caller, repository, wants);
    const created = await installationToken(installation, {
      ...onlyOf(installation, repository),
      permissions,
    });
    return { token: created.token, expiresAt: created.expires_at };
  }

  async function repositoriesOfAccounts(accounts: string[]) {
    const installations = await pages<Installation>("/app/installations", appToken());
    const found = await Promise.all(
      installations.filter((installation) => isIn(accounts, installation)).map(async (installation) => {
        const { token } = await installationToken(installation, { permissions: { metadata: "read" } });
        try {
          return await pages<Repository>("/installation/repositories", token, "repositories");
        } finally {
          await revoke(token);
        }
      }),
    );
    return found.flat();
  }

  async function repositoriesOfPerson({ person }: { person: string }) {
    // The first question also finds out whether the token still works.
    const { value: token } = await tokens.use(person, async (value) => ({ value, status: (await api("GET", "/user", value)).status }));
    const installations = await pages<Installation & { suspended_at: string | null }>("/user/installations", token, "installations");
    const found = await Promise.all(
      // GitHub refuses to list what a suspended one reaches.
      installations.filter(({ suspended_at }) => !suspended_at).map(({ id }) => pages<Repository>(`/user/installations/${id}/repositories`, token, "repositories")),
    );
    return found.flat();
  }

  const whoIs = async (token: string): Promise<GitHubUser> => {
    const [{ id, login }, found] = await Promise.all([request("GET", "/user", token), api("GET", "/user/emails?per_page=100", token)]);
    // So it is while the App has no permission for addresses, or the person has not accepted it yet.
    if (found.status === 403 || found.status === 404) return { id, login, emails: null };
    if (found.status !== 200) throw answered(found);
    const emails = (found.data as Address[])
      .filter(({ email, verified }) => verified && !email.endsWith("@users.noreply.github.com"))
      .sort((a, b) => Number(b.primary) - Number(a.primary))
      .map(({ email }) => email.toLowerCase());
    return { id, login, emails };
  };

  return {
    authorize,
    installationToken,
    tokens,

    signInClient: async () => ({ clientId: (await oauthApp())?.clientId ?? null }),

    exchange: (input: Parameters<typeof tokens.exchange>[0]) => tokens.exchange(input, whoIs),

    checkAccess: async (caller: Caller, repository: string) => (await authorize(caller, repository, "read")).reached,

    cloneUrl: (repository: string) => `https://github.com/${repository}.git`,

    readToken: (caller: Caller | undefined, repository: string, pullRequests = false) =>
      createToken(caller, repository, { contents: "read", ...(pullRequests ? { pull_requests: "read" } : {}) }),

    // What a person can add: for one who signed in with GitHub, what both they and the App reach.
    async repositories(caller: Caller | undefined): Promise<AvailableRepository[]> {
      const reach = reachOf(caller);
      const found = reach ? await repositoriesOfAccounts(reach.accounts) : await repositoriesOfPerson(caller as { person: string });
      return found
        .filter(({ archived, full_name }) => !archived && (!reach?.only || full_name === reach.only))
        .map((item) => ({ id: item.id, repository: item.full_name, private: item.private }))
        .sort((a, b) => a.repository.localeCompare(b.repository));
    },

    async withToken<T>(caller: Caller | undefined, repository: string, permissions: Permissions, task: (token: string) => Promise<T>) {
      const { token } = await createToken(caller, repository, permissions);
      try {
        return await task(token);
      } finally {
        await revoke(token);
      }
    },

    async defaultBranch(repository: string, token: string): Promise<string> {
      return (await request("GET", `/repos/${repository}`, token)).default_branch;
    },

    async baseOf(repository: string, number: number, token: string): Promise<string> {
      return (await request("GET", `/repos/${repository}/pulls/${number}`, token)).base.ref;
    },

    change,
    createRef,
    openPullRequest,
  };
}

export type GitHubApp = ReturnType<typeof gitHubApp>;
