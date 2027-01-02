#!/bin/bash
# Starts an empty Postgres in a container with this name and port, and gives it every migration. Only for checks.
# The earlier migrations are from before RDS, and expect roles, a schema for the sign-in and two extensions that are gone since. They
# get stand-ins, which go again at the end.
set -euo pipefail
name=$1 port=$2
cd "$(dirname "$0")/.."
docker run --detach --rm --name "$name" --env POSTGRES_PASSWORD=postgres --publish "127.0.0.1:$port:5432" postgres:17 > /dev/null
docker exec "$name" bash -c '
  cd /usr/share/postgresql/17/extension
  for one in pg_cron pg_net; do echo "default_version = 1" > $one.control; done
  echo "create schema cron; create table cron.job_run_details (end_time timestamptz);
    create function cron.schedule(text, text, text) returns bigint language sql as \$\$ select 1::bigint \$\$;
    create function cron.unschedule(text) returns boolean language sql as \$\$ select true \$\$;" > pg_cron--1.sql
  echo > pg_net--1.sql
  until pg_isready --quiet --host 127.0.0.1; do sleep 0.2; done'
export PGHOST=127.0.0.1 PGPORT=$port PGUSER=postgres PGPASSWORD=postgres PGDATABASE=postgres
psql -X -q -v ON_ERROR_STOP=1 <<'SQL'
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key, instance_id uuid, aud text, role text, email text, encrypted_password text, email_confirmed_at timestamptz, is_sso_user boolean not null default false,
  raw_app_meta_data jsonb, raw_user_meta_data jsonb, created_at timestamptz, updated_at timestamptz,
  confirmation_token text, recovery_token text, email_change text, email_change_token_new text);
create table auth.identities (id uuid, user_id uuid, provider text, provider_id text, identity_data jsonb, created_at timestamptz, updated_at timestamptz, last_sign_in_at timestamptz);
create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
create schema migrations;
create table migrations.applied (version text primary key, name text);
SQL
bash scripts/migrate.sh
psql -X -q -v ON_ERROR_STOP=1 -c 'set client_min_messages = warning' -c 'drop extension pg_cron, pg_net' -c 'drop schema auth cascade'
