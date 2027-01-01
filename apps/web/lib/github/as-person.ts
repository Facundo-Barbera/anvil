import "server-only";
import type { ActionRequest, ActionResponse, Standing } from "@anvil/protocol";
import { databaseError } from "@/lib/passing";
import { adminClient } from "@/lib/supabase/admin";
import type { InvokeAction } from "./write-access";

const LOOK_AGAIN_MS = 1_000;
const TRIES = 20;

async function call<T>(name: string, args: Record<string, unknown>) {
  const { data, error } = await adminClient().rpc(name, args);
  if (error) throw databaseError(name, error);
  return data as T;
}

const personOf = (request: ActionRequest) => ("caller" in request && "person" in request.caller ? request.caller.person : null);

// Every request for a person goes through here. It tells the publisher what anvil knows about them, renews their token
// when it ends, and keeps what GitHub said about their access.
export function asPerson(invoke: InvokeAction): InvokeAction {
  const ask = async (request: ActionRequest) => (await invoke(request)) as ActionResponse<unknown>;

  // Null when it was renewed here, or is being renewed by somebody else.
  async function renew(person: string) {
    if (!(await call<boolean>("lease_tokens", { p_person: person }))) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
      return null;
    }
    try {
      const reply = await ask({ action: "renew-tokens", caller: { person } });
      return reply.ok ? null : reply;
    } finally {
      await call("release_tokens", { p_person: person });
    }
  }

  return async (request) => {
    const person = personOf(request);
    if (!person) return invoke(request);
    const repository = "repository" in request ? request.repository : undefined;
    const record = (lost: boolean, reached?: { id: number; name: string } | null) =>
      call("record_access", { p_person: person, p_repository: repository, p_lost: lost, p_repository_id: reached?.id, p_name: reached?.name });

    for (let tried = 1; ; tried += 1) {
      const known = await call<(Standing & { isLost: boolean }) | null>("standing_of", { p_person: person, p_repository: repository });
      const { isLost = false, ...standing } = known ?? {};
      const reply = await ask({ ...request, caller: { person, ...(known ? { standing: standing as Standing } : {}) } } as ActionRequest);
      if (!reply.ok && reply.code === "token_expired" && tried < TRIES) {
        const refused = await renew(person);
        if (refused) return refused;
        continue;
      }
      if (repository && !reply.ok && reply.code === "access_lost") await record(true);
      if (repository && reply.ok && (isLost || request.action === "check-access")) {
        await record(false, request.action === "check-access" ? (reply.result as { id: number; name: string } | null) : null);
      }
      return reply;
    }
  };
}
