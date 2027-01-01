import { chmod, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import type { ListenOptions } from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { gitHubProxy, gitHubRelay, takesLinks, type RepositoryGrant } from "@anvil/protocol";
import { writeAs } from "../lifecycle/run-as.js";
import { installRelay } from "../repo/git.js";
import type { AgentUser } from "./environment.js";

const GH_SOCKET = "/run/anvil-gh.sock";
const ASKED = ["accept", "content-type", "content-encoding", "git-protocol", "x-github-api-version"];

const GH_SETTINGS = `version: "1"
git_protocol: https
prompt: disabled
http_unix_socket: ${GH_SOCKET}
`;

// gh does not start without a token. This one is only a word, and the relay ignores it.
const GH_HOSTS = `github.com:
    user: anvil
    oauth_token: anvil
    git_protocol: https
    users:
        anvil:
            oauth_token: anvil
`;

export const repositoryOf = ({ cloneUrl }: RepositoryGrant) =>
  new URL(cloneUrl).pathname.split("/").slice(-2).join("/").replace(/\.git$/, "");

const isProxy = ({ cloneUrl }: RepositoryGrant) => new URL(cloneUrl).pathname.startsWith(`${gitHubProxy}/`);

// The relay adds the ticket of the worker, which also opens the rest of anvil's API for this thread. So nothing may leave
// the place that it is for.
function below(base: string, asked: string) {
  const [place = "", ...query] = asked.split("?");
  const plain = decodeURIComponent(place);
  if (/(^|[\\/])\.{1,2}($|[\\/])/.test(plain) || /[\\%\p{Cc}]/u.test(plain)) throw new URIError("Not an address");
  const url = new URL(`${base}${place.replace(/\/+$/, "")}`);
  if (url.href !== base && !url.href.startsWith(`${base}/`)) throw new URIError("Not an address");
  url.search = query.join("?");
  return url;
}

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function pass(request: IncomingMessage, response: ServerResponse, url: URL, token: string) {
  const gone = new AbortController();
  response.once("close", () => gone.abort());
  const headers = new Headers({
    authorization: `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
    "accept-encoding": "identity",
    [takesLinks]: "1",
  });
  for (const name of ASKED) if (request.headers[name]) headers.set(name, String(request.headers[name]));
  const { method = "GET" } = request;
  const body = method === "GET" || method === "HEAD" ? undefined : await bodyOf(request);
  const answer = await fetch(url, { method, headers, body, redirect: "manual", signal: gone.signal });
  const passed = [...answer.headers].filter(([name]) => !["connection", "content-encoding", "location", "set-cookie", "transfer-encoding"].includes(name));
  // Without its encoding the answer has another length.
  const encoded = answer.headers.has("content-encoding");
  // anvil stored a large answer and says where. Git and gh see it as if it came from here.
  const link = answer.status === 303 ? answer.headers.get("location") : null;
  const stored = link ? await fetch(link, { redirect: "error", signal: gone.signal }) : null;
  if (stored && !stored.ok) throw new Error(`The stored answer answered ${stored.status}`);
  const { status, body: content } = stored ?? answer;
  response.writeHead(status, Object.fromEntries(passed.filter(([name]) => name !== "content-length" || (!encoded && !stored))));
  if (content) await pipeline(Readable.fromWeb(content), response);
  else response.end();
}

const say = (response: ServerResponse, status: number, message: string) =>
  void response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" }).end(`${message}\n`);

async function listen(answer: (request: IncomingMessage, response: ServerResponse) => Promise<void>, at: ListenOptions) {
  const listener: RequestListener = (request, response) => {
    answer(request, response).catch((error: unknown) => {
      if (error instanceof URIError) return say(response, 400, "anvil does not know this address");
      if (response.destroyed) return;
      console.error(`The GitHub relay failed: ${error instanceof Error ? error.message : "unknown"}`);
      if (response.headersSent) response.destroy();
      else say(response, 502, "anvil could not be reached");
    });
  };
  const server = createServer(listener);
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(at, resolve));
  // It never keeps its process running.
  server.unref();
}

// Where git and gh of the machine read GitHub. They need no credential: the relay adds the ticket of the worker, which
// stays in this process, and anvil asks GitHub.
export function gitHubRelayOf(user: AgentUser, ticket: () => string) {
  let grant: RepositoryGrant;
  let serving: Promise<void> | undefined;

  const token = () => (isProxy(grant) ? ticket() : grant.token);

  async function git(request: IncomingMessage, response: ServerResponse) {
    const { url = "" } = request;
    const [, named = "", rest = ""] = /^\/([^/?]+\/[^/?]+)(.*)$/.exec(url) ?? [];
    if (named.replace(/\.git$/, "").toLowerCase() === repositoryOf(grant).toLowerCase()) {
      return pass(request, response, below(grant.cloneUrl, rest), token());
    }
    // Git replaces the start of an address, so a repository whose name only starts like this one comes here too.
    if (request.method === "GET" && named) return void response.writeHead(302, { Location: `https://github.com${url}` }).end();
    say(response, 404, "This is only the repository of the thread");
  }

  async function gh(request: IncomingMessage, response: ServerResponse) {
    const { url = "" } = request;
    if (!isProxy(grant)) return say(response, 502, "This version of anvil does not read the API of GitHub");
    if (!url.startsWith("/")) throw new URIError("Not an address");
    await pass(request, response, below(new URL(`${gitHubProxy}/api`, grant.cloneUrl).href, url), token());
  }

  async function serve() {
    await rm(GH_SOCKET, { force: true });
    await listen(git, { host: gitHubRelay.host, port: gitHubRelay.port });
    await listen(gh, { path: GH_SOCKET });
    await chmod(GH_SOCKET, 0o666);
    await installRelay(repositoryOf(grant));
    const home = { dir: user.home, user };
    await writeAs(home, path.join(user.home, ".config/gh/config.yml"), GH_SETTINGS);
    await writeAs(home, path.join(user.home, ".config/gh/hosts.yml"), GH_HOSTS);
  }

  return {
    // Every turn has its own grant.
    async use(next: RepositoryGrant) {
      grant = next;
      await (serving ??= serve());
    },
  };
}
