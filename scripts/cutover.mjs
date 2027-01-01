// Calls the tools of bots at SITE as a bot of the e2e user that it deletes, and reads how one run goes. See
// .github/workflows/cutover.yml, with which it goes away.
import { askMcp, borrowBot, mcpAnswer, ORIGIN, query } from "./production.mjs";

const bot = await borrowBot("cutover");
const timed = async (what, ask) => {
  const from = performance.now();
  const response = await ask();
  const text = await response.text();
  console.log(`${what}: ${response.status} in ${Math.round(performance.now() - from)} ms${response.headers.get("x-vercel-id") ? " through Vercel" : ""}`);
  return text;
};
try {
  await timed("no token", () => askMcp("status", {}));
  const listed = await timed("tools/list", () =>
    fetch(`${ORIGIN}/api/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bot.token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );
  console.log(`tools: ${mcpAnswer(listed).result?.tools?.length}`);
  for (let i = 0; i < 5; i += 1) {
    const { result } = mcpAnswer(await timed("status", () => askMcp("status", {}, bot.token)));
    if (!result || result.isError) throw new Error("status failed");
  }
} finally {
  console.log(await bot.remove());
}
const [run, work] = await Promise.all([
  query("select state, updated_at, advance_error is not null, advance_failed_at from public.recipe_runs where id = 'run_37e77f299c38495c9bc1f791126c8006';"),
  query(`select 'open runs', state, count(*), max(updated_at)::text from public.recipe_runs where state in ('queued','running','waiting') group by 2
    union all select 'threads', state, count(*), max(updated_at)::text from public.threads where state in ('queued','running') group by 2
    union all select 'machines', state, count(*), max(seen_at)::text from public.machines where state in ('starting','running') group by 2
    union all select 'webhooks of the last hour', delivery, count(*), max(occurred_at)::text from public.webhook_outbox where occurred_at > now() - interval '1 hour' group by 2
    union all select 'queued, rehearses ' || coalesce(rehearsed_aws_error, 'nothing'), case when is_test then 'test' else 'real' end, count(*), min(created_at)::text from public.threads where state = 'queued' group by 1, 2
    union all select 'now', '', 0, now()::text;`),
]);
console.log(`run_37e7: ${run}\n${work}`);
