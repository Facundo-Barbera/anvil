import { answer } from "@anvil/server/http";
import { startOptions } from "@/lib/recipes/view";
import { requireAccess } from "@/lib/session";
import { withTimes } from "@anvil/server/timing";

export const GET = () => withTimes(async () => answer(await startOptions(await requireAccess("passkey"))));
