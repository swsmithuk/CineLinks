-- Handicap scoring tests: the cap, playing handicaps (9 and 18 holes, scratch and plus), locking at the
-- start of a round, net eligibility, Gross and Net boards with the time tiebreak, the Tour Handicap
-- Winner (gross still decides the Champion) and handicap play with friends and groups.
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
-- A verified course round as the Worker records it, with an active time (ms) on its holes.
create or replace function pg_temp.round(u uuid, k text, code text, holes integer, strokes integer, par integer, started timestamptz,
  ms integer default 60000, room text default null, extra jsonb default '{}') returns uuid language plpgsql as $$
begin
  perform public.record_game(u, jsonb_build_object('attempt_key', k, 'mode', 'course', 'course_code', code, 'course_version', code || '@1',
    'official', true, 'timer_seconds', 180, 'hole_count', holes, 'strokes', strokes, 'par', par, 'completed', true, 'competitive', true,
    'room_code', coalesce(room, upper('R' || substr(md5(k), 1, 4))), 'started_at', started, 'finished_at', started + interval '20 minutes',
    'holes', jsonb_build_array(jsonb_build_object('hole_number', 1, 'start_actor', 'a', 'target_actor', 'b', 'par', par, 'strokes', strokes,
      'status', 'completed', 'duration_ms', ms))) || extra);
  set constraints all immediate;
  set constraints all deferred;
  return (select id from public.games where attempt_key = k);
end $$;
-- A handicap held from a given moment (as if calculated after an eligible round).
create or replace function pg_temp.hcp(u uuid, v numeric, at timestamptz, prov boolean default false) returns void language sql as $$
  insert into public.handicap_history (user_id, value, raw, rounds, provisional, at) values (u, least(v, 28), v, case when prov then 8 else 20 end, prov, at)
$$;
create or replace function pg_temp.g(k text) returns public.games language sql as $$ select * from public.games where attempt_key = k $$;
grant execute on all functions in schema pg_temp to public;

\set A '''00000000-0000-0000-0000-0000000d0a01'''
\set B '''00000000-0000-0000-0000-0000000d0b01'''
\set C '''00000000-0000-0000-0000-0000000d0c01'''
\set D '''00000000-0000-0000-0000-0000000d0d01'''
\set E '''00000000-0000-0000-0000-0000000d0e01'''
insert into auth.users (id, email) values (:A, 'ha@example.com'), (:B, 'hb@example.com'), (:C, 'hc@example.com'), (:D, 'hd@example.com'), (:E, 'he@example.com');
update public.profiles set username = 'h' || substr(id::text, 31), display_name = 'H' || substr(id::text, 34), is_public = true, stats_visibility = 'public'
 where id in (:A, :B, :C, :D, :E);

-- ---------- The cap ----------
select pg_temp.ok((public.cl_pp_cfg() -> 'handicap' ->> 'max')::numeric = 28.0, 'the maximum handicap is a central setting (28.0)');
-- Six 18-hole rounds 40 over par: uncapped 40.0, shown and used as 28.0 (provisional too).
select pg_temp.round(:E, 'e' || i, 'CAPA' || i || '8', 18, 130, 90, now() - (40 - i) * interval '1 day') from generate_series(1, 6) i;
select pg_temp.ok((select value = 28.0 and raw = 40.0 and provisional from public.cl_hcp_calc(:E)), 'provisional handicaps are capped at 28.0; the uncapped value is kept');
select pg_temp.ok((select value = 28.0 and raw = 40.0 from public.handicap_history where user_id = :E order by at desc limit 1)
  and ((public.cl_hcp_json(:E) ->> 'capped')::boolean), 'history stores the capped value and the raw one');
select pg_temp.ok((select strokes = 130 from public.games where attempt_key = 'e6'), 'actual round scores are unchanged');

