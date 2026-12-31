import { answer } from "@/lib/http";
import { recipeOfRun } from "@/lib/recipes/view";
import { requireAccess } from "@/lib/session";
import { withTimes } from "@/lib/timing";

export const GET = (_: Request, { params }: RouteContext<"/api/recipes/[id]/source">) =>
  withTimes(async () => {
    const recipe = await recipeOfRun(await requireAccess("passkey"), (await params).id);
    return recipe ? answer(recipe) : answer({ code: "not_found" }, 404);
  });
