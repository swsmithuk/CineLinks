-- The Daily Screen Test: saved progress per size, awards per player and puzzle (Easy +5, Standard +10,
-- Expert +20, only the difference for a harder size, +5 naming the actor first time: at most 25), the weekly cap,
-- stats and streaks, and who may call what.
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
\set E '''00000000-0000-0000-0000-00000005ee01'''
\set F '''00000000-0000-0000-0000-00000005ef01'''
insert into auth.users (id, email) values (:A, 'sta@example.com'), (:B, 'stb@example.com'), (:C, 'stc@example.com'), (:D, 'std@example.com'), (:E, 'ste@example.com'), (:F, 'stf@example.com');
select public.cl_st_number() as today \gset

select pg_temp.ok(public.cl_st_number('2026-12-25 00:00:00+00') = 1 and public.cl_st_number('2026-12-25 23:59:59+00') = 1
  and public.cl_st_number('2026-12-26 00:00:01+00') = 2, 'puzzle numbers turn at UTC midnight from #1 on 25 December 2026');

-- Saved progress per size, restored on any device; only today's or yesterday's puzzle.
set role authenticated;
select pg_temp.as_user(:A);
select public.st_save(:today, 'UULR', 4200, 5);
select public.st_save(:today, 'LU', 900, 4);
select pg_temp.ok((public.st_me() -> 'sizes' -> '5' ->> 'progress') = 'UULR' and (public.st_me() -> 'sizes' -> '5' ->> 'elapsed_ms')::integer = 4200
  and (public.st_me() -> 'sizes' -> '4' ->> 'progress') = 'LU', 'progress saved separately for Standard and Expert');
select public.st_save(:today, 'UULRDD', 6100);
select pg_temp.ok((public.st_me() -> 'sizes' -> '5' ->> 'progress') = 'UULRDD' and (public.st_me() -> 'sizes' -> '4' ->> 'progress') = 'LU', 'the latest save wins, and the other size keeps its own');
select public.st_save(:today + 5, 'UU', 10, 4);
select pg_temp.refused(format($$select public.st_save(%s, 'UX', 1, 4)$$, :today), 'progress that is not moves');
select pg_temp.refused(format($$select public.st_save(%s, 'U', 1, 6)$$, :today), 'a size that does not exist');
select pg_temp.refused($$select public.cl_st_complete('00000000-0000-0000-0000-00000005ea01', 1, 10, 1000, '', 4)$$, 'players recording their own solve');
select pg_temp.refused($$select public.cl_st_guess('00000000-0000-0000-0000-00000005ea01', 1, true, false)$$, 'players recording their own guess');
select pg_temp.refused($$update public.screen_tests set identified = true$$, 'players editing their record');
select pg_temp.refused($$select * from public.screen_tests$$, 'reading the table directly');
reset role;
select pg_temp.ok(not exists (select 1 from public.screen_tests where number = :today + 5), 'only today''s (or yesterday''s) puzzle is saved');
set role anon;
select pg_temp.refused(format($$select public.st_save(%s, 'U', 1, 4)$$, :today), 'visitors saving progress');
select pg_temp.refused($$select public.st_me()$$, 'visitors reading a record');
reset role;

-- Guessing before solving is refused. Standard first: +10; then Expert: +10 more; Standard again: nothing.
select pg_temp.refused(format($$select public.cl_st_guess(%L, %s, true, false)$$, :A, :today), 'guessing before solving');
select public.cl_st_complete(:A, :today, 80, 60000, 'UDLR', 4) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'first')::boolean and (:'r'::jsonb ->> 'awarded')::integer = 10 and (:'r'::jsonb -> 'sizes' -> '4' ->> 'solved')::boolean
  and (:'r'::jsonb -> 'sizes' -> '4' ->> 'moves')::integer = 80 and (:'r'::jsonb -> 'sizes' -> '4' ->> 'progress') = 'UDLR'
  and (:'r'::jsonb -> 'sizes' -> '5' ->> 'progress') = 'UULRDD', 'Standard solved: +10 PP, moves and time recorded, Expert progress untouched');
select public.cl_st_complete(:A, :today, 60, 50000, '', 4) as r \gset
select pg_temp.ok(not (:'r'::jsonb ->> 'first')::boolean and (:'r'::jsonb ->> 'awarded')::integer = 0 and (:'r'::jsonb -> 'sizes' -> '4' ->> 'moves')::integer = 80,
  'solving Standard again awards nothing and keeps the first result');
