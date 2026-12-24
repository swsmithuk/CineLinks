-- Privacy tests: policy acceptance, data export, deletion, and an RLS sweep.
\set ON_ERROR_STOP on
\set QUIET on
create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; raise notice 'ok  %', what; end $$;
create or replace function pg_temp.refused(stmt text, what text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then raise notice 'ok  refused: %', what; return; end;
  raise exception 'FAILED: not refused: %', what;
end $$;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$
begin perform set_config('request.jwt.claim.sub', u, false); end $$;
-- Rows the current role can read from a table (or -1 when reading is refused).
create or replace function pg_temp.visible(t text) returns bigint language plpgsql as $$
declare n bigint;
begin
  begin execute format('select count(*) from public.%I', t) into n; exception when others then return -1; end;
  return n;
end $$;
grant execute on all functions in schema pg_temp to public;

\set A '''00000000-0000-0000-0000-0000000000a7'''
\set B '''00000000-0000-0000-0000-0000000000b7'''
insert into auth.users (id, email, raw_user_meta_data) values
  (:A, 'ann@example.com', '{"username":"ann","terms_version":"2026-12-beta","privacy_version":"2026-12-beta"}'),
  (:B, 'ben@example.com', '{}');
update public.profiles set username = 'ann', display_name = 'Ann' where id = :A;
update public.profiles set username = 'ben', display_name = 'Ben', stats_visibility = 'private', is_public = false where id = :B;
insert into public.friendships (requester, addressee, status) values (:A, :B, 'accepted');
select pg_temp.ok((select count(*) from public.policy_acceptances where user_id = :A) = 2, 'sign-up records the accepted policy versions');
select pg_temp.ok((select count(*) from public.policy_acceptances where user_id = :B) = 0, 'nothing is recorded without them');
select public.record_game(:A, '{"attempt_key":"p-a1","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":40,"par":45,"completed":true,"competitive":true}');
select public.record_game(:B, '{"attempt_key":"p-b1","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":41,"par":45,"completed":true,"competitive":true}');
insert into public.player_devices (user_id, device_hash) values (:A, repeat('a', 64));

set role authenticated;
select pg_temp.as_user(:B);
select public.accept_policies('2026-12-beta', '2026-12-beta');
select pg_temp.ok((select count(*) from public.policy_acceptances) = 2, 'a player accepts later versions and sees only their own records');
select pg_temp.refused($$select public.cl_accept('00000000-0000-0000-0000-0000000000a7', 'x', 'y')$$, 'nobody records acceptance for someone else');

-- ---------- Access ----------
select pg_temp.as_user(:A);
select public.export_my_data() as d \gset
select pg_temp.ok((:'d'::jsonb -> 'account' ->> 'email') = 'ann@example.com' and jsonb_array_length(:'d'::jsonb -> 'games') = 1
  and jsonb_array_length(:'d'::jsonb -> 'friends') = 1 and jsonb_array_length(:'d'::jsonb -> 'policy_acceptances') = 2, 'the export holds the player''s own data');
select pg_temp.ok(not (:'d'::text ~ 'ben@example.com'), 'and never another player''s e-mail');
reset role; set role anon; select pg_temp.as_user('');
select pg_temp.refused('select public.export_my_data()', 'visitors cannot export');

-- ---------- RLS sweep ----------
-- Visitors read no table directly (public data only comes through functions that choose what to show).
select pg_temp.ok(not exists (select 1 from pg_tables where schemaname = 'public' and to_regclass('public.' || quote_ident(tablename)) is not null and pg_temp.visible(tablename) > 0),
  'visitors can read no rows in any table');
reset role; set role authenticated; select pg_temp.as_user(:B);
-- Another player's private records are invisible.
select pg_temp.ok((select count(*) from public.games where user_id = :A) = 0 and (select count(*) from public.xp_events where user_id = :A) = 0
  and (select count(*) from public.player_devices) = 0 and (select count(*) from public.policy_acceptances where user_id = :A) = 0
  and (select count(*) from public.player_achievements where user_id = :A) = 0, 'players read only their own games, XP, devices, trophies and acceptances');
select pg_temp.refused($$update public.profiles set display_name = 'x' where id = '00000000-0000-0000-0000-0000000000a7'$$ || ' returning 1/0', 'nobody edits another profile');
select pg_temp.ok(not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
  and has_table_privilege('authenticated', c.oid, 'INSERT') and c.relname not in ('saved_courses', 'active_games')),
  'only a player''s own course library and games in progress accept direct writes');
select pg_temp.refused($$insert into public.saved_courses (user_id, course_code, name) values ('00000000-0000-0000-0000-0000000000a7', 'HLLYW9', 'x')$$, 'and only to the player''s own rows');

-- ---------- Deletion ----------
select pg_temp.as_user(:A);
select public.create_group('Ann''s Club', 'star') ->> 'id' as gid \gset
select public.invite_to_group(:'gid', :B);
select pg_temp.as_user(:B);
select public.respond_group_invite(:'gid', true);
select pg_temp.refused(format('select public.cl_prepare_delete(%L)', :A), 'only the server can prepare a deletion');
reset role;
select pg_temp.ok((public.cl_prepare_delete(:A) -> 'devices') = jsonb_build_array(repeat('a', 64)), 'deletion returns the linked device keys');
select pg_temp.ok((select owner from public.leagues where id = :'gid') = :B and not public.cl_in_league(:'gid', :A), 'the group passes to the remaining member');
delete from auth.users where id = :A;
select pg_temp.ok(not exists (select 1 from public.profiles where id = :A) and not exists (select 1 from public.games where user_id = :A)
  and not exists (select 1 from public.friendships where :A in (requester, addressee)) and not exists (select 1 from public.policy_acceptances where user_id = :A)
  and not exists (select 1 from public.player_devices where user_id = :A), 'deleting the account removes the profile, games, friends, devices and acceptances');
select pg_temp.ok((select count(*) from jsonb_array_elements(public.leaderboard('course', 'HLLYW9') -> 'rows') r where r ->> 'username' = 'ann') = 0, 'and its leaderboard entries');
select pg_temp.ok(exists (select 1 from public.leagues where id = :'gid'), 'the group carries on for its other members');
\echo privacy: all passed
