-- The Daily Screen Test: saved progress, one award per player and puzzle (+10 solving, +5 naming the
-- actor at the first attempt), the weekly cap, stats and streaks, and who may call what.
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
create or replace function pg_temp.pp(u uuid, r text, n integer) returns integer language sql as $$
  select amount from public.pp_events where user_id = u and reason = r and ref = n::text
$$;
grant execute on all functions in schema pg_temp to public;

\set A '''00000000-0000-0000-0000-00000005ea01'''
\set B '''00000000-0000-0000-0000-00000005eb01'''
\set C '''00000000-0000-0000-0000-00000005ec01'''
\set D '''00000000-0000-0000-0000-00000005ed01'''
insert into auth.users (id, email) values (:A, 'sta@example.com'), (:B, 'stb@example.com'), (:C, 'stc@example.com'), (:D, 'std@example.com');
select public.cl_st_number() as today \gset

select pg_temp.ok(public.cl_st_number('2026-12-25 00:00:00+00') = 1 and public.cl_st_number('2026-12-25 23:59:59+00') = 1
  and public.cl_st_number('2026-12-26 00:00:01+00') = 2, 'puzzle numbers turn at UTC midnight from #1 on 25 December 2026');

-- Saved progress, restored on any device; only today's or yesterday's puzzle.
set role authenticated;
select pg_temp.as_user(:A);
select public.st_save(:today, 'UULR', 4200);
select pg_temp.ok((public.st_me() ->> 'progress') = 'UULR' and (public.st_me() ->> 'elapsed_ms')::integer = 4200, 'progress saved and read back');
select public.st_save(:today, 'UULRDD', 6100);
select pg_temp.ok((public.st_me() ->> 'progress') = 'UULRDD', 'the latest save wins');
select public.st_save(:today + 5, 'UU', 10);
select pg_temp.refused(format($$select public.st_save(%s, 'UX', 1)$$, :today), 'progress that is not moves');
select pg_temp.refused($$select public.cl_st_complete('00000000-0000-0000-0000-00000005ea01', 1, 10, 1000)$$, 'players recording their own solve');
select pg_temp.refused($$select public.cl_st_guess('00000000-0000-0000-0000-00000005ea01', 1, true, false)$$, 'players recording their own guess');
select pg_temp.refused($$update public.screen_tests set identified = true$$, 'players editing their record');
select pg_temp.refused($$select * from public.screen_tests$$, 'reading the table directly');
reset role;
select pg_temp.ok(not exists (select 1 from public.screen_tests where number = :today + 5), 'only today''s (or yesterday''s) puzzle is saved');
set role anon;
select pg_temp.refused(format($$select public.st_save(%s, 'U', 1)$$, :today), 'visitors saving progress');
select pg_temp.refused($$select public.st_me()$$, 'visitors reading a record');
reset role;

-- Guessing before solving is refused; solving awards +10 once.
select pg_temp.refused(format($$select public.cl_st_guess(%L, %s, true, false)$$, :A, :today), 'guessing before solving');
select public.cl_st_complete(:A, :today, 212, 185000, 'UDLR') as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'first')::boolean and (:'r'::jsonb ->> 'awarded')::integer = 10 and (:'r'::jsonb ->> 'solved')::boolean
  and (:'r'::jsonb ->> 'moves')::integer = 212 and (:'r'::jsonb ->> 'progress') = 'UDLR', 'solving: +10 PP, moves and time recorded, the solved moves kept');
select public.cl_st_complete(:A, :today, 150, 90000) as r \gset
select pg_temp.ok(not (:'r'::jsonb ->> 'first')::boolean and (:'r'::jsonb ->> 'awarded')::integer = 0 and (:'r'::jsonb ->> 'moves')::integer = 212
  and (select count(*) from public.pp_events where user_id = :A and reason = 'screen_test') = 1, 'a second solve awards nothing and keeps the first result');
set role authenticated;
select pg_temp.as_user(:A);
select public.st_save(:today, 'UUU', 1);
select pg_temp.ok((public.st_me() ->> 'progress') = 'UDLR' and (public.st_me() ->> 'solved')::boolean, 'a solved puzzle is not reopened by a late save');
reset role;