-- ---------- Playing handicaps ----------
select pg_temp.ok(public.cl_playing_hcp(28.0, 18) = 28 and public.cl_playing_hcp(28.0, 9) = 14, 'maximum: 28 strokes for 18 holes, 14 for 9');
select pg_temp.ok(public.cl_playing_hcp(12.4, 18) = 12 and public.cl_playing_hcp(12.5, 18) = 13 and public.cl_playing_hcp(13.0, 9) = 7 and public.cl_playing_hcp(12.4, 9) = 6,
  'full handicap for 18 holes, half for 9, to the nearest stroke (halves up)');
select pg_temp.ok(public.cl_playing_hcp(0.0, 18) = 0 and public.cl_playing_hcp(0.4, 9) = 0, 'scratch receives no strokes');
select pg_temp.ok(public.cl_playing_hcp(-2.4, 18) = -2 and public.cl_playing_hcp(-2.6, 9) = -1 and public.cl_playing_hcp(-3.0, 9) = -2,
  'plus handicaps give strokes back (halves away from zero)');

-- ---------- Locking and eligibility ----------
select pg_temp.hcp(:A, 10.0, now() - interval '10 days');
select pg_temp.hcp(:B, -2.0, now() - interval '10 days');
select pg_temp.hcp(:C, 6.0, now() - interval '10 days', true);   -- provisional
select pg_temp.hcp(:D, 4.0, now() - interval '40 days');         -- inactive
select pg_temp.round(:A, 'a1', 'XFFA28', 18, 96, 90, now() - interval '2 hours', 70000);
select pg_temp.ok((select hcp_index = 10.0 and playing_hcp = 10 and net_strokes = 86 from pg_temp.g('a1')), 'established and active: net = gross - playing handicap, stored with the result');
-- A better handicap calculated while A's next round was under way doesn't change that round.
select pg_temp.hcp(:A, 6.0, now() - interval '1 hour');
select pg_temp.round(:A, 'a2', 'OFFB18', 18, 96, 90, now() - interval '90 minutes');
select pg_temp.ok((select hcp_index = 10.0 and playing_hcp = 10 from pg_temp.g('a2')), 'the handicap is locked at the start of the round');
select pg_temp.round(:A, 'a3', 'OFFC09', 9, 48, 45, now() - interval '10 minutes');
select pg_temp.ok((select hcp_index = 6.0 and playing_hcp = 3 and net_strokes = 45 from pg_temp.g('a3')), 'a later round uses the new handicap, halved for 9 holes');
select pg_temp.round(:B, 'b1', 'XFFA28', 18, 90, 90, now() - interval '2 hours', 50000);
select pg_temp.ok((select playing_hcp = -2 and net_strokes = 92 from pg_temp.g('b1')), 'a plus handicap adds strokes to the net score');
select pg_temp.round(:C, 'c1', 'XFFA28', 18, 88, 90, now() - interval '2 hours');
select pg_temp.round(:D, 'd1', 'XFFA28', 18, 89, 90, now() - interval '2 hours');
select pg_temp.ok((select hcp_index = 6.0 and hcp_provisional and playing_hcp is null and net_strokes is null from pg_temp.g('c1')), 'a provisional handicap is not net-eligible');
select pg_temp.ok((select hcp_index = 4.0 and playing_hcp is null from pg_temp.g('d1')), 'an inactive handicap is not net-eligible');
select pg_temp.round(:A, 'a-wk', 'WEEKAB', 9, 40, 45, now() - interval '5 minutes');
select public.record_game(:A, jsonb_build_object('attempt_key', 'a-dl', 'mode', 'daily', 'daily_number', 25, 'hole_count', 1, 'strokes', 3, 'par', 4, 'completed', true, 'competitive', true, 'challenge_key', 'x|y|4'));
select pg_temp.ok((select hcp_index is null and playing_hcp is null from pg_temp.g('a-wk')) and (select playing_hcp is null from pg_temp.g('a-dl')), 'Weekly and Daily Challenges stay gross only');

