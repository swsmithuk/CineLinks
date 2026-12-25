-- Competition tests: leaderboards, the Weekly Challenge, leagues and the
-- friends activity feed. Players F and G are friends; H keeps off leaderboards.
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
grant execute on all functions in schema pg_temp to public;

\set F '''00000000-0000-0000-0000-0000000000f0'''
\set G '''00000000-0000-0000-0000-000000000090'''
\set H '''00000000-0000-0000-0000-0000000000a0'''
insert into auth.users (id, email) values (:F, 'f@example.com'), (:G, 'g@example.com'), (:H, 'h@example.com');
update public.profiles set username = 'fay', display_name = 'Fay' where id = :F;
update public.profiles set username = 'gus', display_name = 'Gus' where id = :G;
update public.profiles set username = 'hal', display_name = 'Hal', is_public = false where id = :H;
insert into public.friendships (requester, addressee, status) values (:F, :G, 'accepted');

select pg_temp.ok(public.cl_week('2026-12-21 00:00:00+00') = 1 and public.cl_week('2026-12-27 23:59:59+00') = 1
  and public.cl_week('2026-12-28 00:00:00+00') = 2, 'weeks run Monday to Monday (UTC)');
select pg_temp.ok(public.cl_week_code(1) = 'WEEKAB' and public.cl_week_code(33) = 'WEEKBB', 'weekly course codes');

-- ---------- Replayable courses: each player's best verified round ranks (practice included) ----------
select public.record_game(:F, '{"attempt_key":"c-f1","mode":"course","course_code":"TSTCRS","official":true,"hole_count":18,"strokes":80,"par":90,"completed":true,"competitive":true,"finished_at":"2026-12-21T10:00:00Z"}');
select public.record_game(:F, '{"attempt_key":"c-f2","mode":"course","course_code":"TSTCRS","official":true,"hole_count":18,"strokes":70,"par":90,"completed":true,"competitive":false,"finished_at":"2026-12-21T11:00:00Z"}');
select public.record_game(:G, '{"attempt_key":"c-g1","mode":"course","course_code":"TSTCRS","official":true,"hole_count":18,"strokes":75,"par":90,"completed":true,"competitive":true,"finished_at":"2026-12-21T12:00:00Z"}');
select public.record_game(:H, '{"attempt_key":"c-h1","mode":"course","course_code":"TSTCRS","official":true,"hole_count":18,"strokes":72,"par":90,"completed":true,"competitive":true,"finished_at":"2026-12-21T13:00:00Z"}');
select public.record_game(:G, '{"attempt_key":"c-g1","mode":"course","course_code":"TSTCRS","official":true,"hole_count":18,"strokes":60,"par":90,"completed":true,"competitive":true,"finished_at":"2026-12-21T14:00:00Z"}');
select pg_temp.ok((select count(*) from public.games where attempt_key = 'c-g1') = 1 and (select strokes from public.games where attempt_key = 'c-g1') = 75,
  'a repeated submission is ignored');

-- Official Championship courses rank each player's best verified round, one row each.
select public.record_game(:F, '{"attempt_key":"o-f1","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":44,"par":45,"completed":true,"competitive":true,"finished_at":"2026-12-21T10:00:00Z"}');
select public.record_game(:F, '{"attempt_key":"o-f2","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":38,"par":45,"completed":true,"competitive":false,"finished_at":"2026-12-21T11:00:00Z"}');
select public.record_game(:F, '{"attempt_key":"o-f3","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":30,"par":45,"completed":false,"competitive":false,"finished_at":"2026-12-21T11:30:00Z"}');
select public.record_game(:G, '{"attempt_key":"o-g1","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":40,"par":45,"completed":true,"competitive":true,"finished_at":"2026-12-21T12:00:00Z"}');
select public.record_game(:G, '{"attempt_key":"o-g2","mode":"course","course_code":"HLLYWD","official":true,"hole_count":18,"strokes":80,"par":90,"completed":true,"competitive":true,"finished_at":"2026-12-21T12:00:00Z"}');
select public.record_game(:G, '{"attempt_key":"o-g1","mode":"course","course_code":"HLLYW9","official":true,"hole_count":9,"strokes":20,"par":45,"completed":true,"competitive":true,"finished_at":"2026-12-21T13:00:00Z"}');

