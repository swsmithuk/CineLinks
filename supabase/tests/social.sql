-- Clubhouse tests: three players (C, D, E) and an anonymous visitor.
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

\set C '''00000000-0000-0000-0000-0000000000c0'''
\set D '''00000000-0000-0000-0000-0000000000d0'''
\set E '''00000000-0000-0000-0000-0000000000e0'''
insert into auth.users (id, email) values (:C, 'c@example.com'), (:D, 'd@example.com'), (:E, 'e@example.com');
update public.profiles set username = 'cat', display_name = 'Cat' where id = :C;
update public.profiles set username = 'dan', display_name = 'Dan' where id = :D;
update public.profiles set username = 'eve', display_name = 'Eve', stats_visibility = 'friends' where id = :E;

-- ---------- Search and profiles ----------
set role authenticated;
select pg_temp.as_user(:C);
select pg_temp.ok(jsonb_array_length(public.search_players('da')) = 1 and public.search_players('da') -> 0 ->> 'username' = 'dan', 'search by username prefix');
select pg_temp.ok(public.search_players('d') = '[]' and public.search_players('%') = '[]', 'search needs 2+ valid characters');
select pg_temp.ok(not (public.search_players('da')::text ilike '%example.com%'), 'search never returns e-mail');
select pg_temp.ok(public.player_profile('dan') ->> 'relation' = 'none' and (public.player_profile('dan') -> 'stats') is not null, 'public stats visible');
select pg_temp.ok(not (public.player_profile('eve') ->> 'stats_visible')::boolean and (public.player_profile('eve') -> 'stats') is null, 'friends-only stats hidden from strangers');
select pg_temp.ok(not (public.player_profile('dan')::text ilike '%@%'), 'profile never includes e-mail');
reset role;
set role anon;
select pg_temp.as_user('');
select pg_temp.ok(public.player_profile('dan') ->> 'relation' = 'guest', 'visitors can open a shared profile');
select pg_temp.refused($$select public.search_players('da')$$, 'visitors cannot search');
select pg_temp.refused($$select public.request_friend('00000000-0000-0000-0000-0000000000d0')$$, 'visitors cannot send requests');
select pg_temp.refused($$select * from public.friendships$$, 'visitors cannot read friendships');
select pg_temp.refused($$select * from public.reports$$, 'visitors cannot read reports');
reset role;

-- ---------- Friend requests ----------
set role authenticated;
select pg_temp.as_user(:C);
select pg_temp.ok(public.request_friend(:D) = 'pending_out', 'C asks D');
select pg_temp.ok(public.request_friend(:D) = 'pending_out' and (select count(*) from public.friendships) = 1, 'duplicate request ignored');
select pg_temp.refused($$insert into public.friendships (requester, addressee, status) values ('00000000-0000-0000-0000-0000000000e0', '00000000-0000-0000-0000-0000000000c0', 'accepted')$$, 'C forges a friendship directly');
select pg_temp.refused($$select public.respond_friend('00000000-0000-0000-0000-0000000000d0', true)$$, 'C accepts their own request');
select pg_temp.refused($$select public.send_challenge('00000000-0000-0000-0000-0000000000d0', 'course', '{"code":"HLLYWD"}')$$, 'no challenges before friends');
select pg_temp.as_user(:D);
select pg_temp.ok((public.my_social() ->> 'unread')::int = 1 and jsonb_array_length(public.my_social() -> 'incoming') = 1, 'D sees the request and an unread notification');
select pg_temp.ok(public.request_friend(:C) = 'friends', 'asking back accepts');
select pg_temp.ok(jsonb_array_length(public.my_social() -> 'friends') = 1, 'D lists C as a friend');
select pg_temp.as_user(:E);
select pg_temp.ok((select count(*) from public.friendships) = 0 and (select count(*) from public.notifications) = 0, 'E cannot see others'' friendships or notifications');
select pg_temp.ok(public.request_friend(:C) = 'pending_out', 'E asks C');
select pg_temp.as_user(:C);
select pg_temp.ok(public.respond_friend(:E, false) = 'none', 'C declines E');
select pg_temp.ok(public.player_profile('eve') ->> 'relation' = 'none', 'declined: no relationship');
select pg_temp.as_user(:E);
select pg_temp.ok(public.request_friend(:C) = 'pending_out', 'E asks again');
select pg_temp.ok(public.remove_friend(:C) = 'none', 'E cancels the request');
select pg_temp.ok((select count(*) from public.friendships) = 0, 'cancelled request removed');