-- ---------- Gross and Net boards ----------
-- XFFA28: gross A 96, B 90, C 88, D 89; net A 86 (eligible), B 92 (eligible); C and D not eligible.
update public.games set official = true where course_code = 'XFFA28';
select pg_temp.ok((select string_agg(x ->> 'display_name', ',' order by (x ->> 'rank')::int) = 'Hc01,Hd01,Hb01,Ha01'
  from jsonb_array_elements(public.leaderboard('course', 'XFFA28') -> 'rows') x), 'Gross (the default) ranks by gross strokes');
select pg_temp.ok((select string_agg((x ->> 'display_name') || ':' || (x ->> 'score') || '/' || (x ->> 'gross') || '/' || (x ->> 'hcp'), ',' order by (x ->> 'rank')::int) = 'Ha01:86/96/10,Hb01:92/90/-2'
  from jsonb_array_elements(public.leaderboard('course', 'XFFA28', 'global', 'all', 50, true) -> 'rows') x)
  and (public.leaderboard('course', 'XFFA28', 'global', 'all', 50, true) ->> 'net')::boolean, 'Net ranks eligible players only, with gross and playing handicap shown');
-- Tied net scores: the faster verified time ranks first.
select pg_temp.hcp(:E, 0.0, now() - interval '5 days');
select pg_temp.round(:E, 'e-t', 'XFFA28', 18, 86, 90, now() - interval '3 hours', 40000);
select pg_temp.ok((select string_agg(x ->> 'display_name', ',' order by (x ->> 'rank')::int, x ->> 'display_name') = 'He01,Ha01,Hb01'
  from jsonb_array_elements(public.leaderboard('course', 'XFFA28', 'global', 'all', 50, true) -> 'rows') x), 'equal net scores: the faster active time ranks first');
select pg_temp.refused($$select public.leaderboard('daily', '25', 'global', 'all', 50, true)$$, 'net Daily boards (gross only)');
select pg_temp.refused($$select public.leaderboard('weekly', '1', 'global', 'all', 50, true)$$, 'net Weekly boards (gross only)');

-- ---------- The 6° Tour: Champion (gross) and Handicap Winner (net) ----------
insert into public.tour_events (code, edition, championship, name, tier, major, year, holes, par, timer, starts_at, ends_at)
values ('THCPA8', 'THCPA8', 'x', 'Handicap Open', 2, null, 2025, 18, 90, 180, '2025-03-01', '2025-03-10');
insert into public.tour_entries (user_id, code, room_code, entered_at) values (:A, 'THCPA8', 'TQA1', '2025-03-02'), (:B, 'THCPA8', 'TQB1', '2025-03-02'), (:C, 'THCPA8', 'TQC1', '2025-03-02');
select pg_temp.hcp(:A, 18.0, '2025-02-20'), pg_temp.hcp(:B, 1.0, '2025-02-20');
select pg_temp.round(:A, 'ta', 'THCPA8', 18, 100, 90, '2025-03-03', 60000, 'TQA1');   -- net 82
select pg_temp.round(:B, 'tb', 'THCPA8', 18, 88, 90, '2025-03-03', 60000, 'TQB1');    -- net 87, gross winner
select pg_temp.round(:C, 'tc', 'THCPA8', 18, 89, 90, '2025-03-03', 60000, 'TQC1');    -- no handicap then
select public.tour_settle();
select pg_temp.ok((select position = 1 and net_position = 2 and net_strokes = 87 from public.tour_results where code = 'THCPA8' and user_id = :B)
  and (select position = 3 and net_position = 1 and net_strokes = 82 and playing_hcp = 18 from public.tour_results where code = 'THCPA8' and user_id = :A)
  and (select position = 2 and net_position is null from public.tour_results where code = 'THCPA8' and user_id = :C), 'gross decides positions; net order among eligible players');
select pg_temp.ok((select points from public.tour_results where code = 'THCPA8' and user_id = :B) > (select points from public.tour_results where code = 'THCPA8' and user_id = :A),
  'Tour points follow gross positions');
