import { randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import path from "node:path";
import { sha256 } from "../lifecycle/checkpoint.js";
import type { ObjectStore } from "../lifecycle/object-store.js";
import { shell, toFile, type Repo } from "../lifecycle/run-as.js";
import { artifactKey, type NewArtifact, type SavedArtifacts } from "@anvil/protocol";

const FILE_LIMIT = 200;
const SIZE_LIMIT = 50 * 1024 * 1024;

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

const FIND = 'for path; do find "./${path%/}" -type f -print0 2> /dev/null || true; done';

type Request = {
  paths: string[];
  threadId: string;
  repo: Repo;
  stateDir: string;
  objects: ObjectStore;
  record(artifact: NewArtifact): Promise<void>;
};

export async function saveArtifacts({ paths, threadId, repo, stateDir, objects, record }: Request) {
  const result: SavedArtifacts = { saved: 0, problems: [] };
  const found = (await shell(repo, FIND, ...paths)).split("\0").filter(Boolean).sort();
  if (found.length > FILE_LIMIT) {
    result.problems.push(`Only the first ${FILE_LIMIT} of ${found.length} files were kept`);
  }

  const copy = path.join(stateDir, "artifact");
  for (const file of found.slice(0, FILE_LIMIT)) {
    const name = path.posix.normalize(file);
    try {
      await toFile(repo, "head", ["-c", String(SIZE_LIMIT + 1), "--", file], copy);
      const { size } = await stat(copy);
      if (size > SIZE_LIMIT) throw new Error("it is larger than 50 MB");
      const id = randomUUID();
      await objects.putFile(artifactKey(threadId, id), copy);
      const type = TYPES[path.extname(name).toLowerCase()] ?? "application/octet-stream";
      await record({ id, name, type, size, sha256: await sha256(copy) });
      result.saved += 1;
    } catch (error) {
      result.problems.push(`${name} was not kept: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }
  await rm(copy, { force: true });
  return result;
}
