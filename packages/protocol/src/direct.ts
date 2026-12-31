// The functions of the database that a machine, the machines function and an open page ask without the website. See the
// migration ask_the_database.
export type Database = { url: string; apikey: string };

// The key opens only the functions that take one, for one thread or for the machines function.
export type Direct = Database & { key: string };

export const askDatabase = ({ url, apikey }: Database, name: string, args: Record<string, unknown>, within: number, session?: string) =>
  fetch(new URL(`/rest/v1/rpc/${name}`, url), {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(within),
    headers: { apikey, "content-type": "application/json", ...(session ? { authorization: `Bearer ${session}` } : {}) },
    body: JSON.stringify(args),
  });
