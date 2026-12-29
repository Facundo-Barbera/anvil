import { createHash } from "node:crypto";
import type { ArtifactApi } from "../contracts/pr12.js";

const UPLOAD_TIMEOUT = 60_000;

export type File = { name: string; type: string; body: Buffer<ArrayBuffer> };

export async function upload(artifacts: ArtifactApi, { name, type, body }: File) {
  const sha256 = createHash("sha256").update(body).digest("hex");
  const { id, upload: target } = await artifacts.reserve({ name, type, size: body.length, sha256 });
  const response = await fetch(target.url, {
    method: target.method,
    headers: target.headers,
    body,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT),
  });
  if (!response.ok) throw new Error(`Storage answered ${response.status}`);
  await artifacts.complete(id);
  return { id, name };
}
