// How fast the backend answers the MCP tool status to a bot of the e2e user: one call after another, and many at once. It
// goes straight to the address in SITE, so the website computes nothing. CloudWatch says which calls found it cold.
import { connect } from "node:tls";
import { borrowBot, pause, publish } from "./production.mjs";

const { hostname } = new URL(process.env.SITE);
const ROUNDS = [10, 20, 30];
const ALONE = 30;
const BETWEEN_MS = 4_000;

const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "status", arguments: {} } });
const request = (token) =>
  [
    "POST /api/mcp HTTP/1.1",
    `Host: ${hostname}`,
    `Authorization: Bearer ${token}`,
    "Content-Type: application/json",
    "Accept: application/json, text/event-stream",
    "MCP-Protocol-Version: 2025-06-18",
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Connection: close",
    "",
    body,
  ].join("\r\n");

const open = () =>
  new Promise((resolve, reject) => {
    const socket = connect({ host: hostname, port: 443, servername: hostname }, () => resolve(socket));
    socket.once("error", reject);
  });

// From the request to the last byte, without opening the connection.
const ask = (socket, token) =>
  new Promise((resolve, reject) => {
    const from = performance.now();
    const parts = [];
    socket.on("data", (part) => parts.push(part));
    socket.on("error", reject);
    socket.on("end", () => {
      const text = Buffer.concat(parts).toString();
      const right = text.startsWith("HTTP/1.1 200") && text.includes('"structuredContent"') && !text.includes('"isError":true');
      resolve({ ms: Math.round(performance.now() - from), right });
    });
    socket.write(request(token));
  });

function line(name, answers) {
  const sorted = answers.map(({ ms }) => ms).toSorted((a, b) => a - b);
  const at = (share) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)];
  const wrong = answers.filter(({ right }) => !right).length;
  return `${name}: n ${sorted.length}, p50 ${at(0.5)}, p95 ${at(0.95)}, max ${sorted.at(-1)} ms, wrong ${wrong} | ${sorted.join(" ")}`;
}

const now = () => new Date().toISOString().slice(11, 23);
const lines = [`${hostname.split(".").slice(1).join(".")} from ${now()}`];
const bot = await borrowBot("latency");
try {
  const first = [await ask(await open(), bot.token)];
  lines.push(line("first", first));
  const alone = [];
  for (let call = 0; call < ALONE; call += 1) alone.push(await ask(await open(), bot.token));
  lines.push(line("one after another", alone));
  for (const many of ROUNDS) {
    const sockets = await Promise.all(Array.from({ length: many }, open));
    const at = now();
    lines.push(line(`${many} at once at ${at}`, await Promise.all(sockets.map((socket) => ask(socket, bot.token)))));
    await pause(BETWEEN_MS);
  }
} finally {
  lines.push(`until ${now()}`, `the bot: ${await bot.remove()}`);
}
publish(process.env.LABEL ?? "Latency", lines.join("\n"));
