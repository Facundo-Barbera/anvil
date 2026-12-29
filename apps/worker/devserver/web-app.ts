import { randomBytes } from "node:crypto";
import type { ToolContent, ToolContext, WorkerTool } from "../contracts/pr12.js";
import { buildBrowser, photograph, type Picture } from "./browser.js";
import { dockerAs } from "./docker.js";
import { inputSchema, readWebApp, type WebApp } from "./spec.js";
import { upload, type File } from "./upload.js";

const CLEANUP_TIMEOUT = 60_000;
const INLINE_PICTURES = 4;
const INLINE_BYTES = 3 * 1024 * 1024;
const LOG_EXCERPT = 4000;

const describe = (error: unknown) => (error instanceof Error ? error.message : "Unknown error");

function pictureName({ route, size }: Picture, index: number) {
  const slug = route.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "home";
  return `${String(index + 1).padStart(2, "0")}-${slug}-${size}.png`;
}

async function visit(app: WebApp, { agent, signal, redact }: ToolContext, run: string) {
  const docker = dockerAs(agent);
  const compose = ["compose", "--project-name", run, "--file", app.compose];
  const browser = `${run}-browser`;
  const logs: Record<string, string> = {};
  const problems: string[] = [];
  let pictures: Picture[] = [];

  try {
    const [started, built] = await Promise.all([
      docker([...compose, "up", "--detach", "--build", "--quiet-pull"], { signal }),
      buildBrowser(docker, signal),
    ]);
    logs["start.log"] = started.log;
    if (!started.ok) problems.push("The app could not be started. See start.log");
    if (!built.ok) {
      problems.push("The browser image could not be built. See browser.log");
      logs["browser.log"] = built.log;
    }
    if (started.ok && built.ok) {
      const { log } = await docker([...compose, "ps", "--all", "--quiet", app.service], { signal });
      const container = /^[0-9a-f]{12,64}$/m.exec(log)?.[0];
      if (!container) problems.push(`The Compose file started no service named ${app.service}`);
      else {
        const seen = await photograph(docker, { app, container, name: browser, signal });
        pictures = seen.pictures;
        problems.push(...seen.problems);
        logs["browser.log"] = seen.log;
      }
    }
    if (signal.aborted) problems.push("The run was stopped before it finished");
  } finally {
    const signalForCleanup = AbortSignal.timeout(CLEANUP_TIMEOUT);
    const [appLog] = await Promise.all([
      docker([...compose, "logs", "--no-color", "--timestamps"], { signal: signalForCleanup }),
      docker(["rm", "--force", browser], { signal: signalForCleanup }),
    ]);
    logs["app.log"] = appLog.log;
    const removed = await docker(
      [...compose, "down", "--volumes", "--remove-orphans", "--rmi", "local", "--timeout", "5"],
      { signal: signalForCleanup },
    );
    if (!removed.ok) problems.push("Some containers of the app could not be removed");
  }

  const files: File[] = [
    ...pictures.map((picture, index) => ({
      name: `${run}/${pictureName(picture, index)}`,
      type: "image/png",
      body: picture.body,
    })),
    ...Object.entries(logs)
      .filter(([, log]) => log.trim())
      .map(([name, log]) => ({ name: `${run}/${name}`, type: "text/plain", body: Buffer.from(redact(log)) })),
  ];
  return { pictures, files, problems, logEnd: redact(logs["app.log"]?.trim() || logs["start.log"] || "") };
}

export function webAppTool(context: ToolContext): WorkerTool {
  return {
    name: "show_web_app",
    description:
      "Start a web app from a Compose file, photograph its pages in Chromium, save the pictures and logs as artifacts, and remove the app. The browser reaches the app at localhost on its container port, so no port needs publishing.",
    inputSchema,
    async run(input) {
      let app: WebApp;
      try {
        app = readWebApp(input);
      } catch (error) {
        return { content: [{ type: "text", text: describe(error) }], isError: true };
      }

      const run = `web-app-${randomBytes(4).toString("hex")}`;
      const { pictures, files, problems, logEnd } = await visit(app, context, run);

      const artifacts: { id: string; name: string }[] = [];
      for (const file of files) {
        try {
          artifacts.push(await upload(context.artifacts, file));
        } catch (error) {
          problems.push(`${file.name} was not saved: ${context.redact(describe(error))}`);
        }
      }

      const report = {
        pages: pictures.map(({ route, size, status, url }) => ({ route, size, status, url })),
        artifacts,
        problems: problems.map(context.redact),
        ...(problems.length ? { log_end: logEnd.slice(-LOG_EXCERPT) } : {}),
      };
      const shown: ToolContent[] = pictures
        .filter(({ body }) => body.length <= INLINE_BYTES)
        .slice(0, INLINE_PICTURES)
        .map(({ body }) => ({ type: "image", data: body.toString("base64"), mimeType: "image/png" }));
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }, ...shown],
        isError: problems.length > 0,
      };
    },
  };
}
