import type { Wake } from "@anvil/protocol";
import { advanceRecipes, discardStaged } from "@anvil/server/recipes/advance";
import { connection } from "@anvil/server/router/server";
import { deliverDue } from "@anvil/server/webhooks/deliver";

export async function onWake(wake: Wake): Promise<unknown> {
  switch (wake.kind) {
    case "recipes":
      return advanceRecipes(wake.repository, wake.event);
    case "threads":
      return connection()?.router.dispatch();
    case "webhooks":
      return deliverDue();
    case "discard":
      return discardStaged(wake.run);
  }
}
