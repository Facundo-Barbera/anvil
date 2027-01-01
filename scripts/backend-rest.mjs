// What is due in the database now. Only numbers.
import { publish, sql } from "./production.mjs";

publish(
  "What the database has to do",
  sql(`
    select 'now ' || to_char(clock_timestamp() at time zone 'UTC', 'HH24:MI:SS');
    select 'due now: aws ' || private.aws_is_due() || ', work ' || private.work_is_due();
    select 'working: threads ' || (select count(*) from public.threads where state in ('queued', 'running')) || ', machines on '
      || (select count(*) from public.machines where state in ('starting', 'running', 'stopping')) || ', machines off ' || (select count(*) from public.machines where state = 'stopped')
      || ', flows ' || (select coalesce(string_agg(state || ' ' || n, ', '), 'none') from (select state, count(*) n from public.recipe_runs where state in ('queued', 'running', 'waiting') group by 1) f);
    select 'why: event waits ' || (select count(*) from private.event_waits()) || ', landings ' || (select count(*) from private.landings_due()) || ', access ' || (select count(*) from private.access_due())
      || ', webhooks ' || (select count(*) from public.webhook_outbox where delivery = 'pending') || ', notices ' || (select count(*) from public.notices where kind in ('long_task', 'save_failed') and emailed_at is null and recipient is null and created_at > clock_timestamp() - interval '23 hours')
      || ', people looking ' || (select count(*) from public.people where looked_at > clock_timestamp() - interval '2 minutes');
    select 'GitHub was heard: ' || coalesce(string_agg(event || ' ' || to_char(heard_at at time zone 'UTC', 'HH24:MI'), ', ' order by event), 'never') from public.github_webhooks where heard_at > clock_timestamp() - interval '1 day';
  `),
);
