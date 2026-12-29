import "server-only";
import { createDecipheriv } from "node:crypto";

function sealingKey() {
  const key = Buffer.from(process.env.ANVIL_WEBHOOK_SEALING_KEY ?? "", "base64");
  if (key.length !== 32) throw new Error("ANVIL_WEBHOOK_SEALING_KEY must be 32 bytes in base64");
  return key;
}

export function unseal(value: string, context: string) {
  const [iv, tag, sealed] = value.split(".").map((part) => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", sealingKey(), iv, { authTagLength: 16 })
    .setAAD(Buffer.from(context))
    .setAuthTag(tag);
  return Buffer.concat([decipher.update(sealed), decipher.final()]).toString("utf8");
}
