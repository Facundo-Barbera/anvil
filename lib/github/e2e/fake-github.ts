import { execFileSync, spawn } from "node:child_process";
import { createVerify, generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

interface Token {
  repositories: string[];
  permissions: Record<string, string>;
  revoked: boolean;
}

interface PullRequest {
  html_url: string;
  head: string;
  base: string;
  title: string;
}

export const REPOSITORY = "example/shop";

export async function fakeGitHub(root: string) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const tokens = new Map<string, Token>();
  const pullRequests: PullRequest[] = [];
  const bundles = new Map<string, string>();
  const bare = join(root, `${REPOSITORY}.git`);
  const execPath = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();

  function seed() {
    const work = join(root, "seed");
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=seed", "-c", "user.email=seed@example.com", ...args], { cwd });
    git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    git(bare, "config", "http.receivepack", "true");
    git(bare, "config", "uploadpack.allowReachableSHA1InWant", "true");
    git(root, "init", "--quiet", "--initial-branch=main", work);
    for (const message of ["first", "second"]) {
      git(work, "commit", "--quiet", "--allow-empty", "-m", message);
    }
    git(work, "push", "--quiet", bare, "main");
  }

  function isApp(token: string) {
    const [header, payload, signature] = token.split(".");
    if (!signature) return false;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    return (
      claims.iss === "42" &&
      claims.exp > Date.now() / 1000 &&
      createVerify("RSA-SHA256").update(`${header}.${payload}`).verify(publicKey, signature, "base64url")
    );
  }

  async function readBody(request: IncomingMessage) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  }

  function serveGit(request: IncomingMessage, response: ServerResponse, url: URL) {
    const password = Buffer.from((request.headers.authorization ?? "").replace("Basic ", ""), "base64")
      .toString()
      .replace("x-access-token:", "");
    const token = tokens.get(password);
    if (!token || token.revoked || !url.pathname.startsWith(`/${REPOSITORY}.git/`)) {
      response.writeHead(401, { "WWW-Authenticate": "Basic" }).end();
      return;
    }
    const writes = url.pathname.endsWith("git-receive-pack") || url.searchParams.get("service") === "git-receive-pack";
    if (writes && token.permissions.contents !== "write") {
      response.writeHead(403).end("Write access to repository not granted.");
      return;
    }
    const child = spawn(join(execPath, "git-http-backend"), {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        REMOTE_USER: "app",
        REQUEST_METHOD: request.method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        CONTENT_LENGTH: request.headers["content-length"] ?? "",
        HTTP_CONTENT_ENCODING: request.headers["content-encoding"] ?? "",
        GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
      },
    });
    request.pipe(child.stdin);
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.on("close", () => {
      const output = Buffer.concat(chunks);
      const split = output.indexOf("\r\n\r\n");
      let status = 200;
      for (const line of output.toString("latin1", 0, split).split("\r\n")) {
        const [name, value] = line.split(": ");
        if (name === "Status") status = Number.parseInt(value, 10);
        else if (value) response.setHeader(name, value);
      }
      response.writeHead(status).end(output.subarray(split + 4));
    });
  }

  async function serveApi(request: IncomingMessage, response: ServerResponse, url: URL) {
    const reply = (status: number, data?: unknown) =>
      response.writeHead(status, { "Content-Type": "application/json" }).end(data ? JSON.stringify(data) : "");
    const credential = (request.headers.authorization ?? "").replace("Bearer ", "");
    const route = `${request.method} ${url.pathname.replace("/api", "")}`;

    if (route.endsWith("/installation") && route.startsWith("GET")) {
      if (!isApp(credential)) return reply(401, { message: "Bad app token" });
      return route === `GET /repos/${REPOSITORY}/installation` ? reply(200, { id: 7 }) : reply(404, {});
    }
    if (route === "POST /app/installations/7/access_tokens") {
      if (!isApp(credential)) return reply(401, { message: "Bad app token" });
      const { repositories, permissions } = await readBody(request);
      const token = `ghs_${randomUUID()}`;
      tokens.set(token, { repositories, permissions, revoked: false });
      return reply(201, { token, permissions, expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    }

    const token = tokens.get(credential);
    if (!token || token.revoked) return reply(401, { message: "Bad credentials" });
    if (route === "DELETE /installation/token") {
      token.revoked = true;
      return reply(204);
    }
    if (route === `GET /repos/${REPOSITORY}`) return reply(200, { default_branch: "main" });
    if (url.pathname === `/api/repos/${REPOSITORY}/pulls`) {
      if (token.permissions.pull_requests !== "write") return reply(403, { message: "Not allowed" });
      if (request.method === "GET") {
        const head = url.searchParams.get("head")?.split(":")[1];
        return reply(200, pullRequests.filter((pull) => pull.head === head));
      }
      const { head, base, title } = await readBody(request);
      const pull = { html_url: `https://github.example/${pullRequests.length + 1}`, head, base, title };
      pullRequests.push(pull);
      return reply(201, pull);
    }
    return reply(404, { message: "Not found" });
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const bundle = bundles.get(url.pathname);
    if (bundle) response.end(readFileSync(bundle));
    else if (url.pathname.startsWith("/api/")) {
      serveApi(request, response, url).catch(() => response.writeHead(500).end());
    } else serveGit(request, response, url);
  });

  seed();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    config: { appId: "42", privateKey, apiUrl: `${origin}/api`, gitUrl: origin },
    tokens,
    pullRequests,
    shareBundle(commit: string, file: string) {
      bundles.set(`/bundles/${commit}`, file);
    },
    bundleUrl: (commit: string) => `${origin}/bundles/${commit}`,
    branches() {
      const refs = execFileSync("git", ["for-each-ref", "--format=%(refname:short) %(objectname)", "refs/heads"], {
        cwd: bare,
        encoding: "utf8",
      });
      return Object.fromEntries(refs.trim().split("\n").map((line) => line.split(" ")));
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
