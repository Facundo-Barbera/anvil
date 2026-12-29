import { createHash, timingSafeEqual } from "node:crypto";

export const TICK_PATH = "/api/internal/tick";

const SHORTEST_TOKEN = 32;

const digest = (value: string) => createHash("sha256").update(value).digest();

export function isSweeper(headers: Headers) {
  const expected = process.env.ANVIL_SWEEPER_TOKEN?.trim() ?? "";
  if (expected.length < SHORTEST_TOKEN) return false;
  const sent = /^Bearer (\S+)$/.exec(headers.get("authorization") ?? "")?.[1];
  return sent !== undefined && timingSafeEqual(digest(sent), digest(expected));
}
