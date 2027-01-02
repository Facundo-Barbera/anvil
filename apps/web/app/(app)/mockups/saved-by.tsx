import type { MockupVersion } from "@anvil/server/mockups/store";
import { botLabel } from "@anvil/server/tokens/bot-name";
import { When } from "../threads/when";

export function SavedBy({ version: { version, bot, created_at } }: { version: MockupVersion }) {
  return (
    <>
      Version {version} by {bot ? botLabel(bot) : "a thread"}, <When at={created_at} />
    </>
  );
}
