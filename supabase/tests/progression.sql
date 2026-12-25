-- Progression tests: Player Points (participation, performance, loyalty, caps, deductions, poor form),
-- levels and notifications, the 6° Handicap, Tour bonuses, backfill idempotency and access rules.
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
-- Record a game as the Worker does, then let the commit-time progression trigger run.
create or replace function pg_temp.play(u uuid, k text, g jsonb) returns void language plpgsql as $$
begin
  perform public.record_game(u, g || jsonb_build_object('attempt_key', k));
  set constraints all immediate;
  set constraints all deferred;
end $$;
create or replace function pg_temp.course(code text, holes integer, strokes integer, par integer, timer integer default 180,
  official boolean default true, competitive boolean default true, version text default null, at timestamptz default now(), room text default null) returns jsonb
language sql as $$
  select jsonb_build_object('mode', 'course', 'course_code', code, 'course_version', coalesce(version, code || '@1'), 'official', official,
    'timer_seconds', timer, 'hole_count', holes, 'strokes', strokes, 'par', par, 'completed', true, 'competitive', competitive,
    'finished_at', at, 'room_code', coalesce(room, upper('R' || substr(md5(random()::text), 1, 4))))
$$;
create or replace function pg_temp.daily(n integer, strokes integer, par integer, at timestamptz default now()) returns jsonb language sql as $$
  select jsonb_build_object('mode', 'daily', 'daily_number', n, 'hole_count', 1, 'strokes', strokes, 'par', par, 'completed', true,
    'competitive', true, 'finished_at', at, 'challenge_key', 'a|b|' || par)
$$;
create or replace function pg_temp.pp(u uuid) returns integer language sql as $$ select coalesce((select balance from public.pp_state where user_id = u), 0) $$;
create or replace function pg_temp.got(u uuid, r text) returns integer language sql as $$ select coalesce(sum(amount), 0)::integer from public.pp_events where user_id = u and reason = r $$;
grant execute on all functions in schema pg_temp to public;

\set A '''00000000-0000-0000-0000-00000000c0a1'''
\set B '''00000000-0000-0000-0000-00000000c0b1'''
\set C '''00000000-0000-0000-0000-00000000c0c1'''
\set D '''00000000-0000-0000-0000-00000000c0d1'''
\set E '''00000000-0000-0000-0000-00000000c0e1'''
\set F '''00000000-0000-0000-0000-00000000c0f1'''
\set H '''00000000-0000-0000-0000-00000000c011'''
insert into auth.users (id, email) values (:A, 'pa@example.com'), (:B, 'pb@example.com'), (:C, 'pc@example.com'), (:D, 'pd@example.com'),
  (:E, 'pe@example.com'), (:F, 'pf@example.com'), (:H, 'ph@example.com');
update public.profiles set username = 'p' || substr(id::text, 33), display_name = 'P', is_public = true, stats_visibility = 'public'
 where id in (:A, :B, :C, :D, :E, :F, :H);

-- ---------- Participation and performance ----------
select pg_temp.play(:A, 'a-d20', pg_temp.daily(20, 4, 4));
select pg_temp.ok(pg_temp.pp(:A) = 20 and pg_temp.got(:A, 'daily') = 15 and pg_temp.got(:A, 'at_par') = 5, 'Daily: +15, finishing at par +5');
select pg_temp.play(:A, 'a-d20', pg_temp.daily(20, 4, 4));
select pg_temp.ok(pg_temp.pp(:A) = 20 and (select count(*) = 2 from public.pp_events where user_id = :A), 'a repeated submission changes nothing');
select pg_temp.play(:B, 'b-d20', pg_temp.daily(20, 2, 4));
select pg_temp.ok(pg_temp.got(:B, 'under_par') = 10 and pg_temp.got(:B, 'under_per_hole') = 0, 'a one-hole Daily under par: +10 (the stroke-a-hole tier is for longer rounds)');
select pg_temp.play(:A, 'a-d20b', pg_temp.daily(20, 2, 4) - 'daily_number' || '{"competitive": false}');
select pg_temp.ok(pg_temp.pp(:A) = 20, 'a reopened (practice) Daily earns no PP');
select pg_temp.play(:A, 'a-o1', pg_temp.course('RHWAB9', 9, 40, 45));
select pg_temp.ok(pg_temp.got(:A, 'official9') = 35 and pg_temp.got(:A, 'under_par') = 10 and pg_temp.pp(:A) = 65
  and (select level = 2 and highest_level = 2 from public.pp_state where user_id = :A), 'official 9-hole: +35, under par +10; promoted to Level 2');
