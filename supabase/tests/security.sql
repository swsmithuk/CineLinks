-- Security and integrity tests for the migrations, as two players (A, B),
-- an anonymous visitor and the Worker (service_role). Any failure stops the run.
--   scripts/test-db.sh   (starts a throwaway PostgreSQL, applies shim + migrations, runs this)
\set ON_ERROR_STOP on
\set QUIET on
create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; raise notice 'ok  %', what; end $$;
-- Expect a statement to be refused (permission or RLS).
create or replace function pg_temp.refused(stmt text, what text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when insufficient_privilege or check_violation or others then raise notice 'ok  refused: %', what; return; end;
  raise exception 'FAILED: not refused: %', what;
end $$;
grant execute on all functions in schema pg_temp to public;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000000a', 'a@example.com', '{"full_name": "Ann Example"}'),
  ('00000000-0000-0000-0000-00000000000b', 'b@example.com', '{}');
select pg_temp.ok((select count(*) from public.profiles) = 2 and (select count(*) from public.player_progress) = 2, 'sign-up creates profile and progress');
select pg_temp.ok((select display_name from public.profiles where id = '00000000-0000-0000-0000-00000000000a') = 'Ann Example', 'display name from the sign-up');

-- ---------- Player A ----------
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.ok((select count(*) from public.profiles) = 1, 'A sees only their own profile');
update public.profiles set username = 'ann_x', country = 'GB', avatar = 'star' where id = auth.uid();
select pg_temp.ok((select username from public.profiles) = 'ann_x', 'A edits their own profile');
update public.profiles set username = 'stolen' where id = '00000000-0000-0000-0000-00000000000b';
reset role;
select pg_temp.ok((select username from public.profiles where id = '00000000-0000-0000-0000-00000000000b') is null, 'A cannot edit B');
set role authenticated;
select pg_temp.refused($$update public.profiles set created_at = now() - interval '9 years' where id = auth.uid()$$, 'A changes member-since');
select pg_temp.refused($$update public.profiles set username = 'Bad Name!' where id = auth.uid()$$, 'invalid username');
select pg_temp.refused($$update public.player_progress set xp = 999999$$, 'A sets own XP');
select pg_temp.refused($$insert into public.games (user_id, attempt_key, mode, hole_count, strokes, par, completed, verification, finished_at) values (auth.uid(), 'fake', 'quick', 1, 1, 6, true, 'server', now())$$, 'A inserts a game');
select pg_temp.refused($$insert into public.player_achievements (user_id, achievement, source) values (auth.uid(), 'grand_tour', 'server')$$, 'A grants an achievement');
select pg_temp.refused($$insert into public.daily_results (user_id, daily_number, strokes, par, completed, verification) values (auth.uid(), 5, 1, 6, true, 'server')$$, 'A writes a daily result');
select pg_temp.refused($$insert into public.xp_events (user_id, amount, reason, ref) values (auth.uid(), 500, 'x', 'y')$$, 'A writes XP');
select pg_temp.refused($$select public.record_game(auth.uid(), '{}'::jsonb)$$, 'A calls record_game');
select pg_temp.refused($$select public.import_local(auth.uid(), repeat('a', 64), '{}'::jsonb)$$, 'A calls import_local');
select pg_temp.refused($$select public.award_xp(auth.uid(), 100, 'x', 'y')$$, 'A calls award_xp');
select pg_temp.refused($$delete from public.profiles where id = auth.uid()$$, 'A deletes the profile row directly');
insert into public.saved_courses (user_id, course_code, name) values (auth.uid(), 'HLLYWD', 'The Hollywood Open');
select pg_temp.ok((select count(*) from public.saved_courses) = 1, 'A saves a course');
update public.saved_courses set favourite = true, plays = 2, role = 'played' where course_code = 'HLLYWD';
select pg_temp.ok((select favourite from public.saved_courses) , 'A favourites a course');
select pg_temp.refused($$insert into public.saved_courses (user_id, course_code, name) values ('00000000-0000-0000-0000-00000000000b', 'CLASSC', 'x')$$, 'A saves into B''s list');
insert into public.active_games (user_id, room_code, player_id, token, game) values (auth.uid(), 'ABCDE', 'p1', 't1', '{"mode":"nine"}');
select pg_temp.ok((select count(*) from public.active_games) = 1, 'A keeps a game in progress');
select pg_temp.refused($$insert into public.active_games (user_id, room_code, player_id, token) values ('00000000-0000-0000-0000-00000000000b', 'ABCDE', 'p', 't')$$, 'A writes into B''s games');

-- ---------- Player B ----------
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select pg_temp.ok((select count(*) from public.saved_courses) = 0, 'B cannot see A''s courses');
select pg_temp.ok((select count(*) from public.active_games) = 0, 'B cannot see A''s games or their seat tokens');
delete from public.active_games;
-- B can neither change nor remove A's library rows.
update public.saved_courses set favourite = false, name = 'hacked';
delete from public.saved_courses;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.ok((select count(*) from public.saved_courses where favourite and name <> 'hacked') = 1, 'A''s favourite survives B''s update and delete');
delete from public.saved_courses where course_code = 'HLLYWD';
select pg_temp.ok((select count(*) from public.saved_courses) = 0, 'A removes a course from the library');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select pg_temp.refused($$update public.profiles set username = 'ann_x' where id = auth.uid()$$, 'B takes A''s username');
update public.profiles set username = 'bob_y', is_public = false where id = auth.uid();

-- ---------- Visitor (not signed in) ----------
reset role;
set role anon;
reset request.jwt.claim.sub;
select pg_temp.refused($$select * from public.profiles$$, 'anon reads profiles');
select pg_temp.refused($$select * from public.games$$, 'anon reads games');
select pg_temp.ok((select count(*) from public.public_profiles()) = 1 and (select username from public.public_profiles()) = 'ann_x' and (select count(*) from public.public_profiles('ANN_X')) = 1, 'public profiles: only public players');
select pg_temp.ok(not exists (select 1 from information_schema.parameters where specific_name like 'public_profiles%' and parameter_name ilike '%mail%') and not exists (select 1 from pg_views where viewname = 'public_profiles'), 'public profiles never include e-mail');
select pg_temp.refused($$select public.record_game('00000000-0000-0000-0000-00000000000a', '{}'::jsonb)$$, 'anon calls record_game');

-- ---------- The Worker records results ----------
reset role;
set role service_role;
create temp table r (k text, v jsonb);
insert into r select 'daily', public.record_game('00000000-0000-0000-0000-00000000000a', '{
  "attempt_key": "room:AAAAA:1:1:p1", "mode": "daily", "daily_number": 22, "room_code": "AAAAA", "round": 1,
  "challenge_key": "X|Y|6", "difficulty": "medium", "timer_seconds": 0, "hole_count": 1, "strokes": 4, "par": 6,
  "completed": true, "players": 1, "finished_at": "2026-12-22T10:00:00Z",
  "holes": [{"hole_number": 1, "start_actor": "X", "target_actor": "Y", "par": 6, "strokes": 4, "status": "completed"}]}');
select pg_temp.ok((select (v ->> 'xp')::int from r where k = 'daily') = 10 + 25 + 15, 'daily eagle: 50 XP');
insert into r select 'repeat', public.record_game('00000000-0000-0000-0000-00000000000a', '{"attempt_key": "room:AAAAA:1:1:p1", "mode": "daily", "daily_number": 22, "hole_count": 1, "strokes": 1, "par": 6, "completed": true}');
select pg_temp.ok((select (v ->> 'duplicate')::boolean from r where k = 'repeat'), 'same attempt again: duplicate, ignored');
insert into r select 'second', public.record_game('00000000-0000-0000-0000-00000000000a', '{
  "attempt_key": "room:BBBBB:1:1:p1", "mode": "daily", "daily_number": 22, "hole_count": 1, "strokes": 2, "par": 6, "completed": true,
  "holes": [{"hole_number": 1, "start_actor": "X", "target_actor": "Y", "par": 6, "strokes": 2, "status": "completed"}]}');
select pg_temp.ok(not (select (v ->> 'daily_counted')::boolean from r where k = 'second'), 'a second Daily attempt doesn''t count');
select pg_temp.ok((select strokes from public.daily_results where user_id = '00000000-0000-0000-0000-00000000000a' and daily_number = 22) = 4, 'the first Daily result stands');
insert into r select 'next', public.record_game('00000000-0000-0000-0000-00000000000a', '{
  "attempt_key": "room:CCCCC:1:1:p1", "mode": "daily", "daily_number": 23, "hole_count": 1, "strokes": 6, "par": 6, "completed": true,
  "holes": [{"hole_number": 1, "start_actor": "Y", "target_actor": "Z", "par": 6, "strokes": 6, "status": "completed"}]}');
select pg_temp.ok((select daily_streak from public.player_progress where user_id = '00000000-0000-0000-0000-00000000000a') = 2, 'streak continues on the next day');
-- A golf round with an official course, a win and every hole at par or better.
insert into r select 'golf', public.record_game('00000000-0000-0000-0000-00000000000a', jsonb_build_object(
  'attempt_key', 'room:DDDDD:1:p1', 'mode', 'match', 'course_code', 'HLLYWD', 'official', true, 'hole_count', 9, 'strokes', 45, 'par', 50,
  'completed', true, 'players', 2, 'outcome', 'win',
  'holes', (select jsonb_agg(jsonb_build_object('hole_number', i, 'start_actor', 'S' || i, 'target_actor', 'T' || i, 'par', 6, 'strokes', 5, 'status', 'completed')) from generate_series(1, 9) i)));
select pg_temp.ok((select (v ->> 'xp')::int from r where k = 'golf') = 9 * 20 + 40 + 30 + 60, 'golf round XP: holes, round, win, official course');
select pg_temp.ok((select rounds = 1 and under_par_rounds = 1 and bogey_free_rounds = 1 and multiplayer_wins = 1 and official_courses = '{HLLYWD}'
  from public.player_progress where user_id = '00000000-0000-0000-0000-00000000000a'), 'round counters');
select pg_temp.ok((select count(*) from public.player_achievements where user_id = '00000000-0000-0000-0000-00000000000a' and achievement in ('first_links', 'birdie', 'eagle_eye', 'full_round', 'champion', 'under_par', 'bogey_free')) = 7, 'achievements granted once each');
select pg_temp.ok((select xp from public.player_progress where user_id = '00000000-0000-0000-0000-00000000000a') = (select sum(amount) from public.xp_events where user_id = '00000000-0000-0000-0000-00000000000a'), 'XP equals the ledger');

-- ---------- Importing device progress ----------
insert into r select 'imp1', public.import_local('00000000-0000-0000-0000-00000000000b', repeat('1', 64),
  '{"stats": {"completed": 30, "birdies": 4, "eagles": 1, "aces": 0, "rounds": 2, "wins": 1, "dailies": 3},
    "daily": {"maxStreak": 3, "results": {"20": {"strokes": 5, "par": 6, "completed": true}, "21": {"strokes": 7, "par": 6, "completed": true}}},
    "achievements": ["first_links", "birdie", "not_a_real_one"]}');
select pg_temp.ok((select (v ->> 'xp')::int from r where k = 'imp1') = 300 + 40 + 25 + 80 + 30 + 45, 'import XP recomputed from counters');
insert into r select 'imp2', public.import_local('00000000-0000-0000-0000-00000000000b', repeat('1', 64), '{"stats": {"completed": 99}}');
select pg_temp.ok((select (v ->> 'duplicate')::boolean from r where k = 'imp2'), 'the same device imports once');
insert into r select 'imp3', public.import_local('00000000-0000-0000-0000-00000000000b', repeat('2', 64), '{"stats": {"completed": 20000, "aces": 20000, "wins": 99999}}');
select pg_temp.ok((select imported_xp from public.player_progress where user_id = '00000000-0000-0000-0000-00000000000b') = 10000, 'imports are capped at 10,000 XP per account');
select pg_temp.ok((select count(*) from public.player_achievements where user_id = '00000000-0000-0000-0000-00000000000b') = 2
  and not exists (select 1 from public.player_achievements where achievement = 'not_a_real_one'), 'imported achievements: known ones only, marked imported');
select pg_temp.ok((select count(*) from public.daily_results where user_id = '00000000-0000-0000-0000-00000000000b' and verification = 'imported') = 2, 'imported Daily history kept as imported');
reset role;

-- ---------- Leaderboards ----------
set role anon;
select pg_temp.ok((select count(*) from public.daily_leaderboard(22)) = 1, 'Daily leaderboard: validated results of public players');
select pg_temp.ok((select count(*) from public.daily_leaderboard(21)) = 0, 'imported results never on leaderboards');
reset role;
-- B goes public: B's imported Daily still doesn't appear.
update public.profiles set is_public = true where id = '00000000-0000-0000-0000-00000000000b';
select pg_temp.ok((select count(*) from public.daily_leaderboard(21)) = 0, 'imported results never on leaderboards (public player)');

-- ---------- Account deletion ----------
delete from auth.users where id = '00000000-0000-0000-0000-00000000000a';
select pg_temp.ok(not exists (select 1 from public.games where user_id = '00000000-0000-0000-0000-00000000000a')
  and not exists (select 1 from public.profiles where id = '00000000-0000-0000-0000-00000000000a'), 'deleting an account removes all its data');
\echo 'All database security tests passed'
