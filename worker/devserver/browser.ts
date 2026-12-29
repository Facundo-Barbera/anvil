import { fileURLToPath } from "node:url";
import type { Docker } from "./docker.js";
import type { WebApp } from "./spec.js";

const IMAGE = "anvil-browser:1.66.1";
const CONTEXT = fileURLToPath(new URL("./browser/", import.meta.url));
const LINE_LIMIT = 48 * 1024 * 1024;

export type Picture = { route: string; size: string; status: number | null; url: string; body: Buffer<ArrayBuffer> };

type Message = { route: string; size: string; status: number | null; url: string; data: string } | { problem: string };

export const buildBrowser = (docker: Docker, signal: AbortSignal) =>
  docker(["build", "--quiet", "--tag", IMAGE, CONTEXT], { signal });

export async function photograph(
  docker: Docker,
  { app, container, name, signal }: { app: WebApp; container: string; name: string; signal: AbortSignal },
) {
  const pictures: Picture[] = [];
  const problems: string[] = [];
  const stop = new AbortController();
  let pending = "";

  const read = (line: string) => {
    const message = JSON.parse(line) as Message;
    if ("problem" in message) problems.push(message.problem);
    else {
      const { data, ...picture } = message;
      pictures.push({ ...picture, body: Buffer.from(data, "base64") });
    }
  };

  const { ok, log } = await docker(
    [
      "run", "--rm", "--init", "--interactive", "--name", name,
      "--network", `container:${container}`,
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--shm-size", "1g",
      IMAGE,
    ],
    {
      signal: AbortSignal.any([signal, stop.signal]),
      input: JSON.stringify(app),
      onOutput(chunk) {
        const lines = (pending + chunk).split("\n");
        pending = lines.pop() ?? "";
        try {
          lines.forEach(read);
          if (pending.length > LINE_LIMIT) throw new Error("too long");
        } catch {
          pending = "";
          problems.push("The browser sent a message that could not be read");
          stop.abort();
        }
      },
    },
  );
  if (!ok && problems.length === 0) problems.push("The browser stopped early. See browser.log");
  return { pictures, problems, log };
}
