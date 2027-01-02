import "server-only";
import type { MockupVersion } from "@anvil/server/mockups/store";
import { connection } from "@anvil/server/router/server";

// Where the frame finds a version that was read for the person who asks.
export function mockupAddress({ id }: Pick<MockupVersion, "id">) {
  const files = connection()?.mockups;
  if (!files) throw new Error("The storage of mockups is not connected");
  return files.addressOf(id);
}
