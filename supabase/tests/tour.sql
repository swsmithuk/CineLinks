-- The 6° Tour tests: ranked entries (one per player per course), timed windows,
-- leaderboards, settlement (idempotent), points and ties, trophies, Grand Slams,
-- seasons, group champions, standings, history, notifications and privacy.
-- Championships are placed in the past or future directly, to simulate boundaries.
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
create or replace function pg_temp.notes(k text, u uuid default null) returns bigint language sql security definer as $$
  select count(*) from public.notifications where kind = k and (u is null or user_id = u) $$;
create or replace function pg_temp.has(u uuid, k text) returns boolean language sql security definer as $$
  select exists (select 1 from public.player_achievements where user_id = u and achievement = k) $$;
create or replace function pg_temp.game(u uuid, room text, code text, strokes integer, at timestamptz) returns void language sql security definer as $$
  select public.record_game(u, jsonb_build_object('attempt_key', room || ':' || u, 'mode', 'course', 'room_code', room, 'course_code', code,
    'official', true, 'hole_count', 9, 'strokes', strokes, 'par', 45, 'completed', true, 'competitive', true, 'finished_at', at)) $$;
create or replace function pg_temp.event(code text, tier integer, major text, yr integer, starts timestamptz, ends timestamptz, holes integer default 9) returns void
language sql security definer as $$
  insert into public.tour_events (code, edition, championship, name, tier, major, year, holes, par, timer, starts_at, ends_at)
  values (code, code, code, 'Test ' || code, tier, major, yr, holes, 45, 90, starts, ends) $$;
grant execute on all functions in schema pg_temp to public;

\set A '''00000000-0000-0000-0000-00000000aaa1'''
\set B '''00000000-0000-0000-0000-00000000bbb1'''
\set C '''00000000-0000-0000-0000-00000000ccc1'''
\set D '''00000000-0000-0000-0000-00000000ddd1'''
\set E '''00000000-0000-0000-0000-00000000eee1'''
insert into auth.users (id, email) values (:A, 'a@example.com'), (:B, 'b@example.com'), (:C, 'c@example.com'), (:D, 'd@example.com'), (:E, 'e@example.com');
update public.profiles set username = 'ann', display_name = 'Ann' where id = :A;
update public.profiles set username = 'ben', display_name = 'Ben' where id = :B;
update public.profiles set username = 'cat', display_name = 'Cat', is_public = false where id = :C;
update public.profiles set username = 'dan', display_name = 'Dan' where id = :D;
insert into public.friendships (requester, addressee, status) values (:A, :B, 'accepted');

-- ---------- Calendar sync: frozen once started ----------
select pg_temp.event('TLVAC9', 1, 'academy', 2026, now() - interval '1 day', now() + interval '1 day');
select pg_temp.ok(public.tour_sync(jsonb_build_array(jsonb_build_object('code', 'TLVAC9', 'edition', 'x', 'championship', 'x', 'name', 'Changed', 'tier', 3,
  'year', 2026, 'holes', 9, 'par', 40, 'timer', 30, 'starts_at', now() + interval '1 day', 'ends_at', now() + interval '2 days'))) = 0
  and (select name = 'Test TLVAC9' and timer = 90 from public.tour_events where code = 'TLVAC9'), 'a started championship is frozen (name, dates, timer)');
select pg_temp.ok(public.tour_sync(jsonb_build_array(jsonb_build_object('code', 'TFUTR9', 'edition', 'f', 'championship', 'f', 'name', 'Future', 'tier', 2,
  'year', 2027, 'holes', 9, 'par', 45, 'timer', 90, 'starts_at', now() + interval '10 days', 'ends_at', now() + interval '20 days'))) = 1, 'a future championship is added');
select pg_temp.ok(public.tour_sync(jsonb_build_array(jsonb_build_object('code', 'TFUTR9', 'edition', 'f', 'championship', 'f', 'name', 'Replaced', 'tier', 3,
  'year', 2027, 'holes', 9, 'par', 44, 'timer', 60, 'starts_at', now() + interval '10 days', 'ends_at', now() + interval '20 days'))) = 1, 'a future championship can be updated');
select pg_temp.ok((select name = 'Replaced' and timer = 60 from public.tour_events where code = 'TFUTR9'), 'a championship can be replaced before it starts');

