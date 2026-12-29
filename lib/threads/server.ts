import "server-only";
import { adminClient } from "../supabase/admin";
import { createThreadCore } from "./core";

export function threadCore() {
  return createThreadCore(adminClient());
}
