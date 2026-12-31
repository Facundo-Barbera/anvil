import { randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { open, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { sha256 } from "../lifecycle/checkpoint.js";
import type { ObjectStore } from "../lifecycle/object-store.js";
import { shell, toFile, type Repo } from "../lifecycle/run-as.js";
import { artifactKey, type NewArtifact, type SavedArtifacts } from "@anvil/protocol";
import { answer, type WorkerTool } from "./tools.js";

const TYPES: Record<string, string> = {
  ".csv": "text/csv",
  ".gif": "image/gif",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".webm": "video/webm",
  ".webp": "image/webp",
  ".zip": "application/zip",
};

// Like Git, which looks at as much of a file to tell.
const LOOKED_AT = 8_000;

const FIND = 'for path; do find "./${path%/}" -type f -print0 2> /dev/null || true; done';

type Request = {
  paths: string[];
  threadId: string;
  repo: Repo;
  stateDir: string;
  objects: ObjectStore;
  record(artifact: NewArtifact): Promise<void>;
  clean(text: string): string;
};

async function isText(file: string) {
  const opened = await open(file);
  try {
    const { buffer, bytesRead } = await opened.read(Buffer.alloc(LOOKED_AT), 0, LOOKED_AT, 0);
    return !buffer.subarray(0, bytesRead).includes(0);
  } finally {
    await opened.close();
  }
}

async function cleanText(file: string, clean: Request["clean"]) {
  if (!(await isText(file))) return;
  const content = await readFile(file);
  // The other one gives back every byte as it was.
  const encoding = isUtf8(content) ? "utf8" : "latin1";
  const text = content.toString(encoding);
  const cleaned = clean(text);
  if (cleaned !== text) await writeFile(file, cleaned, encoding);
}

export async function saveArtifacts({ paths, threadId, repo, stateDir, objects, record, clean }: Request) {
  const result: SavedArtifacts = { saved: 0, problems: [] };
  const found = (await shell(repo, FIND, ...paths)).split("\0").filter(Boolean).sort();

  const copy = path.join(stateDir, `artifact-${randomUUID()}`);
  for (const file of found) {
    const name = path.posix.normalize(file);
    try {
      await toFile(repo, "cat", ["--", file], copy);
      await cleanText(copy, clean);
      const { size } = await stat(copy);
      const id = randomUUID();
      await objects.putFile(artifactKey(threadId, id), copy);
      const type = TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream";
      await record({ id, name: clean(name), type, size, sha256: await sha256(copy) });
      result.saved += 1;
    } catch (error) {
      result.problems.push(`${clean(name)} was not kept: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
  await rm(copy, { force: true });
  return result;
}

export function artifactsTool(workspace: string, save: (paths: string[]) => Promise<SavedArtifacts>): WorkerTool {
  return {
    name: "save_artifacts",
    description:
      "Keep files of the workspace, such as screenshots, with this thread, where whoever reads it can open them. They are stored at once, so you can delete the files afterwards if they do not belong in the repository.",
    inputSchema: {
      type: "object",
      properties: {
        paths: { type: "array", items: { type: "string" }, minItems: 1, description: "Files or folders in the workspace" },
      },
      required: ["paths"],
      additionalProperties: false,
    },
    async run(input) {
      const paths = (input as { paths: string[] }).paths.map((given) => path.relative(workspace, path.resolve(workspace, given)));
      if (paths.some((name) => !name || name.split("/")[0] === "..")) {
        return answer("Only files and folders inside the workspace can be kept. Nothing was stored.", true);
      }
      const { saved, problems } = await save(paths);
      return answer([`${saved} stored.`, ...problems].join("\n"), !saved || problems.length > 0);
    },
  };
}