select public.cl_st_complete(:A, :today, 212, 185000, 'UDLRUD', 5) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'awarded')::integer = 10 and pg_temp.pp(:A, 'screen_test_up', :today) = 10 and (:'r'::jsonb ->> 'earned')::integer = 20
  and (:'r'::jsonb -> 'sizes' -> '5' ->> 'moves')::integer = 212, 'then Expert: only the difference, +10 (20 in all)');
select public.cl_st_complete(:A, :today, 150, 90000, '', 5) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'awarded')::integer = 0 and (select count(*) from public.pp_events where user_id = :A and reason like 'screen_test%') = 2,
  'a second Expert solve awards nothing');
set role authenticated;
select pg_temp.as_user(:A);
select public.st_save(:today, 'UUU', 1, 5);
select pg_temp.ok((public.st_me() -> 'sizes' -> '5' ->> 'progress') = 'UDLRUD' and (public.st_me() ->> 'solved')::boolean, 'a solved puzzle is not reopened by a late save');
reset role;

-- Easy (3 × 3): its own progress; Easy +5, then Standard +5, then Expert +10, naming +5: 25 in all.
set role authenticated;
select pg_temp.as_user(:F);
select public.st_save(:today, 'DR', 700, 3);
select public.st_save(:today, 'D', 300, 4);
select pg_temp.ok((public.st_me() -> 'sizes' -> '3' ->> 'progress') = 'DR' and (public.st_me() -> 'sizes' -> '4' ->> 'progress') = 'D', 'Easy progress saved separately');
reset role;
select public.cl_st_complete(:F, :today, 20, 15000, 'RD', 3) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'awarded')::integer = 5 and pg_temp.pp(:F, 'screen_test', :today) = 5 and (:'r'::jsonb -> 'sizes' -> '3' ->> 'solved')::boolean
  and (:'r'::jsonb -> 'sizes' -> '4' ->> 'progress') = 'D', 'Easy solved: +5 PP, Standard progress untouched');
select public.cl_st_complete(:F, :today, 80, 60000, '', 4) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'awarded')::integer = 5 and (:'r'::jsonb ->> 'earned')::integer = 10, 'then Standard: +5 more (10 in all)');
select public.cl_st_complete(:F, :today, 200, 160000, '', 5) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'awarded')::integer = 10 and (:'r'::jsonb ->> 'earned')::integer = 20, 'then Expert: +10 more (20 in all)');
select public.cl_st_guess(:F, :today, true, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 5 and (:'r'::jsonb ->> 'earned')::integer = 25 and (select count(*) from public.pp_events where user_id = :F and reason = 'screen_test_id') = 1,
  'naming first time: +5 once (25, the maximum)');
select pg_temp.refused(format($$select public.cl_st_complete(%L, %s, 1, 1, '', 6)$$, :F, :today), 'a size that does not exist');

-- Expert first: +20; Standard afterwards adds nothing.
select public.cl_st_complete(:E, :today, 300, 200000, '', 5) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'awarded')::integer = 20 and pg_temp.pp(:E, 'screen_test', :today) = 20, 'Expert first: +20 PP');
select public.cl_st_complete(:E, :today, 90, 70000, '', 4) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'first')::boolean and (:'r'::jsonb ->> 'awarded')::integer = 0 and (:'r'::jsonb ->> 'earned')::integer = 20
  and (:'r'::jsonb -> 'sizes' -> '4' ->> 'solved')::boolean, 'then Standard: recorded, no more PP');
select public.cl_st_complete(:E, :today, 15, 9000, '', 3) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'first')::boolean and (:'r'::jsonb ->> 'awarded')::integer = 0 and (:'r'::jsonb ->> 'earned')::integer = 20
  and (:'r'::jsonb -> 'sizes' -> '3' ->> 'solved')::boolean, 'and Easy: recorded, no more PP');

-- Naming the actor: +5 only at the first attempt, once a puzzle (both sizes share the question).
select public.cl_st_guess(:A, :today, true, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 5 and (:'r'::jsonb ->> 'identified')::boolean and (:'r'::jsonb ->> 'earned')::integer = 25,
  'named at the first attempt: +5 PP (the maximum, 25, earned in all)');
select public.cl_st_guess(:A, :today, true, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 0 and (:'r'::jsonb ->> 'guesses')::integer = 1, 'naming again changes nothing');
select pg_temp.ok((select bool_and(named and identified) from public.screen_tests where user_id = :A and number = :today), 'the answer is kept for both sizes');

