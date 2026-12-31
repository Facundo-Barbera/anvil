import { z } from "zod";
import { previewPlan } from "@/lib/plans/edit";
import { perform } from "@/lib/threads/requests";

export const POST = (request: Request) => perform(request, z.object({ plan: z.record(z.string(), z.unknown()) }), async (_, { plan }) => previewPlan(plan));
