// How long threads go without progress, to choose when a thread counts as stuck. It only reads, a few threads at a time by
// primary key, and only prints numbers, because its log is public. It goes away once the limit is chosen.
import { E2E, pause, publish, sql, TEST_PEOPLE } from "./production.mjs";

const KNOWN = "thr_4e2fc30c86e14e77b80ae5bb3ee0f8a5";
const json = (text, variables) => JSON.parse(sql(`set statement_timeout = '20s'; ${text}`, variables) || "null");
const minutes = (ms) => (ms / 60_000).toFixed(1);

publish("Who hears", sql(`
  select 'people ' || count(*) || ', admins ' || count(*) filter (where is_admin) || ', tests ' || count(*) filter (where is_test) from public.people;
  select 'endpoints ' || count(*) || ', named delta ' || count(*) filter (where e.name = 'delta') || ', of the admin ' || count(*) filter (where p.is_admin)
    || ', bots with one ' || count(distinct e.bot_id) from public.webhook_endpoints e join public.clients c on c.id = e.bot_id join public.people p on p.user_id = c.owner_id;
  select 'threads of 7 days: admin ' || is_admin || ', with a bot ' || bot || ', whose bot has delta ' || delta || ', test ' || is_test || ': ' || count(*)
    from (select p.is_admin, t.bot_id is not null as bot, t.is_test,
        exists (select 1 from public.webhook_endpoints e where e.bot_id = t.bot_id and e.name = 'delta') as delta
      from public.threads t join public.people p on p.user_id = t.owner_id where t.created_at > now() - interval '7 days') k
    group by is_admin, bot, delta, is_test order by 1;
`));

const threads = json(`select json_agg(x) from (select t.id, t.is_test or e.email in ${TEST_PEOPLE} as test, t.state from public.threads t join public.people e on e.user_id = t.owner_id
  where t.created_at > now() - interval '7 days' and t.state <> 'queued' order by t.created_at desc limit 400) x;`, { e2e: E2E });
if (!threads.some(({ id }) => id === KNOWN)) threads.push({ id: KNOWN, test: false });