-- ---------- Ranked entries ----------
select pg_temp.ok((public.tour_enter(:A, 'tlvac9', 'rooma') ->> 'ranked')::boolean, 'a first round is the ranked entry');
select pg_temp.ok(public.tour_enter(:A, 'TLVAC9', 'ROOMB') = '{"ranked": false, "reason": "entered", "room": "ROOMA"}'::jsonb, 'a second round is unranked and points back to the ranked one');
select pg_temp.ok(public.tour_enter(:B, 'TFUTR9', 'ROOMF') ->> 'reason' = 'closed', 'no ranked entry before a championship starts');
select pg_temp.ok(public.tour_enter(:E, 'TLVAC9', 'ROOME') ->> 'reason' = 'no_username', 'a player needs a username to enter');
select public.tour_enter(:B, 'TLVAC9', 'ROOMC'), public.tour_enter(:C, 'TLVAC9', 'ROOMD'), public.tour_enter(:D, 'TLVAC9', 'ROOMG');
select pg_temp.game(:A, 'ROOMA', 'TLVAC9', 38, now()), pg_temp.game(:A, 'ROOMB', 'TLVAC9', 30, now()),
       pg_temp.game(:B, 'ROOMC', 'TLVAC9', 38, now()), pg_temp.game(:C, 'ROOMD', 'TLVAC9', 35, now());
-- D's round was abandoned: no result. A tries to claim a round from someone else's room: ignored.
select pg_temp.game(:A, 'ROOMD', 'TLVAC9', 20, now());

set role anon;
select public.leaderboard('tour', 'TLVAC9') as lb \gset
select pg_temp.ok((:'lb'::jsonb ->> 'total')::integer = 2, 'the public board lists finished ranked rounds of public players (abandoned and private left out)');
select pg_temp.ok((select bool_and((r ->> 'score')::integer = 38 and (r ->> 'rank')::integer = 1) from jsonb_array_elements(:'lb'::jsonb -> 'rows') r),
  'only the ranked round counts (not a better unranked replay), and a tie shares first place');
select pg_temp.refused($$select * from public.tour_events$$, 'visitors read the calendar only through the API');
select pg_temp.refused($$select public.tour_enter('00000000-0000-0000-0000-00000000aaa1', 'TLVAC9', 'ROOMZ')$$, 'visitors registering entries');
select pg_temp.refused($$select public.tour_settle()$$, 'visitors running settlement directly');
reset role;

set role authenticated;
select pg_temp.as_user(:C);
select pg_temp.ok((public.leaderboard('tour', 'TLVAC9') -> 'me' ->> 'rank')::integer = 1, 'a private player still sees their own position');
select pg_temp.as_user(:B);
select pg_temp.ok((select count(*) from public.tour_entries) = 1, 'players see only their own entries');
select pg_temp.refused($$select public.tour_enter('00000000-0000-0000-0000-00000000bbb1', 'TLVAC9', 'ROOMY')$$, 'players registering entries themselves');
select pg_temp.refused($$select public.tour_sync('[]')$$, 'players editing the calendar');
select pg_temp.refused($$insert into public.tour_results (code, user_id, position, strokes, par, points) values ('TLVAC9', '00000000-0000-0000-0000-00000000bbb1', 1, 1, 45, 999)$$, 'players writing results or points');
reset role;

-- ---------- Settlement: four Majors and a tie, a year ago ----------
select pg_temp.event('TPAC59', 1, 'academy', 2025, '2025-03-10', '2025-04-01'),
       pg_temp.event('TPHL59', 1, 'hollywood', 2025, '2025-06-01', '2025-06-16'),
       pg_temp.event('TPBR59', 1, 'british', 2025, '2025-09-10', '2025-10-01'),
       pg_temp.event('TPLG59', 1, 'legends', 2025, '2025-12-01', '2025-12-16'),
       pg_temp.event('TPCM59', 2, null, 2025, '2025-04-01', '2025-04-16');
insert into public.tour_entries (user_id, code, room_code, entered_at) values
  (:A, 'TPAC59', 'RA1', '2025-03-11'), (:B, 'TPAC59', 'RB1', '2025-03-11'), (:D, 'TPAC59', 'RD1', '2025-03-11'),
  (:A, 'TPHL59', 'RA2', '2025-06-02'), (:B, 'TPHL59', 'RB2', '2025-06-02'),
  (:A, 'TPBR59', 'RA3', '2025-09-11'), (:B, 'TPBR59', 'RB3', '2025-09-11'),
  (:A, 'TPLG59', 'RA4', '2025-12-02'), (:B, 'TPLG59', 'RB4', '2025-12-02'),
  (:A, 'TPCM59', 'RA5', '2025-04-02'), (:B, 'TPCM59', 'RB5', '2025-04-02'), (:D, 'TPCM59', 'RD5', '2025-04-02');