select pg_temp.ok(exists (select 1 from public.notifications where user_id = :A and kind = 'pp_level' and ref = 'up:2'), 'promotion notification');
select pg_temp.play(:A, 'a-o2', pg_temp.course('RHWAB9', 9, 38, 45));
select pg_temp.ok(pg_temp.got(:A, 'official9') = 35 and pg_temp.got(:A, 'personal_best') = 10 and pg_temp.pp(:A) = 75,
  'the same course version again: no participation or par bonus, but a genuine personal best +10');
select pg_temp.play(:A, 'a-o3', pg_temp.course('RHWAB9', 9, 38, 45));
select pg_temp.ok(pg_temp.pp(:A) = 75, 'equalling a best is not a new personal best');
select pg_temp.play(:A, 'a-u1', pg_temp.course('UHWAB9', 9, 30, 45, 0));
select pg_temp.ok(pg_temp.pp(:A) = 75, 'untimed Casual rounds earn no PP');
select pg_temp.play(:A, 'a-own', pg_temp.course('MYCRS1', 9, 30, 45, 180, false));
select pg_temp.ok(pg_temp.pp(:A) = 75, 'player-made courses earn no PP');
select pg_temp.play(:A, 'a-w1', pg_temp.course('WEEKAB', 9, 27, 45, 0));
select pg_temp.ok(pg_temp.got(:A, 'weekly') = 45 and pg_temp.got(:A, 'under_per_hole') = 20 and pg_temp.pp(:A) = 140,
  'Weekly: +45; a stroke a hole under par +20 (only the best par bonus)');
insert into public.tour_events (code, edition, championship, name, tier, major, year, holes, par, timer, starts_at, ends_at) values
  ('TQMJZ8', 'TQMJZ8', 'x', 'Test Major', 1, 'academy', 2026, 18, 90, 180, now() - interval '1 day', now() + interval '1 day'),
  ('TQEVZ8', 'TQEVZ8', 'x', 'Test Event', 2, null, 2026, 18, 90, 180, now() - interval '1 day', now() + interval '1 day');
select pg_temp.play(:A, 'a-t1', pg_temp.course('TQMJZ8', 18, 95, 90));
select pg_temp.ok(pg_temp.got(:A, 'major') = 100 and pg_temp.pp(:A) = 240, 'a Major round: +100 (no par bonus over par)');

-- Friend's challenges: from someone else only.
insert into public.challenges (from_user, to_user, kind, payload, expires_at) values
  (:B, :A, 'quick', '{"key": "x|y|4"}', now() + interval '1 day'), (:A, :B, 'quick', '{"key": "z|w|4"}', now() + interval '1 day');
select pg_temp.play(:A, 'a-f1', '{"mode": "quick", "hole_count": 1, "strokes": 5, "par": 4, "completed": true, "challenge_key": "x|y|4"}');
select pg_temp.play(:A, 'a-f2', '{"mode": "quick", "hole_count": 1, "strokes": 5, "par": 4, "completed": true, "challenge_key": "z|w|4"}');
select pg_temp.ok(pg_temp.got(:A, 'friend') = 10 and (select count(*) = 1 from public.pp_events where user_id = :A and reason = 'friend'),
  'a friend''s challenge +10; a self-created challenge nothing');

-- ---------- Weekly cap and loyalty ----------
select pg_temp.play(:C, 'c-' || i, pg_temp.course('RCAP' || i || '8', 18, 90, 90, 180, true, true, 'RCAP' || i || '@1')) from generate_series(1, 6) i;
select pg_temp.ok((select sum(amount) = 350 from public.pp_events where user_id = :C and week = public.cl_week() and kind in ('participation', 'performance'))
  and exists (select 1 from public.pp_events where user_id = :C and amount < requested and note = 'Weekly limit reached'), 'ordinary earnings stop at 350 a week');
