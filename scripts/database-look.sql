\pset footer off
select relname, pg_size_pretty(pg_relation_size(relid)) heap, pg_size_pretty(pg_indexes_size(relid)) idx, pg_size_pretty(pg_total_relation_size(relid) - pg_relation_size(relid) - pg_indexes_size(relid)) toast, n_live_tup, n_dead_tup from pg_stat_user_tables where schemaname in ('public', 'private', 'net', 'cron') order by pg_relation_size(relid) desc limit 16;
select key, round(avg(size)) avg, max(size) max from public.threads t, lateral (select j.key, pg_column_size(j.value) size from jsonb_each(to_jsonb(t)) j) x group by 1 order by 2 desc limit 14;
select u.email = 'e2e@anvil.bixku.dev' e2e, count(*), count(*) filter (where settled_at is null) unsettled, sum(pg_column_size(t.*)) bytes from public.threads t join auth.users u on u.id = t.owner_id group by 1;
select state, count(*) from public.machines group by 1;
\set owner '(select owner_id from public.threads t join auth.users u on u.id = owner_id where u.email not like ''e2e%'' group by 1 order by count(*) desc limit 1)'
select :owner as owner \gset
\set QUIET on
\o /dev/null
select public.threads_mark(:'owner', false);
\o
explain (analyze, buffers, costs off) select public.threads_mark(:'owner', false);
explain (analyze, buffers, costs off) select public.runs_mark(:'owner', false);
explain (analyze, buffers, costs off) select public.look(:'owner', true, false, false);
explain (analyze, buffers, costs off) select private.wake_if_due();
explain (analyze, buffers, costs off) select private.aws_is_due();
explain (analyze, buffers, costs off) select private.work_is_due();
explain (analyze, buffers, costs off) select public.settle_by_rules();
begin; explain (analyze, buffers, costs off) select public.fail_lost_turns(interval '10 minutes'); rollback;
explain (analyze, buffers, costs off, verbose off) select pg_catalog.sum(pg_catalog.hash_record_extended(row(t.id, t.state_version, t.updated_at, t.title), 0)) from public.threads t where t.owner_id = :'owner';
explain (analyze, buffers, costs off) select count(public.place(t)) from public.threads t where t.owner_id = :'owner';
explain (analyze, buffers, costs off) select count(public.waits_for_room(t)) from public.threads t where t.owner_id = :'owner';
explain (analyze, buffers, costs off) select count(public.waits_for_claude(t)) from public.threads t where t.owner_id = :'owner';
create temp table before as select * from extensions.pg_stat_statements;
select pg_sleep(60);
select calls, hit, hit / calls per_call, ms, q from (select a.calls - coalesce(b.calls, 0) calls, a.shared_blks_hit - coalesce(b.shared_blks_hit, 0) hit, round((a.total_exec_time - coalesce(b.total_exec_time, 0))::numeric) ms, left(coalesce(substring(a.query from '"public"\."[a-z_]+"\("?'), regexp_replace(a.query, '\s+', ' ', 'g')), 70) q from extensions.pg_stat_statements a left join before b using (userid, dbid, queryid, toplevel) where a.calls > coalesce(b.calls, 0)) s order by hit desc limit 25;
