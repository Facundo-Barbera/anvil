import { z } from "zod";
import { discard } from "../actions.js";
import { recipe } from "../tools.js";

export const tidy = recipe({
  name: "tidy",
  version: 1,
  title: "Delete old branches",
  description: "Deletes branches that anvil made and nobody needs any more, which also closes their pull requests.",
  asked: ({ branches }) => `Delete ${branches.join(", ")}`,
  steps: [{ names: { "tidy/discard": "Delete the branches" } }],
  input: z.strictObject({
    branches: z
      .array(z.string().regex(/^anvil(-[a-z]+)?\/./, { error: "only branches under anvil/ or anvil-*/" }))
      .min(1)
      .meta({ title: "Branch to delete", description: "Only branches under anvil/ or anvil-*/", example: "anvil/thr_..." }),
  }),
  jobs: {
    tidy: {
      permissions: { github: ["contents:write"] },
      run: ({ input, step }) => discard({ step }, { branches: input.branches }),
    },
  },
});
