-- Weekly reveals and Perfect Connections (run on the local stack: test/supabase-local.sh).
\set ON_ERROR_STOP 1
begin;
create or replace function pg_temp.eq(got anyelement, want anyelement, what text) returns void language plpgsql as $$
begin
  if got is distinct from want then raise exception 'FAIL %: got %, want %', what, got, want; end if;
  raise notice 'ok  %', what;
end $$;

insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111', 'rv@example.com');
\set u '''11111111-1111-1111-1111-111111111111'''
\set d1 '''aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'''
\set d2 '''bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'''

-- A guest on device 1: one reveal a week; revisiting is free; a second pairing is refused.
select pg_temp.eq((public.cl_reveal(null, :d1, 'a|b', 1, 5) ->> 'ok')::boolean, true, 'guest first reveal');
select pg_temp.eq((public.cl_reveal(null, :d1, 'a|b', 1, 5) ->> 'free')::boolean, true, 'guest revisit is free');
select pg_temp.eq((public.cl_reveal(null, :d1, 'c|d', 1, 5) ->> 'ok')::boolean, false, 'guest limit reached');
select pg_temp.eq((public.cl_reveal_status(null, :d1, 5) ->> 'used')::integer, 1, 'guest used 1');
-- Next week: a fresh allowance (unused reveals never carry forward), and old reveals stay free.
select pg_temp.eq((public.cl_reveal(null, :d1, 'c|d', 1, 6) ->> 'ok')::boolean, true, 'new week, new allowance');
select pg_temp.eq((public.cl_reveal_status(null, :d1, 6) ->> 'used')::integer, 1, 'week 6 used 1');
select pg_temp.eq((public.cl_reveal(null, :d1, 'a|b', 1, 6) ->> 'free')::boolean, true, 'last week''s reveal still free');

-- The guest signs in: device 1 is linked, so its week-6 guest reveal counts (no duplicate allowance).
insert into public.player_devices (user_id, device_hash) values (:u, :d1);
select pg_temp.eq((public.cl_reveal_status(:u, :d1, 6) ->> 'used')::integer, 1, 'guest reveal counts for the account');
select pg_temp.eq((public.cl_reveal(:u, :d1, 'c|d', 5, 6) ->> 'free')::boolean, true, 'guest-revealed pairing free for the account');
select pg_temp.eq((public.cl_reveal(:u, :d1, 'e|f', 5, 6) ->> 'used')::integer, 2, 'account reveal 2 of 5');
-- Another device (not yet linked) signed in to the same account: the same count, everywhere.
select pg_temp.eq((public.cl_reveal_status(:u, :d2, 6) ->> 'used')::integer, 2, 'cross-device count');
select pg_temp.eq((public.cl_reveal(:u, :d2, 'e|f', 5, 6) ->> 'free')::boolean, true, 'revealed on one device, free on another');
select public.cl_reveal(:u, :d2, 'g|h', 5, 6), public.cl_reveal(:u, :d2, 'i|j', 5, 6), public.cl_reveal(:u, :d2, 'k|l', 5, 6);
select pg_temp.eq((public.cl_reveal(:u, :d2, 'm|n', 5, 6) ->> 'ok')::boolean, false, 'account limit of 5');
select pg_temp.eq((select count(*)::integer from public.solution_reveals where user_id = :u and week = 6), 4, 'only granted reveals stored');
-- Players can't read or write reveals directly, or call the Worker's functions.
set local role authenticated;
do $$ begin
  begin perform * from public.solution_reveals; raise exception 'FAIL: reveals readable'; exception when insufficient_privilege then raise notice 'ok  reveals not readable'; end;
  begin perform public.cl_reveal(null, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'x|y', 99, 6); raise exception 'FAIL: cl_reveal callable';
  exception when insufficient_privilege then raise notice 'ok  cl_reveal not callable'; end;
  begin perform public.cl_record_perfect('11111111-1111-1111-1111-111111111111', '[]'); raise exception 'FAIL: cl_record_perfect callable';
  exception when insufficient_privilege then raise notice 'ok  cl_record_perfect not callable'; end;
end $$;
reset role;

-- Perfect Connections: first result per pairing counts; streaks; milestones.
select public.cl_record_perfect(:u, '[{"pair":"p|1","perfect":true,"n":0},{"pair":"p|2","perfect":true,"n":1},{"pair":"p|3","perfect":false,"n":2}]');
select public.cl_record_perfect(:u, '[{"pair":"p|3","perfect":true,"n":0}]'); -- a replay: ignored
select public.cl_record_perfect(:u, '[{"pair":"p|4","perfect":true,"n":0}]');
select pg_temp.eq((select count(*)::integer from public.perfect_holes where user_id = :u and perfect), 3, 'replayed pairing not counted');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', true);
select pg_temp.eq(public.my_perfect_stats(), '{"total":3,"eligible":4,"best_streak":2,"streak":1}'::jsonb, 'stats');
reset role;
select public.cl_record_perfect(:u, (select jsonb_agg(jsonb_build_object('pair', 'q|' || i, 'perfect', true, 'n', i)) from generate_series(1, 7) i));
select pg_temp.eq((select count(*)::integer from public.player_achievements where user_id = :u and achievement = 'perfect_10'), 1, 'milestone 10');
select pg_temp.eq((public.cl_record_perfect(:u, '[]') -> 'achievements'), '[]'::jsonb, 'milestone awarded once');
rollback;
