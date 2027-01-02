// The functions of the database that a machine and the machines function ask without the website, and that take a key instead of a
// ticket. The backend passes them on. See the migration ask_the_database.
export const directPath = "/api/direct/";
export const directNames = ["report_setup", "watch_machines", "worker_beat", "worker_progress", "worker_stall"] as const;
type DirectName = (typeof directNames)[number];

// The key opens only the functions that take one, for one thread or for the machines function.
export type Direct = { url: string; key: string };

export const askDirect = ({ url, key }: Direct, name: DirectName, args: Record<string, unknown>, within: number) =>
  fetch(new URL(`${directPath}${name}`, url), {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(within),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ p_key: key, ...args }),
  });