-- ---------- Blocking and reports ----------
select pg_temp.ok(public.request_friend(:C) = 'pending_out', 'E asks C once more');
select pg_temp.as_user(:C);
select pg_temp.ok(public.block_player(:E) = 'blocked', 'C blocks E');
select pg_temp.ok(public.report_player(:E, 'harassment', 'test'), 'C reports E');
select pg_temp.refused($$select * from public.reports$$, 'players cannot read reports');
select pg_temp.as_user(:E);
select pg_temp.refused($$select public.request_friend('00000000-0000-0000-0000-0000000000c0')$$, 'blocked player cannot send requests');
select pg_temp.ok(public.player_profile('cat') is null and public.search_players('ca') = '[]', 'blocked player cannot see or find C');
reset role;
select pg_temp.ok((select count(*) from public.reports) = 1 and not exists (select 1 from public.friendships where '00000000-0000-0000-0000-0000000000e0' in (requester, addressee)), 'report stored, request removed');

-- ---------- Challenges and head to head ----------
set role authenticated;
select pg_temp.as_user(:C);
select pg_temp.refused($$select public.send_challenge('00000000-0000-0000-0000-0000000000e0', 'room', '{"code":"ABCDE"}')$$, 'no challenge to a blocked player');
select pg_temp.refused($$select public.send_challenge('00000000-0000-0000-0000-0000000000d0', 'course', '{"code":"bad!"}')$$, 'invalid course code refused');
create temp table ch (k text, id uuid);
grant all on ch to public;
insert into ch select 'course', public.send_challenge(:D, 'course', '{"code":"HLLYWD","name":"The Hollywood Open"}');
insert into ch select 'room', public.send_challenge(:D, 'room', '{"code":"QQQQQ","mode":"Quick Duel"}');
select pg_temp.ok((select count(*) from public.challenges) = 2, 'C challenges D twice');
reset role;
set role service_role;
-- A two-player duel in room QQQQQ: hole 1 C wins (2 v 3), hole 2 tie (3 v 3); then D wins match play in room MMMMM.
select public.record_game(:C, '{"attempt_key":"QQQQQ-1:1:0:pc","mode":"duel","room_code":"QQQQQ","round":1,"hole_count":1,"strokes":2,"par":5,"completed":true,"players":2,"finished_at":"2026-12-23T10:00:00Z"}');
select public.record_game(:D, '{"attempt_key":"QQQQQ-1:1:0:pd","mode":"duel","room_code":"QQQQQ","round":1,"hole_count":1,"strokes":3,"par":5,"completed":true,"players":2,"finished_at":"2026-12-23T10:00:01Z"}');
select public.record_game(:C, '{"attempt_key":"QQQQQ-1:1:1:pc","mode":"duel","room_code":"QQQQQ","round":1,"hole_count":1,"strokes":3,"par":5,"completed":true,"players":2,"finished_at":"2026-12-23T10:01:00Z"}');
select public.record_game(:D, '{"attempt_key":"QQQQQ-1:1:1:pd","mode":"duel","room_code":"QQQQQ","round":1,"hole_count":1,"strokes":3,"par":5,"completed":true,"players":2,"finished_at":"2026-12-23T10:01:01Z"}');
select public.record_game(:C, '{"attempt_key":"MMMMM-1:1:pc","mode":"match","room_code":"MMMMM","round":1,"hole_count":9,"strokes":30,"par":45,"completed":true,"players":2,"outcome":"loss","finished_at":"2026-12-23T11:00:00Z"}');
select public.record_game(:D, '{"attempt_key":"MMMMM-1:1:pd","mode":"match","room_code":"MMMMM","round":1,"hole_count":9,"strokes":31,"par":45,"completed":true,"players":2,"outcome":"win","finished_at":"2026-12-23T11:00:01Z"}');
-- Repeats are ignored.
select public.record_game(:D, '{"attempt_key":"MMMMM-1:1:pd","mode":"match","room_code":"MMMMM","round":1,"hole_count":9,"strokes":31,"par":45,"completed":true,"players":2,"outcome":"win","finished_at":"2026-12-23T11:00:01Z"}');
-- E played in another room at the same time: never part of C and D's record.
select public.record_game(:E, '{"attempt_key":"ZZZZZ-1:1:0:pe","mode":"duel","room_code":"ZZZZZ","round":1,"hole_count":1,"strokes":1,"par":5,"completed":true,"players":2,"finished_at":"2026-12-23T10:00:00Z"}');
-- The course challenge: D then C play the Hollywood Open (C 80, D 85: C wins).
select public.record_game(:D, '{"attempt_key":"CRSD1-1:1:pd","mode":"course","course_code":"HLLYWD","hole_count":18,"strokes":85,"par":100,"completed":true,"players":1,"finished_at":"2030-01-01T09:00:00Z"}');
select public.record_game(:C, '{"attempt_key":"CRSC1-1:1:pc","mode":"course","course_code":"HLLYWD","hole_count":18,"strokes":80,"par":100,"completed":true,"players":1,"finished_at":"2030-01-01T10:00:00Z"}');
reset role;
select pg_temp.ok((select status from public.challenges c join ch on ch.id = c.id where ch.k = 'room') = 'completed', 'room challenge completed by both results');
select pg_temp.ok((select status from public.challenges c join ch on ch.id = c.id where ch.k = 'course') = 'completed', 'course challenge completed by both results');
select pg_temp.ok((select count(*) from public.notifications where kind = 'challenge_done') = 4, 'both players told each challenge is done');

