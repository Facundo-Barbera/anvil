import { gitHubProxy, gitHubRelay, inlineBytes, RepositoryError, takesLinks, type ProxyPermission, type ProxyToken } from "@anvil/protocol";
import { answer, isRecord } from "../http";

import { later } from "../later";
import type { KeepPassing } from "./passing-files";

const API = "https://api.github.com";
const LFS = "application/vnd.git-lfs+json";
const MOST_REDIRECTS = 5;

const ASKED = ["accept", "content-type", "content-encoding", "git-protocol", "x-github-api-version"];
const ANSWERED = ["content-type", "content-disposition", "etag", "last-modified", "link", "retry-after", "x-github-media-type", "x-github-request-id"];

// What a machine may read under /repos/<owner>/<name>. The first that fits decides the permission.
const READABLE: [ProxyPermission, RegExp][] = [
  ["checks", /^\/(check-runs\/\d+(\/annotations)?|check-suites\/\d+(\/check-runs)?|commits\/.+\/check-(runs|suites))$/],
  ["actions", /^\/actions\/(runs|jobs|workflows|artifacts)(\/.+)?$/],
  // The conversation of a pull request is under the issue with its number.
  ["pull_requests", /^\/(pulls(\/\d+(\/(files|commits|comments|reviews(\/\d+(\/comments)?)?|requested_reviewers))?)?|pulls\/comments(\/\d+)?|issues\/\d+\/comments|commits\/[^/]+\/pulls)$/],
  ["contents", /^\/(contents(\/.+)?|commits(\/.+(?<!\/(pulls|comments|status|statuses)))?|branches(\/.+(?<!\/protection))?|tags|compare\/.+|(tar|zip)ball(\/.+)?|git\/(commits|trees|blobs|tags|ref|refs|matching-refs)(\/.+)?)$/],
];

// Who reads is only for the log.
export type Reader = { reader: string; person: string; repository: string };
type Mint = (person: string, repository: string, permission: ProxyPermission) => Promise<ProxyToken>;
type Operation = { kind: string; permission: ProxyPermission; run(token: string): Promise<Response> };

const inGit = (path: string) => path.startsWith("/git/");