select pg_temp.play(:C, 'c-d' || n, pg_temp.daily(n, 5, 4)) from generate_series(1, 7) n;
select pg_temp.ok(pg_temp.got(:C, 'daily') = 0 and pg_temp.got(:C, 'streak') = 25 and pg_temp.pp(:C) = 375,
  'a 7-day streak +25 even past the weekly limit');
select pg_temp.ok(exists (select 1 from public.notifications where user_id = :C and kind = 'pp_bonus' and ref = 'streak:7:25'), 'streak milestone notification');
select pg_temp.play(:C, 'c-d' || n, pg_temp.daily(n, 5, 4)) from generate_series(9, 15) n;
select pg_temp.ok((select count(*) = 1 from public.pp_events where user_id = :C and reason = 'streak'), 'each streak milestone is awarded once per player');

-- ---------- Sustained poor form, and recovery ----------
select pg_temp.play(:D, 'd-' || i, pg_temp.course('RPF' || i || 'A9', 9, 54, 45, 180, true, true, 'RPF' || i || '@1', now() + i * interval '1 minute')) from generate_series(1, 4) i;
select pg_temp.ok(pg_temp.got(:D, 'official9') = 105 and pg_temp.got(:D, 'poor_form') = -5 and pg_temp.pp(:D) = 100,
  'three rounds a stroke a hole over par: the fourth costs 5 PP instead of participation');
select pg_temp.play(:D, 'd-5', pg_temp.course('RPF5A9', 9, 45, 45, 180, true, true, 'RPF5@1', now() + interval '10 minutes'));
select pg_temp.ok(pg_temp.got(:D, 'official9') = 140 and pg_temp.pp(:D) = 140, 'a better round brings participation back');

-- ---------- Deductions, demotion and grace ----------
update public.progression_config set settings = jsonb_set(settings, '{deductions,start_week}', '-2');
update public.profiles set created_at = '2026-01-01' where id in (:E, :F);
select public.cl_pp_add(:E, 'participation', 'test', 'seed', 130, null, '2026-11-01', false);
update public.pp_state set settled_week = -3 where user_id = :E;
-- Week 0 (14 to 20 December): three Dailies, no Weekly; weeks -2 and -1: nothing.
select pg_temp.play(:E, 'e-d' || n, pg_temp.daily(n, 4, 4, '2026-12-15 12:00+00')) from generate_series(14, 16) n;
update public.pp_events set amount = 0, requested = 0 where user_id = :E and reason in ('daily', 'at_par'); -- isolate the deductions
update public.pp_state set balance = 130, level = 3, highest_level = 3, settled_week = -3 where user_id = :E;
select public.cl_pp_settle(:E);
select pg_temp.ok(pg_temp.got(:E, 'inactive') = -85 and (select string_agg(amount::text, ',' order by id) = '-35,-50' from public.pp_events where user_id = :E and reason = 'inactive'),
  'inactivity: -35, then -50 the next week');
select pg_temp.ok(pg_temp.got(:E, 'daily_mid') = -5 and pg_temp.got(:E, 'missed_weekly') = -10 and pg_temp.pp(:E) = 30,
  '3 of 7 Dailies -5 and a missed Weekly -10 in an active week');
select pg_temp.ok((select level = 1 and highest_level = 3 from public.pp_state where user_id = :E), 'levels can be lost; the highest career level stays');
select pg_temp.ok(exists (select 1 from public.notifications where user_id = :E and kind = 'pp_level' and ref = 'down:2')
  and exists (select 1 from public.notifications where user_id = :E and kind = 'pp_level' and ref = 'down:1')
  and (select count(*) = 1 from public.notifications where user_id = :E and kind = 'pp_warn'), 'demotion and one approaching-demotion notice');
