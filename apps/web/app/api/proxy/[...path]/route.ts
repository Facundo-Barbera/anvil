import { connection } from "@anvil/server/router/server";

export const maxDuration = 300;

async function handle(request: Request) {
  const connected = connection();
  if (!connected) return Response.json({ message: "anvil is not connected" }, { status: 503 });
  return connected.router.proxy(request);
}

// The proxy refuses all others itself, with a sentence that git and gh show.
export { handle as DELETE, handle as GET, handle as PATCH, handle as POST, handle as PUT };
