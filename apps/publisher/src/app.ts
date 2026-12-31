import { createSign } from "node:crypto";
import { RepositoryError, type AvailableRepository, type RepositoryChange, type RepositoryChanged } from "@anvil/protocol";

export interface AppConfig {
  appId: string;
  privateKey: string;
}

export interface InstallationToken {
  token: string;
  expiresAt: string;
}

type Installation = { id: number; account: { login: string } | null };

type Repository = { full_name: string; private: boolean; archived: boolean };

export type Permissions = Record<string, "read" | "write">;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

// Anyone can install the App. allowedAccounts names the accounts whose installations anvil uses.
export function gitHubApp(config: AppConfig, allowedAccounts: () => Promise<string[]>) {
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
    return { status: response.status, data: text ? JSON.parse(text) : null };
  }

  async function request(method: string, path: string, token: string, body?: unknown) {
    const { status, data } = await api(method, path, token, body);
    if (status < 200 || status > 299) {
      throw new RepositoryError("internal", `GitHub answered ${status}: ${data?.message ?? "no message"}`);
    }
    return data;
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

  const answered = ({ status, data }: { status: number; data: { message?: string } | null }) =>
    new RepositoryError("internal", `GitHub answered ${status}: ${data?.message ?? "no message"}`);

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
        const deleted = await api("DELETE", `${repo}/git/refs/heads/${wanted.branch}`, token);
        if ([204, 404, 422].includes(deleted.status)) return nothing;
        throw answered(deleted);
      }
      case "open-pull-request": {
        const { branch: head, base, title, body } = wanted;
        return { ...nothing, pullRequestUrl: await openPullRequest(repository, token, { head, base, title, body, draft: false }) };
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

  async function accountFilter() {
    const allowed = new Set((await allowedAccounts()).map((login) => login.trim().toLowerCase()));
    return ({ account }: Installation) => account !== null && allowed.has(account.login.toLowerCase());
  }

  // Every token of an installation comes from here.
  async function installationToken(installation: Installation, isAllowed: (installation: Installation) => boolean, body: unknown) {
    if (!isAllowed(installation)) {
      throw new RepositoryError(
        "account_not_allowed",
        `anvil does not use the GitHub account ${installation.account?.login ?? "of this installation"}: its owner has not allowed it`,
      );
    }
    return request("POST", `/app/installations/${installation.id}/access_tokens`, appToken(), body);
  }

  async function createToken(repository: string, permissions: Permissions): Promise<InstallationToken> {
    const installation = await api("GET", `/repos/${repository}/installation`, appToken());
    if (installation.status === 404) {
      throw new RepositoryError("repository_not_installed", "The GitHub App is not installed on this repository");
    }
    if (installation.status !== 200) {
      throw new RepositoryError("internal", `GitHub answered ${installation.status}`);
    }
    // The account that GitHub names, because a repository that moved still answers to its old name.
    const created = await installationToken(installation.data, await accountFilter(), {
      repositories: [repository.split("/")[1]],
      permissions,
    });
    return { token: created.token, expiresAt: created.expires_at };
  }

  return {
    cloneUrl: (repository: string) => `https://github.com/${repository}.git`,

    readToken: (repository: string, pullRequests = false) =>
      createToken(repository, { contents: "read", ...(pullRequests ? { pull_requests: "read" } : {}) }),

    async repositories(): Promise<AvailableRepository[]> {
      const [installations, isAllowed] = await Promise.all([
        pages<Installation>("/app/installations", appToken()),
        accountFilter(),
      ]);
      const found = await Promise.all(
        installations.filter(isAllowed).map(async (installation) => {
          const { token } = await installationToken(installation, isAllowed, { permissions: { metadata: "read" } });
          try {
            return await pages<Repository>("/installation/repositories", token, "repositories");
          } finally {
            await revoke(token);
          }
        }),
      );
      return found
        .flat()
        .filter(({ archived }) => !archived)
        .map((item) => ({ repository: item.full_name, private: item.private }))
        .sort((a, b) => a.repository.localeCompare(b.repository));
    },

    async withToken<T>(repository: string, permissions: Permissions, task: (token: string) => Promise<T>) {
      const { token } = await createToken(repository, permissions);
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
