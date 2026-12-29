import { createHash, timingSafeEqual } from "node:crypto";
import { bearer } from "@/lib/http";

const SHORTEST_TOKEN = 32;

const digest = (value: string) => createHash("sha256").update(value).digest();

export function isMachines(headers: Headers) {
  const expected = process.env.ANVIL_SWEEPER_TOKEN?.trim() ?? "";
  if (expected.length < SHORTEST_TOKEN) return false;
  return timingSafeEqual(digest(bearer(headers)), digest(expected));
}