set role anon;
select pg_temp.as_user('');
select pg_temp.ok((select jsonb_agg(r ->> 'username' order by (r ->> 'rank')::int) from jsonb_array_elements(public.leaderboard('course', 'TSTCRS') -> 'rows') r) = '["fay","gus"]',
  'course board: best verified round per player, public players only');
select pg_temp.ok((public.leaderboard('course', 'TSTCRS') -> 'rows' -> 0 ->> 'score')::int = 70 and (public.leaderboard('course', 'TSTCRS') -> 'rows' -> 1 ->> 'score')::int = 75,
  'a replay that beats the first round counts; one row per player');
select pg_temp.ok(public.leaderboard('course', 'TSTCRS') -> 'me' = 'null' and (public.leaderboard('course', 'TSTCRS') ->> 'total')::int = 2, 'visitors see the board, no position');
select pg_temp.ok((select jsonb_agg((r ->> 'username') || ':' || (r ->> 'score') order by (r ->> 'rank')::int) from jsonb_array_elements(public.leaderboard('course', 'HLLYW9') -> 'rows') r) = '["fay:38","gus:40"]',
  'official board: best verified round per player (unfinished and replayed attempt keys ignored); 18 holes separate');
select pg_temp.ok((select count(*) from jsonb_array_elements(public.leaderboard('course', 'HLLYWD') -> 'rows') r where r ->> 'username' = 'gus' and (r ->> 'score')::int = 80) = 1, 'the 18-hole board is its own board');
select pg_temp.ok(not public.cl_best_counts('WEEKAB') and public.cl_best_counts('TSTCRS') and public.cl_best_counts('hllyw9') and not public.cl_best_counts('UHWAA9') and not public.cl_best_counts('RHWAA9'), 'best-round rule: every replayable course; not Weekly, Casual or monthly Competitive editions');
select pg_temp.ok(public.course_stats(array['TSTCRS']) -> 'TSTCRS' -> 'record' ->> 'username' = 'fay'
  and (public.course_stats(array['TSTCRS']) -> 'TSTCRS' ->> 'rounds')::int = 4, 'course record and completed rounds');
select pg_temp.refused($$select public.leaderboard('course', 'TSTCRS', 'friends')$$, 'friends boards need an account');

select pg_temp.refused($$select public.leaderboard('nope', 'x')$$, 'unknown boards are refused');
select pg_temp.refused($$select * from public.weekly_winners$$, 'visitors cannot read raw results');
reset role;

set role authenticated;
select pg_temp.as_user(:F);
select pg_temp.ok((public.course_stats(array['TSTCRS']) -> 'TSTCRS' -> 'mine' ->> 'best')::int = 70
  and (public.course_stats(array['TSTCRS']) -> 'TSTCRS' -> 'mine' -> 'ranked' ->> 'strokes')::int = 70
  and (public.course_stats(array['TSTCRS']) -> 'TSTCRS' -> 'mine' ->> 'rounds')::int = 2, 'personal best (70) is the ranked round; both rounds kept');
select pg_temp.ok((public.leaderboard('course', 'TSTCRS', 'friends') ->> 'total')::int = 2
  and (public.leaderboard('course', 'TSTCRS', 'friends') -> 'me' ->> 'rank')::int = 1, 'friends board: F and G, with F''s position');
select pg_temp.as_user(:H);
select pg_temp.ok((public.leaderboard('course', 'TSTCRS') -> 'me' ->> 'rank')::int = 2, 'a private player still sees their own position');
reset role;

