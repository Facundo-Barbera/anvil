import "server-only";
import { connection } from "../router/server";

const ASK_AGAIN_MS = 60_000;

let client: { until: number; id: Promise<string | null> } | undefined;

// Null while the client secret is not in AWS, or when AWS does not answer. The page of sign-in is then as without GitHub.
export function gitHubClient() {
  if (client && client.until > Date.now()) return client.id;
  const id = (async () => (await connection()?.repositories?.signInClient())?.clientId ?? null)().catch((error) => {
    console.error("The sign-in with GitHub could not be looked up", error instanceof Error ? error.message : "unknown");
    return null;
  });
  client = { until: Date.now() + ASK_AGAIN_MS, id };
  return id;
}
