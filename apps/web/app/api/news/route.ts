import { z } from "zod";
import { answer } from "@anvil/server/http";
import { call } from "@anvil/server/database/client";
import { withTimes } from "@anvil/server/timing";
import { requireAccess } from "@/lib/session";

const after = z.iso.datetime({ offset: true }).optional();

// What happened since then, for who has notifications on.
export const GET = (request: Request) =>
  withTimes(async () => {
    const { id, isTest } = await requireAccess("passkey");
    const since = after.safeParse(new URL(request.url).searchParams.get("after") ?? undefined);
    if (!since.success) return answer({ code: "invalid_input" }, 400);
    return answer(await call("news_of", { p_owner: id, p_tests: isTest, p_after: since.data }, "Loading the news"));
  });