-- ---------- Weekly Challenge: first finished round in the week ----------
select public.record_game(:F, '{"attempt_key":"w-f0","mode":"course","course_code":"WEEKAB","hole_count":9,"strokes":20,"par":45,"completed":true,"finished_at":"2026-12-20T23:00:00Z"}');
select public.record_game(:F, '{"attempt_key":"w-f1","mode":"course","course_code":"WEEKAB","hole_count":9,"strokes":38,"par":45,"completed":false,"finished_at":"2026-12-21T09:00:00Z"}');
select public.record_game(:F, '{"attempt_key":"w-f2","mode":"course","course_code":"WEEKAB","hole_count":9,"strokes":30,"par":45,"completed":true,"competitive":false,"finished_at":"2026-12-21T10:00:00Z"}');
select public.record_game(:G, '{"attempt_key":"w-g1","mode":"course","course_code":"WEEKAB","hole_count":9,"strokes":33,"par":45,"completed":true,"finished_at":"2026-12-22T09:00:00Z"}');
select public.record_game(:H, '{"attempt_key":"w-h1","mode":"live_golf","course_code":"WEEKAB","hole_count":9,"strokes":25,"par":45,"completed":true,"finished_at":"2026-12-22T09:00:00Z"}');
select public.record_game(:H, '{"attempt_key":"w-h2","mode":"course","course_code":"WEEKAB","hole_count":9,"strokes":34,"par":45,"completed":true,"finished_at":"2026-12-22T10:00:00Z"}');
set role authenticated;
select pg_temp.as_user(:F);
select pg_temp.ok((select jsonb_agg(jsonb_build_array(r ->> 'username', (r ->> 'score')::int, (r ->> 'completed')::boolean) order by (r ->> 'rank')::int)
  from jsonb_array_elements(public.leaderboard('weekly', '1') -> 'rows') r) = '[["gus",33,true],["fay",38,false]]',
  'weekly: only the first finished round counts; rounds before the week, live rooms and private players do not');
select pg_temp.ok(public.leaderboard('weekly', '1') -> 'week' ->> 'code' = 'WEEKAB', 'weekly board names its course');
reset role;

-- ---------- Leagues ----------
set role authenticated;
select pg_temp.as_user(:F);
create temp table lg as select public.create_league('  Friday   Film Club ') as l;
grant select on lg to public;
select pg_temp.ok((select l ->> 'name' from lg) = 'Friday Film Club' and (select l ->> 'code' from lg) ~ '^[A-HJ-NP-Z2-9]{6}$', 'create a league with a code');
select pg_temp.refused($$select public.create_league('x')$$, 'league names need 3+ characters');
select pg_temp.as_user(:G);
select pg_temp.ok((public.league_preview((select l ->> 'code' from lg)) ->> 'members')::int = 1, 'an invite shows the league before joining');
select pg_temp.refused($$select public.league_detail((select (l ->> 'id')::uuid from lg))$$, 'non-members cannot open a league');
select pg_temp.refused($$insert into public.league_members (league_id, user_id) select (l ->> 'id')::uuid, '00000000-0000-0000-0000-000000000090' from lg$$, 'joining only through the code');
select pg_temp.ok(public.join_league(lower((select l ->> 'code' from lg))) ->> 'name' = 'Friday Film Club', 'G joins by code');
select pg_temp.ok(public.join_league((select l ->> 'code' from lg)) ->> 'name' = 'Friday Film Club'
  and (select count(*) from public.league_members) = 2, 'joining twice changes nothing');
select pg_temp.as_user(:H);
select public.join_league((select l ->> 'code' from lg));
select pg_temp.ok(jsonb_array_length(public.my_leagues()) = 1, 'H lists the league');
select pg_temp.ok((select jsonb_agg(jsonb_build_array(t ->> 'username', (t ->> 'points')::int) order by (t ->> 'points')::int desc, t ->> 'username')
  from jsonb_array_elements(public.league_detail((select (l ->> 'id')::uuid from lg)) -> 'table') t) = '[["gus",3],["hal",2],["fay",1]]',
  'league table: a point for each member finished at or below you that week');