select pg_temp.game(:A, 'RA1', 'TPAC59', 40, '2025-03-12'), pg_temp.game(:B, 'RB1', 'TPAC59', 44, '2025-03-12'), pg_temp.game(:D, 'RD1', 'TPAC59', 50, '2025-03-12'),
       pg_temp.game(:A, 'RA2', 'TPHL59', 40, '2025-06-03'), pg_temp.game(:B, 'RB2', 'TPHL59', 41, '2025-06-03'),
       pg_temp.game(:A, 'RA3', 'TPBR59', 40, '2025-09-12'), pg_temp.game(:B, 'RB3', 'TPBR59', 41, '2025-09-12'),
       pg_temp.game(:A, 'RA4', 'TPLG59', 40, '2025-12-03'), pg_temp.game(:B, 'RB4', 'TPLG59', 30, '2025-12-16 12:00+00'), -- B finished long after the close: no result
       pg_temp.game(:A, 'RA5', 'TPCM59', 40, '2025-04-03'), pg_temp.game(:B, 'RB5', 'TPCM59', 40, '2025-04-03'), pg_temp.game(:D, 'RD5', 'TPCM59', 45, '2025-04-03');
-- A group of three for the group Tour title.
insert into public.leagues (id, name, code, owner) values ('00000000-0000-0000-0000-0000000f0001', 'Film Club', 'FLMCLB', :A);
insert into public.league_members (league_id, user_id) values ('00000000-0000-0000-0000-0000000f0001', :A), ('00000000-0000-0000-0000-0000000f0001', :B), ('00000000-0000-0000-0000-0000000f0001', :D);

set role authenticated;
select pg_temp.as_user(:B);
select public.tour_standings(2025, 9) as st \gset
reset role;
select pg_temp.ok((select count(*) = 5 from public.tour_settled where code like 'TP%'), 'reading the Tour settles every closed championship');
select pg_temp.ok((select points = 400 and position = 1 from public.tour_results where code = 'TPAC59' and user_id = :A)
  and (select points = 320 and position = 2 from public.tour_results where code = 'TPAC59' and user_id = :B)
  and (select points = 260 and position = 3 from public.tour_results where code = 'TPAC59' and user_id = :D), 'Major points: 100, 80, 65 times 4');
select pg_temp.ok((select count(*) = 2 and bool_and(position = 1 and points = 200) from public.tour_results where code = 'TPCM59' and user_id in (:A, :B))
  and (select position = 3 and points = 130 from public.tour_results where code = 'TPCM59' and user_id = :D), 'a tie shares the position and its points; the next player is third');
select pg_temp.ok((select position = 1 from public.tour_results where code = 'TPLG59' and user_id = :A)
  and not exists (select 1 from public.tour_results where code = 'TPLG59' and user_id = :B), 'a round finished hours after the close has no result');
select pg_temp.ok(public.tour_settle() = 0 and (select count(*) = 11 from public.tour_results where code like 'TP%') and pg_temp.notes('tour_win', :A) = 5,
  'settling again changes nothing (no duplicate points or notifications)');
select pg_temp.ok(pg_temp.has(:A, 'tour_major_academy') and pg_temp.has(:A, 'tour_major_hollywood') and pg_temp.has(:A, 'tour_major_british') and pg_temp.has(:A, 'tour_major_legends'),
  'four distinct Major trophies');
select pg_temp.ok(pg_temp.has(:A, 'tour_grand_slam_9') and pg_temp.has(:A, 'tour_career_slam_9') and not pg_temp.has(:A, 'tour_grand_slam_18'), 'Grand Slam and Career Grand Slam, per length');
select pg_temp.ok(pg_temp.has(:B, 'tour_winner') and pg_temp.has(:B, 'tour_finisher') and not pg_temp.has(:B, 'tour_major_academy') and pg_temp.has(:D, 'tour_finisher'),
  'winner and finisher trophies');
select pg_temp.ok((select count(*) = 1 from public.tour_season_winners where year = 2025 and holes = 9 and user_id = :A) and pg_temp.has(:A, 'tour_season_champion'),
  'the season settles once the year is over: Tour Champion');
select pg_temp.ok(pg_temp.has(:A, 'tour_group_champion') and not pg_temp.has(:B, 'tour_group_champion'), 'group Tour Champion');
select pg_temp.ok(pg_temp.notes('tour_award', :A) >= 8, 'trophy notifications');

