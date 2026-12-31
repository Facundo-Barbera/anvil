import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { turboCache, type TurboWriter } from "@anvil/protocol";

type CacheOptions = {
  // As in owner/name. One repository never reads what another one built.
  repository: string;
  // Who wrote what is read here, in the order in which it is looked for.
  readFrom: TurboWriter[];
  // Nobody, if this one may only read.
  writeAs: TurboWriter | null;
};

const ARTIFACT = /^\/v8\/artifacts\/([0-9a-f]{8,128})(?:\?|$)/;

async function signatureKey(region: string) {
  const client = new SecretsManagerClient({ region });
  try {
    const { SecretString } = await client.send(new GetSecretValueCommand({ SecretId: turboCache.keySecret }));
    if (!SecretString) throw new Error("The key of the turbo cache is empty");
    return SecretString;
  } finally {
    client.destroy();
  }
}

async function bodyOf(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

const isMissing = (error: unknown) => error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404;

// The Remote Cache API of turbo, on this machine only, with S3 behind it. It signs what it stores and answers a miss for
// what does not match. The key and the credentials stay in this process: whoever runs turbo needs neither.
export async function serveTurboCache({ repository, readFrom, writeAs }: CacheOptions) {
  const { bucket, region } = turboCache;
  const key = await signatureKey(region);
  const s3 = new S3Client({ region });
  const place = (writer: TurboWriter, hash: string) => `${writer}/${repository.toLowerCase()}/${hash}`;
  const sign = (at: string, duration: string, body: Buffer) =>
    createHmac("sha256", key).update(`${at}\n${duration}\n`).update(body).digest();

  async function find(hash: string, head: boolean) {
    for (const writer of readFrom) {
      const Key = place(writer, hash);
      try {
        if (head) {
          const { Metadata } = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key }));
          return { duration: Metadata?.duration ?? "0", body: null };
        }
        const { Body, Metadata } = await s3.send(new GetObjectCommand({ Bucket: bucket, Key }));
        const body = Buffer.from(await Body!.transformToByteArray());
        const duration = Metadata?.duration ?? "0";
        const signature = Buffer.from(Metadata?.signature ?? "", "hex");
        const expected = sign(Key, duration, body);
        if (signature.length === expected.length && timingSafeEqual(signature, expected)) return { duration, body };
        console.error(`The turbo cache ignored ${Key}: its signature does not match`);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    return null;
  }

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const { method, url = "" } = request;
    const json = (status: number, value: unknown) =>
      void response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));

    if (method === "GET" && url.startsWith("/v8/artifacts/status")) return json(200, { status: "enabled" });
    if (method === "POST" && url.startsWith("/v8/artifacts/events")) {
      request.resume();
      return json(200, {});
    }
    const hash = ARTIFACT.exec(url)?.[1];
    if (!hash) return json(404, { code: "not_found", message: "Unknown address" });

    if (method === "PUT") {
      if (!writeAs) return json(403, { code: "forbidden", message: "This cache is only read here" });
      const body = await bodyOf(request);
      const duration = String(Number(request.headers["x-artifact-duration"]) || 0);
      const Key = place(writeAs, hash);
      const signature = sign(Key, duration, body).toString("hex");
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key, Body: body, Metadata: { duration, signature } }));
      return json(202, { urls: [] });
    }
    if (method !== "GET" && method !== "HEAD") return json(405, { code: "bad_request", message: "Unknown method" });

    const found = await find(hash, method === "HEAD");
    if (!found) return json(404, { code: "not_found", message: "Not in the cache" });
    response.writeHead(200, {
      "x-artifact-duration": found.duration,
      ...(found.body ? { "Content-Type": "application/octet-stream", "Content-Length": found.body.length } : {}),
    });
    response.end(found.body ?? undefined);
  }

  const server = createServer((request, response) => {
    answer(request, response).catch((error: unknown) => {
      console.error(`The turbo cache failed: ${error instanceof Error ? error.message : "unknown"}`);
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  // It never keeps its process running.
  server.unref();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