select pg_temp.ok((public.league_detail((select (l ->> 'id')::uuid from lg)) -> 'week' ->> 'total')::int = 3, 'league members see each other, private or not');
select pg_temp.as_user(:F);
select pg_temp.ok(exists (select 1 from public.notifications where kind = 'league_join' and user_id = :F), 'the owner hears about new members');
select pg_temp.as_user(:G);
select public.leave_league((select (l ->> 'id')::uuid from lg));
select pg_temp.ok(jsonb_array_length(public.my_leagues()) = 0, 'G leaves');
reset role;

-- ---------- Weekly settlement: pretend a week has passed ----------
alter function public.cl_week(timestamptz) rename to cl_week_real;
create function public.cl_week(t timestamptz default now()) returns integer language sql stable set search_path = '' as $$ select public.cl_week_real(t) + 1 $$;
set role anon;
select pg_temp.as_user('');
select pg_temp.ok(public.weekly_overview() -> 'archive' -> 0 -> 'winners' -> 0 ->> 'username' = 'gus', 'the archive lists last week''s winner');
select pg_temp.ok(jsonb_array_length(public.weekly_overview() -> 'archive') = 1, 'each week is settled once');
reset role;
select pg_temp.ok(exists (select 1 from public.player_achievements where user_id = :G and achievement = 'weekly_champion')
  and (select count(*) from public.notifications where user_id = :G and kind = 'weekly_win') = 1, 'the winner gets the Weekly Champion trophy and one update');

-- ---------- Friends activity ----------
set role authenticated;
select pg_temp.as_user(:F);
select pg_temp.ok((select jsonb_agg(distinct e ->> 'kind') from jsonb_array_elements(public.friends_activity()) e) @> '["weekly_win","course_record","achievement"]',
  'F sees G''s weekly win, course record and trophy');
select pg_temp.ok(not exists (select 1 from jsonb_array_elements(public.friends_activity()) e where e -> 'who' ->> 'username' in ('fay', 'hal')),
  'only friends appear');
select pg_temp.ok(not (public.friends_activity()::text ilike '%@example.com%'), 'no e-mail addresses');
select pg_temp.as_user(:G);
update public.profiles set stats_visibility = 'private' where id = :G;
select pg_temp.as_user(:F);
select pg_temp.ok(jsonb_array_length(public.friends_activity()) = 0, 'a private player''s activity is hidden');
reset role;
drop function public.cl_week(timestamptz);
alter function public.cl_week_real(timestamptz) rename to cl_week;

-- ---------- XP rankings ----------
set role authenticated;
select pg_temp.as_user(:F);
select pg_temp.ok(jsonb_array_length(public.leaderboard('xp', null, 'friends') -> 'rows') = 2, 'friends XP ranking');
reset role;
\echo 'All competition tests passed'

-- Monthly editions: Ranked codes rank the best ranked round only; Untimed codes never rank; families resolve.
do $$
declare u1 uuid := gen_random_uuid(); u2 uuid := gen_random_uuid(); n integer; best integer;
begin
  assert public.cl_monthly_ranked('RHWAA9') and public.cl_monthly_ranked('rcmabx') and not public.cl_monthly_ranked('UHWAA9') and not public.cl_monthly_ranked('HLLYW9'), 'ranked pattern';
  assert public.cl_official_family('UAUAB9') = 'australian' and public.cl_official_family('HLLYWD') = 'hollywood' and public.cl_official_family('ABCDEF') is null, 'families';
  insert into auth.users (id, email) values (u1, u1 || '@example.com'), (u2, u2 || '@example.com');
  insert into public.games (user_id, attempt_key, hole_count, mode, course_code, strokes, par, completed, competitive, verification, finished_at)
  values (u1, 'me1', 9, 'course', 'RHWAA9', 50, 45, true, true, 'server', now()),
         (u1, 'me2', 9, 'course', 'RHWAA9', 44, 45, true, true, 'server', now()),
         (u1, 'me3', 9, 'course', 'RHWAA9', 40, 45, true, false, 'server', now()), -- started after the month: not ranked
         (u2, 'me4', 9, 'course', 'UHWAA9', 41, 45, true, false, 'server', now());
  select count(*), min(score) into n, best from public.cl_board_rows('course', 'RHWAA9');
  assert n = 1 and best = 44, 'ranked board: best ranked round only, got ' || n || '/' || best;
  select count(*) into n from public.cl_board_rows('course', 'UHWAA9');
  assert n = 0, 'untimed edition never ranks';
  raise notice 'monthly editions: passed';
