import "server-only";
import { createHash, randomBytes } from "node:crypto";

const FORMAT = /^anvil_[A-Za-z0-9_-]{43}$/;

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function createToken() {
  const token = `anvil_${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashToken(token), hint: token.slice(-4) };
}

export function readBearer(authorization: string | null) {
  const token = authorization?.match(/^Bearer +(\S+)$/i)?.[1];
  return token && FORMAT.test(token) ? token : null;
}
