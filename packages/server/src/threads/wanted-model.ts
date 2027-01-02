import { agents, efforts } from "@anvil/protocol";
import { z } from "zod";

// A page that was open before there was a choice names only the model, or nothing. Which models there are depends on the
// agent, so chooseModel looks at them.
export const wantedModel = {
  agent: z.enum(agents).optional(),
  model: z.string().max(120).nullable().optional(),
  effort: z.enum(efforts).nullable().optional(),
  fast: z.boolean().optional(),
};