end $$;

-- ---------- Ties: lowest score, then the fastest verified active time; equal on both share; no time ranks after ----------
do $$
declare a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); c uuid := gen_random_uuid(); d uuid := gen_random_uuid(); r jsonb;
begin
  insert into auth.users (id, email) values (a, 'ta@example.com'), (b, 'tb@example.com'), (c, 'tc@example.com'), (d, 'td@example.com');
  update public.profiles set username = 'tie' || substr(id::text, 1, 6), is_public = true where id in (a, b, c, d);
  perform public.record_game(a, '{"attempt_key":"t-a","mode":"course","course_code":"TIECRS","hole_count":2,"strokes":8,"par":8,"completed":true,"competitive":true,
    "holes":[{"hole_number":1,"start_actor":"x","target_actor":"y","par":4,"strokes":4,"status":"completed","duration_ms":61000},{"hole_number":2,"start_actor":"y","target_actor":"z","par":4,"strokes":4,"status":"completed","duration_ms":60200}]}');
  perform public.record_game(b, '{"attempt_key":"t-b","mode":"course","course_code":"TIECRS","hole_count":2,"strokes":8,"par":8,"completed":true,"competitive":true,
    "holes":[{"hole_number":1,"start_actor":"x","target_actor":"y","par":4,"strokes":4,"status":"completed","duration_ms":40000},{"hole_number":2,"start_actor":"y","target_actor":"z","par":4,"strokes":4,"status":"completed","duration_ms":50000}]}');
  perform public.record_game(c, '{"attempt_key":"t-c","mode":"course","course_code":"TIECRS","hole_count":2,"strokes":8,"par":8,"completed":true,"competitive":true,
    "holes":[{"hole_number":1,"start_actor":"x","target_actor":"y","par":4,"strokes":4,"status":"completed","duration_ms":90000},{"hole_number":2,"start_actor":"y","target_actor":"z","par":4,"strokes":4,"status":"completed","duration_ms":31200}]}');
  -- d: same score, recorded without times (as every older game): never given one, ranks after timed rounds.
  perform public.record_game(d, '{"attempt_key":"t-d","mode":"course","course_code":"TIECRS","hole_count":2,"strokes":8,"par":8,"completed":true,"competitive":true,
    "holes":[{"hole_number":1,"start_actor":"x","target_actor":"y","par":4,"strokes":4,"status":"completed"},{"hole_number":2,"start_actor":"y","target_actor":"z","par":4,"strokes":4,"status":"completed"}]}');
  assert public.cl_game_secs((select id from public.games where attempt_key = 't-a')) = 121, 'secs rounded from hole times';
  assert public.cl_game_secs((select id from public.games where attempt_key = 't-d')) is null, 'no fabricated time';
  r := public.leaderboard('course', 'TIECRS');
  assert (select jsonb_agg(jsonb_build_array(x ->> 'rank', x ->> 'secs') order by (x ->> 'rank')::int, x ->> 'secs')
          from jsonb_array_elements(r -> 'rows') x) = '[["1","90"],["2","121"],["2","121"],["4",null]]'::jsonb,
    'score then time; identical score and time share; untimed last, got ' || (r -> 'rows')::text;
  raise notice 'time tiebreak: passed';
end $$;
