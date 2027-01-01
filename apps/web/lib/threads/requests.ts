import "server-only";
import { AGENT_MODEL, efforts, ModelChoiceError, modelNames } from "@anvil/protocol";
import { z } from "zod";
import { attachment } from "@/lib/artifacts";
import { answer, isOwnPage } from "@/lib/http";
import { ClaudeAccountError } from "@/lib/claude/accounts";
import { OwnerError } from "@/lib/machines/owner";
import { RecipeError } from "@/lib/recipes/runs";
import { requireAccess, type Owner } from "@/lib/session";
import { withTimes } from "@/lib/timing";
import { ThreadError } from "./core";

// A page that was open before there was a choice names only the model, or nothing.
export const wantedModel = { model: z.enum(modelNames).optional(), effort: z.enum(efforts).optional(), fast: z.boolean().optional() };

export const draft = z.object({
  message: z.string().trim().min(1),
  ...wantedModel,
  // For a thread of OpenCode.
  agent_model: z.string().regex(AGENT_MODEL).optional(),
  attachments: z.array(attachment),
});

// The words of a RecipeError are for bots, except where it says what to write.
const recipeRefusals: Record<RecipeError["code"], string | null> = {
  version_conflict: null,
  write_not_granted: null,
  invalid_input: null,
  not_found: "This is no longer there. Reload the page.",
  invalid_state: "This has an answer already, or the flow has ended.",
  idempotency_conflict: "This flow was already started with something else.",
  owner_decides: null,
  stale_plan: "The pictures changed after you opened this. Look at them again.",
};

function refusalOf(error: unknown) {
  if (error instanceof RecipeError) return recipeRefusals[error.code] ?? error.message;
  if (error instanceof OwnerError || error instanceof ClaudeAccountError || error instanceof ModelChoiceError) return error.message;
  if (!(error instanceof ThreadError) || error.code === "internal") return null;
  if (error.code === "owned_by_recipe") return "A flow is using this thread. Continue it when the flow has ended.";
  return "This thread changed. Reload the page.";
}

// What a page asks anvil to do. Each one is a request of its own, so that a slow one never holds back another. The
// answer 409 is final, and anything else that is not a success may be asked again.
export const perform = <Input>(request: Request, shape: z.ZodType<Input>, work: (owner: Owner, input: Input) => Promise<unknown>) =>
  withTimes(async () => {
    const owner = await requireAccess("passkey");
    if (!isOwnPage(request)) return answer({ message: "This did not come from anvil." }, 409);
    const input = shape.safeParse(await request.json().catch(() => null));
    if (!input.success) return answer({ message: "This did not reach anvil complete. Try again." }, 409);
    try {
      return answer((await work(owner, input.data)) ?? {});
    } catch (error) {
      const message = refusalOf(error);
      if (message) return answer({ message }, 409);
      // The database says why with a code, and a connection that broke only with a message.
      const { code, message: why } = ((error instanceof Error && error.cause) || {}) as { code?: string; message?: string };
      console.error("A thread action failed", error instanceof Error ? error.message : "unknown", code || why || "");
      return answer({ message: "This did not finish. Try again." }, 500);
    }
  });