-- Naming the actor: +5 only at the first attempt.
select public.cl_st_guess(:A, :today, true, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 5 and (:'r'::jsonb ->> 'identified')::boolean and (:'r'::jsonb ->> 'earned')::integer = 15,
  'named at the first attempt: +5 PP (15 earned in all)');
select public.cl_st_guess(:A, :today, true, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 0 and (:'r'::jsonb ->> 'guesses')::integer = 1, 'naming again changes nothing');

select public.cl_st_complete(:B, :today, 300, 400000) \gset
select public.cl_st_guess(:B, :today, false, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 0 and not (:'r'::jsonb ->> 'named')::boolean, 'a wrong first guess: no bonus, still to name');
select public.cl_st_guess(:B, :today, true, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 0 and (:'r'::jsonb ->> 'named')::boolean and not (:'r'::jsonb ->> 'identified')::boolean
  and pg_temp.pp(:B, 'screen_test_id', :today) is null, 'right at the second attempt: named, no bonus');

select public.cl_st_complete(:C, :today, 100, 60000) \gset
select public.cl_st_guess(:C, :today, false, true) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'named')::boolean and not (:'r'::jsonb ->> 'identified')::boolean and (:'r'::jsonb ->> 'guesses')::integer = 0, 'asking for the answer: revealed, no bonus');
select public.cl_st_guess(:C, :today, true, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 0, 'no bonus after the answer was shown');

-- The weekly cap applies; missed days cost nothing.
insert into public.pp_events (user_id, week, kind, reason, ref, requested, amount, balance)
values (:D, public.cl_week(), 'participation', 'test_fill', 'w', 344, 344, 344);
select public.cl_st_complete(:D, :today, 200, 100000) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'awarded')::integer = (public.cl_pp_cfg() ->> 'weekly_cap')::integer - 344
  and pg_temp.pp(:D, 'screen_test', :today) = (:'r'::jsonb ->> 'awarded')::integer, 'the weekly PP cap limits the award');
select pg_temp.ok(not exists (select 1 from public.pp_events where reason like 'screen_test%' and amount < 0), 'no deductions for the Screen Test');
select pg_temp.ok(not exists (select 1 from public.handicap_history h join auth.users u on u.id = h.user_id where u.email like 'st_@example.com'), 'no handicap effect');

-- Stats: bests, solved count and streaks, as of a given day (puzzles 100, 99 and 97 solved).
insert into public.screen_tests (user_id, number, moves, ms, solved_at, identified)
values (:C, 100, 250, 150000, now(), true), (:C, 99, 180, 120000, now(), false), (:C, 97, 400, 500000, now(), false);
select pg_temp.ok((public.cl_st_stats(:C, 100) ->> 'streak')::integer = 2 and (public.cl_st_stats(:C, 100) ->> 'best_streak')::integer = 2
  and (public.cl_st_stats(:C, 100) ->> 'best_ms')::integer = 60000 and (public.cl_st_stats(:C, 100) ->> 'best_moves')::integer = 100
  and (public.cl_st_stats(:C, 100) ->> 'solved')::integer = 4 and (public.cl_st_stats(:C, 100) ->> 'identified')::integer = 1,
  'stats: solved, best time, fewest moves, current and best streak');
select pg_temp.ok((public.cl_st_stats(:C, 101) ->> 'streak')::integer = 2, 'the streak still counts while today is unplayed');
select pg_temp.ok((public.cl_st_stats(:C, 102) ->> 'streak')::integer = 0 and (public.cl_st_stats(:C, 102) ->> 'best_streak')::integer = 2, 'a missed day ends the streak (best kept)');
set role authenticated;
select pg_temp.as_user(:A);
select pg_temp.ok((public.st_me() -> 'stats' ->> 'solved')::integer = 1 and (public.st_me() -> 'stats' ->> 'streak')::integer = 1, 'a player reads their own record');
reset role;

\echo screen test: all passed
