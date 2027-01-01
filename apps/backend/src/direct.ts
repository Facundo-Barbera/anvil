import { directNames } from "@anvil/protocol";
import { call } from "@anvil/server/database/client";
import { answer, isRecord } from "@anvil/server/http";
import { DatabaseError } from "@anvil/server/passing";

// What a machine and the machines function ask all the time. Each of these functions of the database checks the key that it is
// given, and answers only about what that key is for.
export async function onDirect(request: Request, name: string) {
  const known = directNames.find((direct) => direct === name);
  if (!known) return answer({ code: "not_found" }, 404);
  const args: unknown = await request.json().catch(() => null);
  if (!isRecord(args) || typeof args.p_key !== "string") return answer({ code: "invalid_input" }, 400);
  try {
    return answer(await call<unknown>(known, args));
  } catch (error) {
    if (!(error instanceof DatabaseError) || error.passes) throw error;
    console.warn(error.message);
    return answer({ code: "refused" }, 403);
  }
}