update public.pp_state set settled_week = -3 where user_id = :E;
select public.cl_pp_settle(:E);
select pg_temp.ok(pg_temp.pp(:E) = 30 and (select count(*) = 4 from public.pp_events where user_id = :E and kind = 'deduction'), 'settling again deducts nothing twice');
-- F: new player (inside the grace period) and the zero floor.
select public.cl_pp_add(:F, 'participation', 'test', 'seed', 10, null, now(), false);
update public.pp_state set settled_week = -3 where user_id = :F;
update public.profiles set created_at = now() - interval '2 days' where id = :F;
select public.cl_pp_settle(:F);
select pg_temp.ok(pg_temp.pp(:F) = 10, 'no deductions during a new player''s first seven days');
update public.profiles set created_at = '2026-01-01' where id = :F;
update public.pp_state set settled_week = -3 where user_id = :F;
select public.cl_pp_settle(:F);
select pg_temp.ok(pg_temp.pp(:F) = 0 and exists (select 1 from public.pp_events where user_id = :F and amount > requested), 'PP never falls below zero');
update public.progression_config set settings = jsonb_set(settings, '{deductions,start_week}', to_jsonb(public.cl_week() + 1));

-- ---------- The 6° Handicap ----------
-- 9-hole rounds count double: +1, +2, 0, +3 → 2, 4, 0, 6; not established until five rounds.
select pg_temp.play(:H, 'h-' || i, pg_temp.course('RHC' || i || 'A9', 9, 45 + d, 45, 180, true, true, 'RHC' || i || '@1', now() - (10 - i) * interval '1 day'))
  from (values (1, 1), (2, 2), (3, 0), (4, 3)) v(i, d);
select pg_temp.ok((select value is null from public.cl_hcp_calc(:H)) and not exists (select 1 from public.handicap_history where user_id = :H), 'no handicap before five rounds');
select pg_temp.play(:H, 'h-5', pg_temp.course('RHC5A8', 18, 89, 90, 180, true, true, 'RHC5@1', now() - interval '5 days'));
select pg_temp.ok((select value = -0.5 and provisional and rounds = 5 from public.cl_hcp_calc(:H)), 'provisional from five rounds: best 40% (2 of 5): (-1 + 0) / 2');
select pg_temp.play(:H, 'h-6', pg_temp.course('RHC1A9', 9, 30, 45, 180, true, true, 'RHC1@1', now() - interval '4 days'));
select pg_temp.ok((select rounds = 5 from public.cl_hcp_calc(:H)), 'a repeat on the same course version never counts');
select pg_temp.play(:H, 'h-7', pg_temp.course('RHC7A9', 9, 42, 45, 180, true, true, 'RHC7@1', now() - interval '3 days'));
select pg_temp.ok((select value = -3.5 and rounds = 6 from public.cl_hcp_calc(:H)) and (select count(*) = 2 from public.handicap_history where user_id = :H)
  and exists (select 1 from public.notifications where user_id = :H and kind = 'hcp_best'), 'a better round improves it; career best noticed');
select pg_temp.play(:H, 'h-8', pg_temp.course('UHC8A9', 9, 30, 45, 0, true, true, 'UHC8@1'));
select pg_temp.ok((select rounds = 6 from public.cl_hcp_calc(:H)), 'untimed rounds never count');
select pg_temp.ok((select (j ->> 'value')::numeric = -3.5 and (j ->> 'best')::numeric = -3.5 and not (j ->> 'inactive')::boolean
  and jsonb_array_length(j -> 'history') = 2 from public.cl_hcp_json(:H, true) j), 'handicap summary with history and career best');
update public.games set finished_at = finished_at - interval '40 days' where user_id = :H;
select pg_temp.ok((select (j ->> 'inactive')::boolean and (j ->> 'value')::numeric = -3.5 from public.cl_hcp_json(:H) j), 'inactive after 30 days, value kept');
-- Twenty rounds: best 8.
select pg_temp.play(:B, 'b-' || i, pg_temp.course('RB' || lpad(i::text, 2, '0') || 'A8', 18, 90 + i, 90, 180, true, true, 'RB' || i || '@1', now() - (30 - i) * interval '1 day'))
  from generate_series(1, 22) i;
select pg_temp.ok((select value = 6.5 and not provisional and rounds = 20 from public.cl_hcp_calc(:B)), 'established: best 8 of the latest 20 (rounds 3 to 10: 6.5 + 1)');

