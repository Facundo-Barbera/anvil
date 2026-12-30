import "server-only";
import { z } from "zod";
import { attachment } from "@/lib/artifacts";
import { answer, isOwnPage } from "@/lib/http";
import { OwnerError } from "@/lib/machines/owner";
import { requireAccess, type Owner } from "@/lib/session";
import { withTimes } from "@/lib/timing";
import { ThreadError } from "./core";

export const draft = z.object({
  message: z.string().trim().min(1),
  model: z.enum(["sonnet", "opus"]),
  attachments: z.array(attachment),
});

function refusalOf(error: unknown) {
  if (error instanceof OwnerError) return error.message;
  if (!(error instanceof ThreadError) || error.code === "internal") return null;
  if (error.code === "owned_by_recipe") return "A recipe is using this thread. Continue it when the recipe has ended.";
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
      console.error("A thread action failed", error instanceof Error ? error.message : "unknown");
      return answer({ message: "This did not finish. Try again." }, 500);
    }
  });