select pg_temp.ok(exists (select 1 from public.notifications where user_id = :B and kind = 'tour_win' and ref = 'THCPA8')
  and exists (select 1 from public.notifications where user_id = :A and kind = 'tour_hcp_win' and ref = 'THCPA8')
  and exists (select 1 from public.player_achievements where user_id = :A and achievement = 'tour_handicap_winner'), 'Champion and Handicap Winner notified; the Handicap Winner honour is permanent');
select pg_temp.ok((select h -> 'hcp_winners' -> 0 ->> 'display_name' = 'Ha01' and h -> 'winners' -> 0 ->> 'display_name' = 'Hb01'
  from jsonb_array_elements(public.tour_history(2025, null)) h where h ->> 'code' = 'THCPA8'), 'Tour history names both winners');
select public.cl_tour_net('THCPA8');
select pg_temp.ok((select count(*) = 1 from public.notifications where kind = 'tour_hcp_win' and ref = 'THCPA8'), 'decided once');

-- ---------- Friends and groups ----------
set role authenticated;
select pg_temp.as_user(:A);
select public.create_group('Hcp Club', 'film') is not null;
reset role;
insert into public.league_members (league_id, user_id) select id, :B from public.leagues where name = 'Hcp Club' on conflict do nothing;
set role authenticated;
select pg_temp.as_user(:A);
select public.challenge_group((select id from public.leagues where name = 'Hcp Club'), 'course', '{"code": "XFFA28", "name": "Off A", "hcp": true}') as gc \gset
select public.challenge_group((select id from public.leagues where name = 'Hcp Club'), 'course', '{"code": "XFFA28", "name": "Off A"}') as gc2 \gset
reset role;
select pg_temp.ok((select payload -> 'hcp' = 'true'::jsonb from public.group_challenges where id = :'gc')
  and (select payload -> 'hcp' = 'false'::jsonb from public.group_challenges where id = :'gc2'), 'group challenges are set with or without handicaps');
set role authenticated;
select pg_temp.as_user(:A);
select pg_temp.ok((select (x -> 'result' ->> 'net')::int = 86 and (x -> 'result' ->> 'hcp')::int = 10
    from jsonb_array_elements((select c -> 'entries' from jsonb_array_elements(public.group_detail((select id from public.leagues where name = 'Hcp Club')) -> 'challenges') c where c ->> 'id' = :'gc')) x where (x ->> 'me')::boolean)
  and (select not (x -> 'result' ? 'net')
    from jsonb_array_elements((select c -> 'entries' from jsonb_array_elements(public.group_detail((select id from public.leagues where name = 'Hcp Club')) -> 'challenges') c where c ->> 'id' = :'gc2')) x where (x ->> 'me')::boolean),
  'net results only in challenges played with handicaps');
reset role;
-- A live round with friends set to use handicaps: net results for its players only.
select pg_temp.round(:A, 'live-a', 'LIVEA8', 18, 95, 90, now() - interval '30 minutes', 60000, 'LVH01', '{"mode": "live_golf", "official": false, "handicap": true}');
select pg_temp.round(:B, 'live-b', 'LIVEA8', 18, 90, 90, now() - interval '30 minutes', 60000, 'LVH01', '{"mode": "live_golf", "official": false, "handicap": true}');
set role authenticated;
select pg_temp.as_user(:B);
select pg_temp.ok((select string_agg((x ->> 'display_name') || ':' || (x ->> 'net'), ',') = 'Ha01:89,Hb01:92' from jsonb_array_elements(public.room_net('LVH01')) x),
  'live round net results: A (hcp 6) 89, B (+2) 92');
select pg_temp.as_user(:C);
select pg_temp.ok(jsonb_array_length(public.room_net('LVH01')) = 0, 'other players see nothing of that round');
reset role;
set role anon;
select pg_temp.as_user('');
select pg_temp.refused($$select public.room_net('LVH01')$$, 'visitors reading round results');
select pg_temp.refused($$select public.cl_net_rows('course', 'XFFA28')$$, 'visitors calling internal net rows');
reset role;

\echo handicap: all passed
