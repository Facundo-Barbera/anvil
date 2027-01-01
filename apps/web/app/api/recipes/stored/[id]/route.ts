import type { NextRequest } from "next/server";
import { z } from "zod";
import { answer } from "@anvil/server/http";
import { getRecipe } from "@/lib/recipes/view";
import { requireAccess } from "@/lib/session";
import { withTimes } from "@anvil/server/timing";

const asked = z.object({ id: z.uuid(), version: z.coerce.number().int().positive().optional() });

export const GET = (request: NextRequest, { params }: RouteContext<"/api/recipes/stored/[id]">) =>
  withTimes(async () => {
    const owner = await requireAccess("passkey");
    const { data } = asked.safeParse({ id: (await params).id, version: request.nextUrl.searchParams.get("version") ?? undefined });
    const recipe = data && (await getRecipe(owner, data.id, data.version));
    return recipe ? answer(recipe) : answer({ code: "not_found" }, 404);
  });
