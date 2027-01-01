import { randomUUID } from "node:crypto";
import { z } from "zod";
import { OwnerError } from "@/lib/machines/owner";
import { connection } from "@anvil/server/router/server";
import { perform } from "@/lib/threads/requests";

// Where the browser puts the files of a message.
export const POST = (request: Request) =>
  perform(request, z.object({ count: z.int().positive() }), async (_, { count }) => {
    const store = connection()?.artifacts;
    if (!store) throw new OwnerError("Files are not connected yet.");
    return Promise.all(
      Array.from({ length: count }, async () => {
        const id = randomUUID();
        return { id, url: await store.uploadUrl(id) };
      }),
    );
  });