set role authenticated;
select pg_temp.as_user(:C);
create temp table hh as select public.head_to_head(:D) as v;
select pg_temp.ok((select (v ->> 'played')::int from hh) = 4, 'head to head: 4 results (2 duel holes, match, course)');
select pg_temp.ok((select (v ->> 'wins')::int = 2 and (v ->> 'losses')::int = 1 and (v ->> 'draws')::int = 1 from hh), 'wins, losses and draws from verified results');
select pg_temp.ok((select (v -> 'by_mode' -> 'match' ->> 'losses')::int = 1 and (v -> 'by_mode' -> 'duel' ->> 'played')::int = 2 from hh), 'split by mode; match play by its result');
select pg_temp.ok((select v -> 'streak' ->> 'who' = 'me' and (v -> 'streak' ->> 'n')::int = 1 from hh), 'current streak');
select pg_temp.as_user(:D);
select pg_temp.ok((public.head_to_head(:C) ->> 'wins')::int = 1 and (public.head_to_head(:C) ->> 'losses')::int = 2, 'the same record from the other side');
select pg_temp.ok(public.head_to_head(:E) ->> 'played' = '0', 'no shared games with E: empty record');
select pg_temp.refused($$update public.challenges set status = 'completed'$$, 'D edits a challenge directly');
select pg_temp.refused($$delete from public.notifications$$, 'D deletes notifications directly');
select public.read_notifications();
select pg_temp.ok((public.my_social() ->> 'unread')::int = 0, 'notifications marked read');
select pg_temp.ok(jsonb_array_length(public.my_challenges()) = 2 and public.my_challenges() -> 0 -> 'theirs' is not null, 'challenge list shows both results');

-- ---------- Removing a friend; deleting an account ----------
select pg_temp.ok(public.remove_friend(:C) = 'none', 'D removes C');
select pg_temp.ok(public.player_profile('cat') ->> 'relation' = 'none', 'no longer friends');
reset role;
delete from auth.users where id = '00000000-0000-0000-0000-0000000000c0';
select pg_temp.ok(not exists (select 1 from public.challenges where '00000000-0000-0000-0000-0000000000c0' in (from_user, to_user))
  and not exists (select 1 from public.notifications where actor = '00000000-0000-0000-0000-0000000000c0')
  and not exists (select 1 from public.blocks where blocker = '00000000-0000-0000-0000-0000000000c0'), 'deleting an account removes its social data');
\echo 'All Clubhouse tests passed'
