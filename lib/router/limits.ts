import type { Profile } from "@/worker/src/protocol";

export const MINUTE = 60_000;
export const RUNNING_LIMIT = 2;
export const BOOT_WINDOW = 10 * MINUTE;

export const TIME_LIMITS: Record<Profile, number> = {
  code: 120 * MINUTE,
  devserver: 240 * MINUTE,
};
