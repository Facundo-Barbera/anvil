import { answer } from "@/lib/http";
import { startOptions } from "@/lib/recipes/view";
import { requireAccess } from "@/lib/session";

export const GET = async () => answer(await startOptions(await requireAccess("passkey")));
