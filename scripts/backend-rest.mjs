// What the database did by itself lately: the looks of pg_cron, the calls it made to AWS, and what is due now. Only numbers.
import { publish, sql } from "./production.mjs";

const MINUTES = Number(process.env.MINUTES ?? 30);
const since = `clock_timestamp() - make_interval(mins => ${MINUTES})`;
publish(
  `The last ${MINUTES} minutes in the database`,
  sql(`
    select 'now ' || to_char(clock_timestamp() at time zone 'UTC', 'HH24:MI:SS');
    select 'looks of ' || j.jobname || ': ' || count(*) || ', not succeeded ' || count(*) filter (where d.status <> 'succeeded')
      || ', longest ' || round(max(extract(epoch from d.end_time - d.start_time) * 1000)) || ' ms'
      from cron.job j left join cron.job_run_details d on d.jobid = j.jobid and d.start_time > ${since} and d.status <> 'running' group by j.jobname order by 1;
    select 'calls to AWS: ' || count(*) || ', answers ' || coalesce(string_agg(distinct coalesce(status_code::text, error_msg), ', '), 'none')
      || ', at ' || coalesce(string_agg(to_char(created at time zone 'UTC', 'HH24:MI'), ' ' order by created), '-') from net._http_response where created > ${since};
    select 'due now: aws ' || private.aws_is_due() || ', work ' || private.work_is_due() || ', address stored ' || (select url is not null from private.waking);
    select 'working: threads ' || (select count(*) from public.threads where state in ('queued', 'running')) || ', machines on '
      || (select count(*) from public.machines where state in ('starting', 'running', 'stopping')) || ', machines off ' || (select count(*) from public.machines where state = 'stopped')
      || ', flows ' || (select coalesce(string_agg(state || ' ' || n, ', '), 'none') from (select state, count(*) n from public.recipe_runs where state in ('queued', 'running', 'waiting') group by 1) f);
    select 'why: event waits ' || (select count(*) from private.event_waits()) || ', landings ' || (select count(*) from private.landings_due()) || ', access ' || (select count(*) from private.access_due())
      || ', webhooks ' || (select count(*) from public.webhook_outbox where delivery = 'pending') || ', notices ' || (select count(*) from public.notices where kind in ('long_task', 'save_failed') and emailed_at is null and recipient is null and created_at > clock_timestamp() - interval '23 hours')
      || ', people looking ' || (select count(*) from public.people where looked_at > clock_timestamp() - interval '2 minutes');
    select 'GitHub was heard: ' || coalesce(string_agg(event || ' ' || to_char(heard_at at time zone 'UTC', 'HH24:MI'), ', ' order by event), 'never') from public.github_webhooks where heard_at > clock_timestamp() - interval '1 day';
  `),
);
