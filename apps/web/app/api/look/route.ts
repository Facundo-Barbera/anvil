import { answer } from "@anvil/server/http";
import { withTimes } from "@anvil/server/timing";
import { asked, lookFor } from "@/lib/look";
import { requireAccess } from "@/lib/session";

// What every open page asks each 5 seconds, so it is one question to the database and little else.
export const GET = (request: Request) =>
  withTimes(async () => {
    const owner = await requireAccess("passkey");
    const wanted = asked.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    return wanted.success ? answer(await lookFor(owner, wanted.data)) : answer({ code: "invalid_input" }, 400);
  });
