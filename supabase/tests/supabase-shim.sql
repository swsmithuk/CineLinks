-- Local stand-in for the parts of Supabase the migrations rely on, so the
-- migrations and their security can be tested in plain PostgreSQL:
-- roles anon / authenticated / service_role, auth.users and auth.uid().
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
-- email_confirmed_at: confirmed unless a test says otherwise.
create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, raw_user_meta_data jsonb default '{}', email_confirmed_at timestamptz default now());
-- As on Supabase: the user id from the request's JWT (PostgREST sets request.jwt.claims; tests may set request.jwt.claim.sub).
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
-- Supabase grants new public objects to its API roles by default.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