const LIMITS = [10, 15, 20, 30, 40, 45, 60, 90, 120];
const WAYS = ["any", "same", "sleep", "digits"];
const turns = [];
for (let at = 0; at < threads.length; at += 20) {
  const some = threads.slice(at, at + 20);
  const ids = `'{${some.map(({ id }) => id)}}'`;
  const found = json(`
    with parts as (
      select p.thread_id, p.state_version, p.seq, p.created_at, p.part ->> 'type' as type, p.part ->> 'toolName' as tool, p.part ->> 'state' as state,
        regexp_replace(coalesce(p.part ->> 'input', ''), '"description": "[^\\n]*"', '') as input
      from public.thread_parts p where p.thread_id = any (${ids}::text[])
    )
    select json_build_object(
      'parts', (select json_agg(json_build_array(thread_id, state_version, seq, extract(epoch from created_at) * 1000, type, tool, state, md5(input),
        md5(regexp_replace(input, '(sleep|timeout) +[0-9.]+[smh]?', '\\1', 'g')), case when tool = 'Bash' then md5(regexp_replace(input, '[0-9]+', '', 'g')) else md5(input) end)
        order by thread_id, state_version, seq) from parts),
      'calls', (select json_agg(json_build_array(c.thread_id, c.state_version, extract(epoch from c.ended_at) * 1000, c.total_ms, c.effort is null) order by c.ended_at)
        from public.model_calls c where c.thread_id = any (${ids}::text[]) and c.kind = 'call'),
      'changes', (select json_agg(json_build_array(h.thread_id, h.state_version, extract(epoch from h.created_at) * 1000, h.to_state) order by h.thread_id, h.state_version)
        from public.thread_history h where h.thread_id = any (${ids}::text[])));`);
  for (const thread of some) {
    const of = (list) => (list ?? []).filter(([id]) => id === thread.id);
    const [parts, calls, changes] = [of(found.parts), of(found.calls), of(found.changes)];
    for (const [version, own] of Map.groupBy(parts, ([, v]) => v)) {
      const from = Number(changes.find(([, v]) => v === version)?.[2] ?? own[0][3]);
      const next = changes.find(([, v]) => v > version);
      const end = Number(next?.[2] ?? Date.now());
      const asked = calls.filter(([, v]) => v === version).map(([, , ended, total, helper]) => ({ start: ended - total, ended: Number(ended), helper }));
      const turn = { thread, version, ms: end - from, to: next?.[3] ?? "open", ways: {}, tools: own.filter((p) => p[4] === "dynamic-tool").length };
      const events = [];
      own.forEach((part, index) => {
        const [, , , at0, type, tool] = part;
        const began = Number(at0);
        if (type !== "dynamic-tool") return events.push({ at: began, part });
        // When it ended is not stored: the next thing the agent did tells.
        const after = Math.min(...[own[index + 1]?.[3], asked.find(({ start, helper }) => !helper && start > began)?.start, end].filter(Boolean).map(Number));
        if (tool === "Agent" || tool === "Task") for (const call of asked) if (call.ended > began && call.ended < after) events.push({ at: call.ended, helper: true });
        events.push({ at: after, part });
      });
      events.sort((a, b) => a.at - b.at);
      WAYS.forEach((way, place) => {
        const seen = new Set();
        let looping = false;
        let last = from;
        const gaps = [];
        const step = (at2, tool) => { if (at2 > last) { gaps.push({ ms: at2 - last, tool }); last = at2; } };
        for (const { at: when, part, helper } of events) {
          if (helper || part[4] === "data-message") { step(when, "helper"); continue; }
          if (part[4] === "text") { if (!looping) step(when, "text"); continue; }
          const print = place ? `${part[5]}:${part[6 + place]}` : Symbol();
          looping = seen.has(print);
          seen.add(print);
          if (!looping) step(when, part[5]);
        }
        step(end, "end");
        turn.ways[way] = gaps;
      });
      turns.push(turn);
    }
  }
  await pause(300);
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
for (const [name, chosen] of [["real threads", turns.filter(({ thread }) => !thread.test)], ["test threads", turns.filter(({ thread }) => thread.test)]]) {
  const lines = [`${new Set(chosen.map(({ thread }) => thread.id)).size} threads, ${chosen.length} turns, over 30 min ${chosen.filter(({ ms }) => ms > 1_800_000).length}, over 60 min ${chosen.filter(({ ms }) => ms > 3_600_000).length}, over 120 min ${chosen.filter(({ ms }) => ms > 7_200_000).length}`];
  for (const way of WAYS) {
    const gaps = chosen.flatMap((turn) => turn.ways[way].map(({ ms }) => ms)).sort((a, b) => a - b);
    lines.push(`${way}: ${gaps.length} gaps, min p50 ${minutes(quantile(gaps, 0.5))} p90 ${minutes(quantile(gaps, 0.9))} p99 ${minutes(quantile(gaps, 0.99))} p99.9 ${minutes(quantile(gaps, 0.999))} max ${minutes(gaps.at(-1) ?? 0)}`);
    lines.push(`   gaps over ${LIMITS.map((limit) => `${limit}m: ${gaps.filter((ms) => ms > limit * 60_000).length} in ${chosen.filter((turn) => turn.ways[way].some(({ ms }) => ms > limit * 60_000)).length} turns`).join(", ")}`);
    const long = chosen.flatMap((turn) => turn.ways[way].map((gap) => ({ ...gap, turn }))).sort((a, b) => b.ms - a.ms).slice(0, 25);
    lines.push(`   longest: ${long.map(({ ms, tool, turn }) => `${minutes(ms)} until ${tool} in ${minutes(turn.ms)} (${turn.to})`).join("; ")}`);
  }
  publish(name, lines.join("\n"));
}
for (const turn of turns.filter(({ thread }) => thread.id === KNOWN)) {
  publish(`The known one, version ${turn.version}`, [`${minutes(turn.ms)} min, ${turn.tools} tools, then ${turn.to}`,
    ...WAYS.map((way) => `${way}: gaps over 5 min ${turn.ways[way].filter(({ ms }) => ms > 300_000).map(({ ms, tool }) => `${minutes(ms)} until ${tool}`).join("; ")}`)].join("\n"));
}