// Git shows a text to whoever runs it, and gh the message of a JSON.
const refusal = (path: string, message: string, status = 403) =>
  inGit(path)
    ? new Response(`${message}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store" } })
    : answer({ message }, status);

const basic = (token: string) => `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;

// A redirect to another host has an address that is signed, so it gets no token, and the machine never sees it.
async function ask(address: string, authorization: string, request: Request, init: { body?: BodyInit; headers?: Record<string, string> } = {}) {
  let headers = new Headers(init.headers);
  headers.set("authorization", authorization);
  let sent: RequestInit = { method: init.body === undefined ? "GET" : "POST", body: init.body };
  let url = new URL(address);
  for (let redirects = 0; redirects <= MOST_REDIRECTS; redirects++) {
    headers.set("accept-encoding", "identity");
    headers.set("user-agent", "anvil");
    const response = await fetch(url, { ...sent, headers, redirect: "manual", cache: "no-store", signal: request.signal });
    const location = response.headers.get("location");
    if (response.status < 300 || response.status > 399 || !location) return response;
    await response.body?.cancel();
    const next = new URL(location, url);
    if (next.protocol !== "https:") break;
    if (next.host !== url.host) {
      headers = new Headers();
      sent = {};
    }
    url = next;
  }
  throw new RepositoryError("internal", "GitHub redirected to nowhere");
}

const asked = ({ headers }: Request) => Object.fromEntries(ASKED.flatMap((name) => (headers.has(name) ? [[name, headers.get(name)!]] : [])));

type LargeFile = { oid: string; size: number };
type LargeFiles = { objects?: (LargeFile & { actions?: { download?: { href: string; header?: Record<string, string> } } })[] };

const askLargeFiles = (address: string, token: string, request: Request, wanted: Record<string, unknown>) =>
  ask(`${address}/info/lfs/objects/batch`, basic(token), request, {
    headers: { accept: LFS, "content-type": LFS },
    body: JSON.stringify({ ...wanted, operation: "download", transfers: ["basic"] }),
  });

async function gitOperation(request: Request, repository: string, rest: string, query: URLSearchParams): Promise<Operation | null> {
  const address = `https://github.com/${repository}.git`;
  const reads = (kind: string, run: Operation["run"]): Operation => ({ kind, permission: "contents", run });

  if (request.method === "GET" && rest === "/info/refs" && query.get("service") === "git-upload-pack") {
    return reads("git refs", (token) => ask(`${address}/info/refs?service=git-upload-pack`, basic(token), request, { headers: asked(request) }));
  }
  if (request.method === "POST" && rest === "/git-upload-pack") {
    const body = await request.arrayBuffer();
    return reads("git fetch", (token) => ask(`${address}/git-upload-pack`, basic(token), request, { headers: asked(request), body }));
  }
  if (request.method === "POST" && rest === "/info/lfs/objects/batch") {
    const wanted: unknown = await request.json().catch(() => null);
    if (!isRecord(wanted) || wanted.operation !== "download") return null;
    return reads("lfs list", async (token) => {
      const response = await askLargeFiles(address, token, request, wanted);
      if (!response.ok) return response;
      const found = (await response.json()) as LargeFiles;
      // Each file comes through the proxy too, instead of from an address that is signed.
      const objects = found.objects?.map(({ actions, ...file }) => ({
        ...file,
        authenticated: true,
        ...(actions?.download
          ? { actions: { download: { href: `${gitHubRelay.url}/${repository}.git/info/lfs/objects/${file.oid}/${file.size}` } } }
          : {}),
      }));
      return Response.json({ ...found, objects }, { headers: { "Content-Type": LFS } });
    });
  }
  const file = /^\/info\/lfs\/objects\/([0-9a-f]{64})\/(\d+)$/.exec(rest);
  if (request.method === "GET" && file) {
    return reads("lfs file", async (token) => {
      const response = await askLargeFiles(address, token, request, { objects: [{ oid: file[1], size: Number(file[2]) }] });
      if (!response.ok) return response;
      const download = ((await response.json()) as LargeFiles).objects?.[0]?.actions?.download;
      if (!download) return new Response("GitHub does not have this file\n", { status: 404 });
      return fetch(download.href, { headers: download.header, cache: "no-store", signal: request.signal });
    });
  }
  return null;
}

function apiOperation(request: Request, repository: string, rest: string, search: string): Operation | null {
  const [permission] = READABLE.find(([, path]) => path.test(rest)) ?? [];
  if (request.method !== "GET" || !permission) return null;
  return {
    kind: `api ${permission}`,
    permission,
    async run(token) {
      const response = await ask(`${API}/repos/${repository}${rest}${search}`, `Bearer ${token}`, request, { headers: asked(request) });
      const headers = new Headers(response.headers);
      // GitHub names the next page by the number of the repository, which is no path of the proxy.
      const link = headers.get("link");
      if (link) headers.set("link", link.replace(/(https:\/\/api\.github\.com)\/repositories\/\d+/g, `$1/repos/${repository}`));
      const listsFiles = rest.startsWith("/contents") && /^application\/json\b/.test(headers.get("content-type") ?? "");
      if (!listsFiles) return new Response(response.body, { status: response.status, headers });
      // GitHub puts a token into the address of each file of a private repository.
      headers.delete("content-length");
      const text = (await response.text()).replace(/("download_url"\s*:\s*"[^"?]*)\?[^"]*"/g, '$1"');
      return new Response(text, { status: response.status, headers });
    },
  };
}

// Only the repository of the thread, whatever the request names.
async function operationOf(request: Request, path: string, search: string, repository: string) {
  const [, area, rest = ""] = /^\/(git|api\/repos)(\/.*)$/.exec(path) ?? [];
  const [, named, inside = ""] = /^\/([^/]+\/[^/]+)(\/.*)?$/.exec(rest) ?? [];
  if (named?.toLowerCase() !== `${repository}${area === "git" ? ".git" : ""}`.toLowerCase()) return null;
  return area === "git"
    ? gitOperation(request, repository, inside, new URLSearchParams(search))
    : apiOperation(request, repository, inside, search);
}

const revoke = (token: string) =>
  fetch(`${API}/installation/token`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}`, "user-agent": "anvil" },
    signal: AbortSignal.timeout(20_000),
  }).then(
    ({ status }) => status !== 204 && console.error(`A token of the GitHub proxy was not revoked: GitHub answered ${status}`),
    () => console.error("A token of the GitHub proxy was not revoked: GitHub did not answer"),
  );

function counted(body: ReadableStream<Uint8Array>) {
  let bytes = 0;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  const ended = body.pipeTo(writable).then(
    () => `${bytes} bytes`,
    () => `cut after ${bytes} bytes`,
  );
  return { readable, ended };
}

function passedOn(response: Response, body: ReadableStream<Uint8Array> | null) {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  // Without its encoding the answer has another length.
  for (const name of response.headers.has("content-encoding") ? ANSWERED : [...ANSWERED, "content-length"]) {
    const value = response.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Response(body, { status: response.status, headers });
}

async function* joined(first: Uint8Array[], rest: ReadableStreamDefaultReader<Uint8Array>) {
  yield* first;
  for (let next = await rest.read(); !next.done; next = await rest.read()) yield next.value;
}

// A large answer is stored, and the relay of the machine reads it there.
async function passedOnOrKept(response: Response, body: ReadableStream<Uint8Array>, keep: KeepPassing) {
  const length = response.headers.get("content-length");
  if (response.status !== 200 || (length && Number(length) <= inlineBytes)) return passedOn(response, body);
  const reader = body.getReader();
  const read: Uint8Array<ArrayBuffer>[] = [];
  for (let bytes = 0; bytes <= inlineBytes; ) {
    const { done, value } = await reader.read();
    if (done) return passedOn(response, new Blob(read).stream());
    read.push(new Uint8Array(value));
    bytes += value.byteLength;
  }
  const { headers } = passedOn(response, null);
  headers.delete("content-length");
  headers.set("location", await keep(joined(read, reader)));
  return new Response(null, { status: 303, headers });
}

const pathOf = (url: URL) => url.pathname.slice(gitHubProxy.length);

// Every operation gets a token of its own, which ends with the answer and never leaves anvil. Nothing is kept, and the
// log never has a header or an address. It throws what kept it from asking GitHub.
export async function askGitHub(request: Request, load: () => Promise<Reader>, mint: Mint, keep?: KeepPassing): Promise<Response> {
  const url = new URL(request.url);
  const { search } = url;
  const path = pathOf(url);
  const { reader, person, repository } = await load();
  // gh auth status asks this, and only wants to know that somebody answers.
  if (request.method === "GET" && /^\/api\/?$/.test(path)) return answer({});
  const operation = await operationOf(request, path, search, repository);
  if (!operation) {
    return refusal(path, `A machine only reads the code, the pull requests, the Actions and the checks of ${repository} on GitHub, and pull requests only with gh api. It cannot push: anvil delivers the commits.`);
  }

  const { token, missing } = await mint(person, repository, operation.permission);
  const log = (status: number, size: string) =>
    console.log(`GitHub proxy: ${reader}, ${operation.kind}, ${status}, ${size}`);
  let response: Response;
  try {
    response = await operation.run(token);
  } catch (error) {
    later(() => revoke(token));
    throw error;
  }
  const refused = missing && [403, 404].includes(response.status) ? missing : response.status === 401 ? "GitHub did not take the token of anvil" : null;
  if (refused || !response.body) {
    later(() => Promise.all([response.body?.cancel(), revoke(token)]));
    log(response.status, "0 bytes");
    return refused ? refusal(path, refused, response.status === 401 ? 502 : 403) : passedOn(response, null);
  }
  const { readable, ended } = counted(response.body);
  later(() => ended.then((size) => {
    log(response.status, size);
    return revoke(token);
  }));
  return keep && request.headers.has(takesLinks) ? passedOnOrKept(response, readable, keep) : passedOn(response, readable);
}

// What git and gh of a machine read from GitHub. They always get an answer.
export async function proxyGitHub(request: Request, load: () => Promise<Reader>, mint: Mint, keep: KeepPassing): Promise<Response> {
  try {
    return await askGitHub(request, load, mint, keep);
  } catch (error) {
    const path = pathOf(new URL(request.url));
    if (error instanceof RepositoryError) return refusal(path, error.message, ["internal", "unavailable"].includes(error.code) ? 502 : 403);
    console.error("The GitHub proxy failed", error instanceof Error ? error.message : "unknown");
    return refusal(path, "anvil could not reach GitHub", 502);
  }
}
