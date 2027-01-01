import { answer } from "@anvil/server/http";
import { withTimes } from "@anvil/server/timing";
import { machineReport, machineView } from "@/lib/machines/report";
import { requireAccess } from "@/lib/session";

// The page of the machines asks it again while somebody looks at it.
export const GET = (request: Request) =>
  withTimes(async () => {
    const { id } = await requireAccess("passkey");
    const view = machineView.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    return view.success ? answer(await machineReport(id, view.data)) : answer({ code: "invalid_input" }, 400);
  });
