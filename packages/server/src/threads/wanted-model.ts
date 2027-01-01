import { efforts, modelNames } from "@anvil/protocol";
import { z } from "zod";

// A page that was open before there was a choice names only the model, or nothing.
export const wantedModel = { model: z.enum(modelNames).optional(), effort: z.enum(efforts).optional(), fast: z.boolean().optional() };
