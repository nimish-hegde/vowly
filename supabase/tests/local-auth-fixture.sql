-- Disposable local Postgres only. Supabase already supplies its own Auth schema.
create role anon nologin;
create role authenticated nologin;
create role supabase_auth_admin nologin;
create schema auth;
create table auth.users (
  id uuid primary key,
  email text not null unique,
  email_confirmed_at timestamptz,
  raw_app_meta_data jsonb not null
);
grant usage on schema auth to authenticated, anon;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
