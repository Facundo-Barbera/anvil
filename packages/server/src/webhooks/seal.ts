import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const keyBytes = () => Buffer.from(process.env.ANVIL_WEBHOOK_SEALING_KEY ?? "", "base64");

export const canSeal = () => keyBytes().length === 32;

function sealingKey() {
  if (!canSeal()) throw new Error("ANVIL_WEBHOOK_SEALING_KEY must be 32 bytes in base64");
  return keyBytes();
}

export function seal(value: string, context: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealingKey(), iv, { authTagLength: 16 }).setAAD(Buffer.from(context));
  const sealed = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), sealed].map((part) => part.toString("base64url")).join(".");
}

export function unseal(value: string, context: string) {
  const [iv, tag, sealed] = value.split(".").map((part) => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", sealingKey(), iv, { authTagLength: 16 })
    .setAAD(Buffer.from(context))
    .setAuthTag(tag);
  return Buffer.concat([decipher.update(sealed), decipher.final()]).toString("utf8");
}