select public.cl_st_complete(:B, :today, 300, 400000, '', 4) \gset
select public.cl_st_guess(:B, :today, false, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 0 and not (:'r'::jsonb ->> 'named')::boolean, 'a wrong first guess: no bonus, still to name');
select public.cl_st_complete(:B, :today, 500, 500000, '', 5) \gset
select public.cl_st_guess(:B, :today, true, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 0 and (:'r'::jsonb ->> 'named')::boolean and not (:'r'::jsonb ->> 'identified')::boolean
  and pg_temp.pp(:B, 'screen_test_id', :today) is null, 'right at the second attempt (after solving the other size too): named, no bonus');

select public.cl_st_complete(:C, :today, 100, 60000, '', 5) \gset
select public.cl_st_guess(:C, :today, false, true) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'named')::boolean and not (:'r'::jsonb ->> 'identified')::boolean and (:'r'::jsonb ->> 'guesses')::integer = 0, 'asking for the answer: revealed, no bonus');
select public.cl_st_guess(:C, :today, true, false) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'bonus')::integer = 0, 'no bonus after the answer was shown');

-- The weekly cap applies; missed days cost nothing.
insert into public.pp_events (user_id, week, kind, reason, ref, requested, amount, balance)
values (:D, public.cl_week(), 'participation', 'test_fill', 'w', 344, 344, 344);
select public.cl_st_complete(:D, :today, 200, 100000, '', 4) as r \gset
select pg_temp.ok((:'r'::jsonb ->> 'awarded')::integer = (public.cl_pp_cfg() ->> 'weekly_cap')::integer - 344
  and pg_temp.pp(:D, 'screen_test', :today) = (:'r'::jsonb ->> 'awarded')::integer, 'the weekly PP cap limits the award');
select pg_temp.ok(not exists (select 1 from public.pp_events where reason like 'screen_test%' and amount < 0), 'no deductions for the Screen Test');
select pg_temp.ok((select coalesce(sum(amount), 0) from public.pp_events where reason like 'screen_test%' and ref = :today::text group by user_id order by 1 desc limit 1) <= 25,
  'never more than 25 PP a puzzle');
select pg_temp.ok(not exists (select 1 from public.handicap_history h join auth.users u on u.id = h.user_id where u.email like 'st_@example.com'), 'no handicap effect');

-- Stats: per-size bests, puzzles solved and streaks, as of a given day (puzzles 100, 99 and 97 solved).
insert into public.screen_tests (user_id, number, size, moves, ms, solved_at, identified)
values (:C, 100, 5, 250, 150000, now(), true), (:C, 100, 4, 70, 40000, now(), true), (:C, 98, 3, 20, 9000, now(), false), (:C, 99, 4, 90, 50000, now(), false), (:C, 97, 5, 400, 500000, now(), false);
select public.cl_st_stats(:C, 100) as st \gset
select pg_temp.ok((:'st'::jsonb ->> 'streak')::integer = 4 and (:'st'::jsonb ->> 'best_streak')::integer = 4 and (:'st'::jsonb ->> 'solved')::integer = 5
  and (:'st'::jsonb -> 'sizes' -> '3' ->> 'best_moves')::integer = 20 and (:'st'::jsonb -> 'sizes' -> '3' ->> 'solved')::integer = 1
  and (:'st'::jsonb -> 'sizes' -> '5' ->> 'best_ms')::integer = 60000 and (:'st'::jsonb -> 'sizes' -> '5' ->> 'best_moves')::integer = 100
  and (:'st'::jsonb -> 'sizes' -> '4' ->> 'best_ms')::integer = 40000 and (:'st'::jsonb -> 'sizes' -> '4' ->> 'best_moves')::integer = 70
  and (:'st'::jsonb -> 'sizes' -> '4' ->> 'solved')::integer = 2 and (:'st'::jsonb ->> 'identified')::integer = 1,
  'stats: puzzles solved, best time and fewest moves for each size, current and best streak');
select pg_temp.ok((public.cl_st_stats(:C, 101) ->> 'streak')::integer = 4, 'the streak still counts while today is unplayed');
select pg_temp.ok((public.cl_st_stats(:C, 102) ->> 'streak')::integer = 0 and (public.cl_st_stats(:C, 102) ->> 'best_streak')::integer = 4, 'a missed day ends the streak (best kept)');
set role authenticated;
select pg_temp.as_user(:A);
select pg_temp.ok((public.st_me() -> 'stats' ->> 'solved')::integer = 1 and (public.st_me() -> 'stats' ->> 'streak')::integer = 1, 'a player reads their own record');
reset role;

\echo screen test: all passed
