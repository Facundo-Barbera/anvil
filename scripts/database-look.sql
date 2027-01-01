\pset footer off
select c.name bot, p.is_admin, u.email like 'e2e%' test, e.name endpoint, split_part(e.url, '/', 3) host, e.routine_key_sealed is not null auth, (select max(o.settled_at) from public.webhook_outbox o where o.endpoint_id = e.id and o.delivery = 'delivered') last_ok from public.webhook_endpoints e join public.clients c on c.id = e.bot_id join auth.users u on u.id = c.owner_id left join public.people p on p.user_id = c.owner_id;
\d public.webhook_outbox
\d public.webhook_endpoints
explain (analyze, buffers, costs off) select public.settle_by_rules();
