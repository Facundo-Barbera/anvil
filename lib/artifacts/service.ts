import { randomUUID } from "node:crypto";
import type { ArtifactIndex, ArtifactRecord } from "../contracts/pr12";
import type { ArtifactStore } from "./store";

const LINK_SECONDS = 300;
const PAGE_SIZE = 50;
const SIZE_LIMIT = 50 * 1024 * 1024;
const SHOWN_INLINE = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "text/plain"]);

export class ArtifactError extends Error {
  constructor(
    readonly code: "invalid_input" | "not_found",
    message: string,
  ) {
    super(message);
  }
}

const notFound = () => new ArtifactError("not_found", "There is no such artifact");

function readNewArtifact(value: unknown) {
  const { name, type, size, sha256 } = (value ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim() || name.length > 255 || /\p{Cc}/u.test(name)) {
    throw new ArtifactError("invalid_input", "name must be 1 to 255 printable characters");
  }
  if (typeof type !== "string" || !/^[\w.+-]{1,100}\/[\w.+-]{1,100}$/.test(type)) {
    throw new ArtifactError("invalid_input", "type must be a media type such as image/png");
  }
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > SIZE_LIMIT) {
    throw new ArtifactError("invalid_input", `size must be at most ${SIZE_LIMIT} bytes`);
  }
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new ArtifactError("invalid_input", "sha256 must be 64 lowercase hexadecimal characters");
  }
  return { name, type, size, sha256 };
}

export function createArtifacts({ store, index }: { store: ArtifactStore; index: ArtifactIndex }) {
  const link = async ({ key, name, type }: ArtifactRecord) => {
    const expiresAt = new Date(Date.now() + LINK_SECONDS * 1000).toISOString();
    const url = await store.createDownload({
      key,
      name,
      type,
      disposition: SHOWN_INLINE.has(type) ? "inline" : "attachment",
      seconds: LINK_SECONDS,
    });
    return { url, expires_at: expiresAt };
  };

  return {
    async reserve(threadId: string, input: unknown) {
      const file = readNewArtifact(input);
      const id = randomUUID();
      const record = { id, threadId, key: `artifacts/${threadId}/${id}`, ...file };
      await index.add(record);
      return { id, upload: await store.createUpload(record) };
    },

    async complete(threadId: string, id: string) {
      const record = await index.find(id);
      if (!record || record.threadId !== threadId) throw notFound();
      if ((await store.sizeOf(record.key)) !== record.size) {
        throw new ArtifactError("invalid_input", "The stored file does not match its declared size");
      }
      await index.markStored(id);
    },

    async list(threadId: string, { type, cursor }: { type?: string; cursor?: string } = {}) {
      const found = await index.stored(threadId, { type, after: cursor, limit: PAGE_SIZE + 1 });
      const page = found.slice(0, PAGE_SIZE);
      return {
        artifacts: await Promise.all(
          page.map(async (record) => ({
            id: record.id,
            name: record.name,
            type: record.type,
            size: record.size,
            sha256: record.sha256,
            ...(await link(record)),
          })),
        ),
        next_cursor: found.length > PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
      };
    },

    async open(id: string) {
      const record = await index.find(id);
      if (!record?.stored) throw notFound();
      return link(record);
    },
  };
}

export type Artifacts = ReturnType<typeof createArtifacts>;
