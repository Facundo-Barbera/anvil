-- Nothing asks the database with the session of a person any more: the server checks who it is, and says whose data it wants. So
-- what read the session goes, and with it the rules for who has one.
drop policy projects_owner on public.projects;
drop policy projects_in_reach on public.projects;
drop policy clients_owner on public.clients;
drop policy client_tokens_owner on public.client_tokens;
drop policy plans_owner on public.plans;
drop policy plans_in_reach on public.plans;
drop policy repository_write_grants_owner on public.repository_write_grants;

alter table public.projects alter column owner_id drop default;
alter table public.clients alter column owner_id drop default;

drop function public.me();
drop function public.look_as_me(boolean, boolean, text, integer, integer, text, text);
drop function public.news_as_me(timestamptz);
drop function public.machines_as_me(timestamptz, timestamptz, jsonb, jsonb);
drop function public.set_deliver_to_default(uuid, boolean);
drop function public.issue_client_token(uuid, text, text);
drop function public.revoke_client_token(uuid);
drop function public.revoke_named_token(uuid);
drop function public.grant_repository_write(uuid, uuid, timestamptz);
drop function public.revoke_repository_write(uuid);
drop function private.signed_in();
drop function private.passkey_within(interval);
drop function private.is_e2e();
drop function private.used_within(text, interval);
drop function private.person();

revoke all on all tables in schema public from anon, authenticated;