-- ---------- Tour bonuses once results are final ----------
insert into public.tour_events (code, edition, championship, name, tier, major, year, holes, par, timer, starts_at, ends_at)
select 'TQMA' || chr(64 + m) || '9', 'x', 'x', 'M', 1, mj, 2025, 9, 45, 180, '2025-01-01', '2025-01-10' from (values (1, 'academy'), (2, 'hollywood'), (3, 'british'), (4, 'legends')) v(m, mj);
insert into public.tour_events (code, edition, championship, name, tier, major, year, holes, par, timer, starts_at, ends_at)
values ('TQEVA9', 'x', 'x', 'E', 2, null, 2025, 9, 45, 180, '2025-01-01', '2025-01-10');
insert into public.tour_results (code, user_id, position, strokes, par, points) values ('TQEVA9', :B, 1, 40, 45, 100), ('TQMAA9', :B, 1, 40, 45, 400),
  ('TQMAB9', :B, 3, 40, 45, 100), ('TQMAC9', :B, 5, 40, 45, 100);
select pg_temp.ok(pg_temp.got(:B, 'tour_win') = 30 and pg_temp.got(:B, 'major_win') = 75 and pg_temp.got(:B, 'all_majors') = 0, 'Tour win +30, Major win +75 (not both)');
insert into public.tour_results (code, user_id, position, strokes, par, points) values ('TQMAD9', :B, 9, 40, 45, 10);
select pg_temp.ok(pg_temp.got(:B, 'all_majors') = 150, 'all four Majors in a season +150');

-- ---------- Backfill is idempotent ----------
create temp table before_pp as select user_id, balance from public.pp_state;
do $$
declare g record;
begin
  for g in select id, user_id from public.games where verification = 'server' order by finished_at, created_at, id loop
    perform public.cl_pp_game(g.id, false);
    perform public.cl_hcp_update(g.user_id, g.id, false);
  end loop;
end $$;
select pg_temp.ok(not exists (select 1 from public.pp_state s join before_pp b using (user_id) where s.balance <> b.balance), 'running the backfill again changes nothing');

-- ---------- What players see, and who can see it ----------
set role authenticated;
select pg_temp.as_user(:A);
select pg_temp.ok((select (j ->> 'pp')::integer = 250 and (j ->> 'level')::integer = 3 and j -> 'next' ->> 'name' = 'Leading Player'
  and (j -> 'week' ->> 'cap')::integer = 350 from public.my_progress() j), 'my progress: PP, level and the next level');
select pg_temp.ok((select jsonb_array_length(public.my_points_history(5)) = 5) and (select count(*) > 0 from public.pp_events)
  and not exists (select 1 from public.pp_events where user_id <> :A), 'points history: own rows only');
select pg_temp.ok((select (j ->> 'net')::integer = 100 and j -> 'items' -> 0 ->> 'reason' = 'major' from public.my_round_points(
  (select room_code from public.games where attempt_key = 'a-t1')) j), 'the round''s PP breakdown');
reset role;
select pg_temp.ok((public.cl_card(:H) ->> 'hcp')::numeric = -3.5 and (public.cl_card(:A) ->> 'level')::integer = 3, 'level and handicap on player cards');
set role authenticated;
select pg_temp.refused($$select public.cl_pp_add(auth.uid(), 'loyalty', 'x', 'y', 1000)$$, 'players awarding themselves PP');
select pg_temp.refused($$insert into public.pp_events (user_id, week, kind, reason, ref, requested, amount, balance) values (auth.uid(), 1, 'loyalty', 'x', 'y', 1, 1, 1)$$, 'players writing the ledger');
select pg_temp.refused($$update public.pp_state set balance = 99999$$, 'players changing their balance');
select pg_temp.ok((select (public.progression_rules() -> 'levels' -> 9 ->> 'pp')::integer = 15000), 'the rules are readable');
reset role;
set role anon;
select pg_temp.as_user('');
select pg_temp.refused($$select public.my_progress()$$, 'visitors have no progress');
select pg_temp.refused($$select * from public.pp_state$$, 'visitors reading PP state');
select pg_temp.refused($$select * from public.progression_config$$, 'visitors reading the settings table directly');
reset role;

\echo progression: all passed
