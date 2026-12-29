import { createSign } from "node:crypto";
import { RepositoryError, type AvailableRepository } from "@anvil/protocol";

export interface AppConfig {
  appId: string;
  privateKey: string;
}

export interface InstallationToken {
  token: string;
  expiresAt: string;
}

type Repository = { full_name: string; private: boolean; archived: boolean };

type Permissions = Record<string, "read" | "write">;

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

  const revoke = (token: string) => api("DELETE", "/installation/token", token).catch(() => null);

  async function createToken(repository: string, permissions: Permissions): Promise<InstallationToken> {
    const installation = await api("GET", `/repos/${repository}/installation`, appToken());
    if (installation.status === 404) {
      throw new RepositoryError("repository_not_installed", "The GitHub App is not installed on this repository");
    }
    if (installation.status !== 200) {
      throw new RepositoryError("internal", `GitHub answered ${installation.status}`);
    }
    const created = await request(
      "POST",
      `/app/installations/${installation.data.id}/access_tokens`,
      appToken(),
      { repositories: [repository.split("/")[1]], permissions },
    );
    return { token: created.token, expiresAt: created.expires_at };
  }

  return {
    cloneUrl: (repository: string) => `https://github.com/${repository}.git`,

    readToken: (repository: string) => createToken(repository, { contents: "read" }),

    async repositories(): Promise<AvailableRepository[]> {
      const installations = await pages<{ id: number }>("/app/installations", appToken());
      const found = await Promise.all(
        installations.map(async ({ id }) => {
          const { token } = await request("POST", `/app/installations/${id}/access_tokens`, appToken(), {
            permissions: { metadata: "read" },
          });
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

    async openPullRequest(
      repository: string,
      token: string,
      input: { title: string; body: string; head: string; base: string; draft: boolean },
    ): Promise<string> {
      const head = `${repository.split("/")[0]}:${input.head}`;
      const query = new URLSearchParams({ state: "open", head, base: input.base });
      const open = await request("GET", `/repos/${repository}/pulls?${query}`, token);
      if (open.length > 0) return open[0].html_url;
      return (await request("POST", `/repos/${repository}/pulls`, token, input)).html_url;
    },
  };
}

export type GitHubApp = ReturnType<typeof gitHubApp>;
