import { createHmac } from "node:crypto";

export function sign(secret: Buffer, id: string, timestamp: number, body: string) {
  const digest = createHmac("sha256", secret).update(`${id}.${timestamp}.${body}`).digest("base64");
  return `v1,${digest}`;
}

export function decodeSecret(secret: string) {
  return Buffer.from(secret.replace(/^whsec_/, ""), "base64");
}
