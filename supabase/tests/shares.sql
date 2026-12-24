-- Shared challenge links: a sender (S), a recipient who beats them (R), a friends-only stranger (P),
-- a blocked player (B) and an anonymous visitor.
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

\set S '''00000000-0000-0000-0000-0000000005a0'''
\set R '''00000000-0000-0000-0000-0000000005b0'''
\set P '''00000000-0000-0000-0000-0000000005c0'''
\set B '''00000000-0000-0000-0000-0000000005d0'''
insert into auth.users (id, email) values (:S, 's@example.com'), (:R, 'r@example.com'), (:P, 'p@example.com'), (:B, 'b@example.com');
update public.profiles set username = 'sal', display_name = 'Sal' where id = :S;
update public.profiles set username = 'rob', display_name = 'Rob' where id = :R;
update public.profiles set username = 'pia', display_name = 'Pia', stats_visibility = 'friends' where id = :P;
update public.profiles set username = 'ben', display_name = 'Ben' where id = :B;
insert into public.blocks (blocker, blocked) values (:S, :B);

-- The sender plays Daily #30 (5 strokes) and shares it.
select public.record_game(:S, '{"attempt_key":"sh-s1","mode":"daily","daily_number":30,"hole_count":1,"strokes":5,"par":5,"completed":true,"finished_at":"2026-12-30T09:00:00Z"}');
set role authenticated;
select pg_temp.as_user(:S);
select public.my_share_token() as tok \gset
select pg_temp.ok(:'tok' ~ '^[a-z0-9]{10}$' and public.my_share_token() = :'tok', 'each player has one stable, opaque share token');
select pg_temp.ok(public.claim_share(:'tok', 'daily', '30') = 'ignored', 'opening your own link records nothing');
reset role;

-- Recipients open the link.
set role authenticated;
select pg_temp.as_user(:R);
select pg_temp.ok(public.claim_share(:'tok', 'daily', '30') = 'ok', 'a signed-in recipient is recorded against the link');
select pg_temp.ok(public.claim_share(:'tok', 'daily', '30') = 'known', 'once per recipient');
select pg_temp.refused($$select public.claim_share('x', 'daily', 'abc')$$, 'an invalid challenge is refused');
select pg_temp.ok(public.claim_share('nosuchtoken', 'daily', '30') = 'ignored', 'an unknown token records nothing');
select pg_temp.refused($$select * from public.share_entries$$, 'share entries are not readable directly');
select pg_temp.refused($$select * from public.share_tokens$$, 'tokens are not readable directly');
select pg_temp.as_user(:P);
select pg_temp.ok(public.claim_share(:'tok', 'daily', '30') = 'ok', 'friends-only player recorded');
select pg_temp.as_user(:B);
select pg_temp.ok(public.claim_share(:'tok', 'daily', '30') = 'ignored', 'a blocked player is never recorded');
reset role;

-- Before anyone finishes: opened, nothing finished, no notification.
set role authenticated;
select pg_temp.as_user(:S);
select pg_temp.ok((public.my_shared_results() -> 0 ->> 'opened')::int = 2 and (public.my_shared_results() -> 0 ->> 'finished')::int = 0, 'sender sees who opened it');
reset role;

-- R finishes in 4 (beats the sender); a later replay never replaces the first result.
select public.record_game(:R, '{"attempt_key":"sh-r1","mode":"daily","daily_number":30,"hole_count":1,"strokes":4,"par":5,"completed":true,"finished_at":"2026-12-30T10:00:00Z"}');
select public.record_game(:R, '{"attempt_key":"sh-r2","mode":"daily","daily_number":30,"hole_count":1,"strokes":3,"par":5,"completed":true,"finished_at":"2026-12-30T11:00:00Z"}');
select public.record_game(:P, '{"attempt_key":"sh-p1","mode":"daily","daily_number":30,"hole_count":1,"strokes":6,"par":5,"completed":true,"finished_at":"2026-12-30T10:30:00Z"}');
select public.record_game(:R, '{"attempt_key":"sh-r3","mode":"daily","daily_number":31,"hole_count":1,"strokes":2,"par":5,"completed":true,"finished_at":"2026-12-31T10:00:00Z"}');
select pg_temp.ok((select count(*) from public.notifications where user_id = :S and kind = 'share_beat' and actor = :R and ref = 'daily:30') = 1,
  'the sender hears that R beat their score');
select pg_temp.ok(not exists (select 1 from public.notifications where user_id = :S and actor = :P), 'no notification about a player whose results are private to the sender');
select pg_temp.ok((select count(*) from public.notifications where user_id = :S and kind like 'share_%') = 1, 'one notification per recipient; other Dailies are not attributed');

set role authenticated;
select pg_temp.as_user(:S);
select public.my_shared_results('daily', '30') -> 0 as res \gset
select pg_temp.ok((:'res'::jsonb -> 'players' -> 0 -> 'player' ->> 'username') = 'rob' and (:'res'::jsonb -> 'players' -> 0 ->> 'strokes')::int = 4,
  'the sender sees R''s first verified result (4), not the replay');
select pg_temp.ok(jsonb_array_length(:'res'::jsonb -> 'players') = 1 and (:'res'::jsonb ->> 'hidden')::int = 1, 'a friends-only stranger is counted, never shown');
select pg_temp.ok((:'res'::jsonb -> 'mine' ->> 'strokes')::int = 5, 'the sender''s own score is included');
select pg_temp.ok(not (:'res'::text ~* '(start_actor|target_actor|connections|@example)'), 'no routes, actors or e-mail addresses');
select pg_temp.as_user(:R);
select pg_temp.ok(public.my_shared_results() = '[]', 'a recipient sees nothing of the sender''s other recipients');
reset role;

-- Playing first, opening the link afterwards: the first verified result still counts.
select public.record_game(:R, '{"attempt_key":"sh-r4","mode":"course","course_code":"TSTSHR","hole_count":9,"strokes":40,"par":45,"completed":true,"finished_at":"2026-12-30T12:00:00Z"}');
set role authenticated;
select pg_temp.as_user(:R);
select pg_temp.ok(public.claim_share(:'tok', 'course', 'TSTSHR') = 'ok', 'a course link opened after playing');
select pg_temp.as_user(:S);
select pg_temp.ok((public.my_shared_results('course', 'TSTSHR') -> 0 -> 'players' -> 0 ->> 'strokes')::int = 40
  and exists (select 1 from public.notifications where user_id = :S and kind = 'share_done' and ref = 'course:TSTSHR'), 'attached at once; sender told (they hadn''t played it)');
reset role;

-- Visitors can't use any of it.
set role anon;
select pg_temp.as_user('');
select pg_temp.refused($$select public.my_share_token()$$, 'visitors have no token');
select pg_temp.refused($$select public.claim_share('abc', 'daily', '30')$$, 'visitors cannot claim');
select pg_temp.refused($$select public.my_shared_results()$$, 'visitors cannot read results');
reset role;

-- Leaderboards are unchanged: Daily #30 ranks first attempts only.
select pg_temp.ok((public.leaderboard('daily', '30') -> 'rows' -> 0 ->> 'score')::int = 4, 'the Daily board still ranks first attempts only');
\echo 'All shared challenge tests passed'
