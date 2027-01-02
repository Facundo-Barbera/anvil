import { createHash, createHmac } from "node:crypto";
import type { AwsAccess } from "./aws";

type Identity = Awaited<ReturnType<AwsAccess["credentials"]>>;

const ALGORITHM = "AWS4-HMAC-SHA256";
// New credentials are asked for while the old ones still have this long, so that every link works for at least this time.
const LEAST_MS = 20 * 60_000;

const hmac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest();
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (letter) => `%${letter.charCodeAt(0).toString(16).toUpperCase()}`);

type Link = { method: "GET" | "PUT" | "DELETE"; key: string; seconds: number; query?: Record<string, string> };

// Signs a link to S3, as "Authenticating Requests: Using Query Parameters" of AWS has it. The library needs 0.3 s of
// computing time to load and 1.5 ms for each link, and every list of files would wait for it.
function signer({ accessKeyId, secretAccessKey, sessionToken }: Identity, { region, bucket, now }: { region: string; bucket: string; now: Date }) {
  const time = now.toISOString().replace(/[-:]|\.\d+/g, "");
  const scope = `${time.slice(0, 8)}/${region}/s3/aws4_request`;
  const signingKey = scope.split("/").reduce<string | Buffer>(hmac, `AWS4${secretAccessKey}`);
  const host = `${bucket}.s3.${region}.amazonaws.com`;
  return ({ method, key, seconds, query = {} }: Link) => {
    const path = `/${key.split("/").map(encode).join("/")}`;
    const asked = Object.entries({
      ...query,
      "X-Amz-Algorithm": ALGORITHM,
      "X-Amz-Credential": `${accessKeyId}/${scope}`,
      "X-Amz-Date": time,
      "X-Amz-Expires": String(seconds),
      ...(sessionToken && { "X-Amz-Security-Token": sessionToken }),
      "X-Amz-SignedHeaders": "host",
    })
      .map(([name, value]) => `${encode(name)}=${encode(value)}`)
      .sort()
      .join("&");
    const request = createHash("sha256").update([method, path, asked, `host:${host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n")).digest("hex");
    const signature = hmac(signingKey, [ALGORITHM, time, scope, request].join("\n")).toString("hex");
    return `https://${host}${path}?${asked}&X-Amz-Signature=${signature}`;
  };
}

// Everything that is signed together asks for the credentials once. `endsAt` is when they end, and every link with them.
export function presigner({ region, credentials }: AwsAccess, bucket: string) {
  let kept: Promise<Identity> | undefined;
  const current = async () => {
    const known = await kept;
    if (known && (known.expiration?.getTime() ?? Infinity) - Date.now() > LEAST_MS) return known;
    const asked = credentials();
    kept = asked;
    asked.catch(() => {
      if (kept === asked) kept = undefined;
    });
    return asked;
  };
  return async () => {
    const identity = await current();
    const now = new Date();
    return { sign: signer(identity, { region, bucket, now }), now: now.getTime(), endsAt: identity.expiration?.getTime() ?? Infinity };
  };
}
