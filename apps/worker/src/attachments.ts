import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { attachmentPath, type AttachedFile } from "@anvil/protocol";

export async function downloadAttachments(attachments: AttachedFile[], signal: AbortSignal) {
  for (const { id, name, url } of attachments) {
    const file = attachmentPath({ id, name: path.basename(name) });
    if (existsSync(file)) continue;
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw new Error(`The attached file ${name} could not be read`);
    await mkdir(path.dirname(file), { recursive: true });
    const partial = path.join(path.dirname(path.dirname(file)), `${path.basename(path.dirname(file))}.partial`);
    await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(partial));
    await rename(partial, file);
  }
}
