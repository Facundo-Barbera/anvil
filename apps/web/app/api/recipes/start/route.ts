import { answer } from "@/lib/http";
import { startOptions } from "@/lib/recipes/view";
import { requireAccess } from "@/lib/session";
import { withTimes } from "@/lib/timing";

export const GET = () => withTimes(async () => answer(await startOptions(await requireAccess("passkey"))));
