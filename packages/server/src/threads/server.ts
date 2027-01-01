import "server-only";
import { createThreadCore } from "./core";

export function threadCore() {
  return createThreadCore();
}