-- ---------- Standings, history and profiles ----------
select pg_temp.ok((:'st'::jsonb -> 'rows' -> 0 ->> 'username') = 'ann' and (:'st'::jsonb -> 'rows' -> 0 ->> 'points')::integer = 1800
  and (:'st'::jsonb -> 'rows' -> 0 ->> 'majors')::integer = 4 and (:'st'::jsonb -> 'rows' -> 0 ->> 'wins')::integer = 5
  and (:'st'::jsonb -> 'me' ->> 'rank')::integer = 2 and (:'st'::jsonb -> 'season' ->> 'settled')::integer = 5, 'annual standings: points, wins, Majors and season progress');
set role authenticated;
select pg_temp.as_user(:A);
select pg_temp.ok((public.tour_standings(2025, 9, 'friends') ->> 'total')::integer = 2, 'friends standings');
select pg_temp.ok((public.tour_standings(2025, 9, 'league:00000000-0000-0000-0000-0000000f0001') ->> 'total')::integer = 3, 'group standings');
select pg_temp.ok(jsonb_array_length(public.tour_me(2025) -> 'majors') = 4 and jsonb_array_length(public.tour_me(2025) -> 'seasons') = 1, 'my Majors and season titles');
select pg_temp.as_user(:D);
select pg_temp.refused($$select public.tour_standings(2025, 9, 'league:00000000-0000-0000-0000-0000000f0002')$$, 'standings of a group you are not in');
reset role;
set role anon;
select pg_temp.ok(jsonb_array_length(public.tour_history(2025)) = 5 and (public.tour_history(2025, 2) -> 0 -> 'winners' -> 1) is not null, 'history by year and tier, with shared winners');
select pg_temp.ok(jsonb_array_length(public.tour_majors('ann')) = 4, 'Major wins on a public profile');
reset role;

-- ---------- Configurable points ----------
update public.tour_config set points = jsonb_set(points, '{multipliers,1}', '5');
select pg_temp.ok(public.cl_tour_points(1, 1) = 500 and public.cl_tour_points(30, 3) = 10 and public.cl_tour_points(7, 2) = 60 and public.cl_tour_points(1, 3) = 100, 'points come from the configuration');
update public.tour_config set points = jsonb_set(points, '{multipliers,1}', '4');

-- ---------- Announcements ----------
select pg_temp.event('TNEWAX', 2, null, 2026, now() - interval '1 hour', now() + interval '14 days', 18),
       pg_temp.event('TMAJRX', 1, 'british', 2026, now() + interval '2 days', now() + interval '20 days', 18);
select public.tour_tick(), public.tour_tick();
select pg_temp.ok(pg_temp.notes('tour_new', :A) = 1 and pg_temp.notes('tour_new', :E) = 0, 'a new championship is announced once, to recent Tour players');
select pg_temp.ok(pg_temp.notes('tour_major', :A) = 1, 'an upcoming Major is announced once, to active players');

-- ---------- Data export and deletion ----------
set role authenticated;
select pg_temp.as_user(:A);
select pg_temp.ok(jsonb_array_length(public.export_my_data() -> 'tour_results') = 5 and public.export_my_data() ? 'profile', 'the data export includes the Tour');
reset role;
delete from auth.users where id = :D;
select pg_temp.ok(not exists (select 1 from public.tour_entries where user_id = :D) and not exists (select 1 from public.tour_results where user_id = :D), 'deleting an account removes its Tour entries and results');

-- Equal strokes: the faster verified active time takes the better position and its points; a round with no time ranks after.
select pg_temp.event('TQTT39', 2, null, 2023, '2023-04-01', '2023-04-16');
insert into public.tour_entries (user_id, code, room_code, entered_at) values (:A, 'TQTT39', 'QA1', '2023-04-02'), (:B, 'TQTT39', 'QB1', '2023-04-02');
select pg_temp.game(:A, 'QA1', 'TQTT39', 40, '2023-04-03'), pg_temp.game(:B, 'QB1', 'TQTT39', 40, '2023-04-03');
insert into public.game_holes (game_id, hole_number, start_actor, target_actor, par, strokes, status, duration_ms)
  select id, 1, 'x', 'y', 45, 40, 'completed', 95000 from public.games where room_code = 'QB1';
select public.tour_settle();
select pg_temp.ok((select position = 1 and points = 200 and active_seconds = 95 from public.tour_results where code = 'TQTT39' and user_id = :B)
  and (select position = 2 and points = 160 and active_seconds is null from public.tour_results where code = 'TQTT39' and user_id = :A),
  'Tour: equal strokes broken by the faster time; positions, points and time stored at settlement');

\echo tour: all passed
