-- The Daily Screen Test in two sizes: Standard (4 × 4) and Expert (5 × 5), the same actor for both.
--
-- Progress, times and moves are kept per player, puzzle and size, so switching size loses nothing.
-- Existing rows were all 5 × 5 rounds and become Expert rows. The identification question belongs
-- to the puzzle, not a size: it is asked once, and kept on every row of that puzzle.
-- Player Points: solving Standard +10, Expert +20; solving the second size earns only the difference
-- (Standard then Expert: +10 then +10; Expert first: +20, then Standard +0), so solving is worth at
-- most 20, plus +5 for naming the actor at the first attempt: at most 25 a puzzle. Points already
-- awarded stay as they are.

alter table public.screen_tests add column if not exists size smallint not null default 5;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'screen_tests_size_check') then
    alter table public.screen_tests add constraint screen_tests_size_check check (size in (4, 5));
  end if;
  if exists (select 1 from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
             where c.conname = 'screen_tests_pkey' group by c.conname having count(*) = 2) then
    alter table public.screen_tests drop constraint screen_tests_pkey;
    alter table public.screen_tests add primary key (user_id, number, size);
  end if;
end $$;

-- Solving points by size.
create or replace function public.cl_st_points(p_size integer) returns integer language sql immutable set search_path = '' as $$
  select case p_size when 4 then 10 when 5 then 20 else 0 end
$$;

-- A player's record: puzzles solved (either size), streak of days solved, and per size the number
-- solved and personal bests (fastest time, fewest moves).
create or replace function public.cl_st_stats(p_user uuid, p_today integer default public.cl_st_number()) returns jsonb language sql stable security definer set search_path = '' as $$
  with s as (select number, size, moves, ms from public.screen_tests where user_id = p_user and solved_at is not null),
  days as (select distinct number from s),
  runs as (select number, number - row_number() over (order by number) as grp from days),
  streaks as (select max(number) as last, count(*)::integer as len from runs group by grp)
  select jsonb_build_object(
    'solved', (select count(*) from days),
    'sizes', jsonb_build_object(
      '4', (select jsonb_build_object('solved', count(*), 'best_ms', min(ms), 'best_moves', min(moves)) from s where size = 4),
      '5', (select jsonb_build_object('solved', count(*), 'best_ms', min(ms), 'best_moves', min(moves)) from s where size = 5)),
    'identified', (select count(distinct number) from public.screen_tests where user_id = p_user and identified),
    -- The current streak runs to today or yesterday (today's puzzle may still be ahead).
    'streak', coalesce((select len from streaks where last >= p_today - 1 order by last desc limit 1), 0),
    'best_streak', coalesce((select max(len) from streaks), 0))
$$;

-- One puzzle for a player: each size's progress or finished round, the question, and the PP earned.
create or replace function public.cl_st_row(p_user uuid, p_number integer) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'number', p_number,
    'sizes', jsonb_build_object(
      '4', (select jsonb_build_object('progress', t.progress, 'elapsed_ms', t.elapsed_ms, 'updated_at', t.updated_at, 'solved', t.solved_at is not null, 'moves', t.moves, 'ms', t.ms)
            from public.screen_tests t where t.user_id = p_user and t.number = p_number and t.size = 4),
      '5', (select jsonb_build_object('progress', t.progress, 'elapsed_ms', t.elapsed_ms, 'updated_at', t.updated_at, 'solved', t.solved_at is not null, 'moves', t.moves, 'ms', t.ms)
            from public.screen_tests t where t.user_id = p_user and t.number = p_number and t.size = 5)),
    'solved', exists (select 1 from public.screen_tests t where t.user_id = p_user and t.number = p_number and t.solved_at is not null),
    'guesses', coalesce((select max(t.guesses) from public.screen_tests t where t.user_id = p_user and t.number = p_number), 0),
    'identified', coalesce((select bool_or(t.identified) from public.screen_tests t where t.user_id = p_user and t.number = p_number), false),
    'named', coalesce((select bool_or(t.named) from public.screen_tests t where t.user_id = p_user and t.number = p_number), false),
    'earned', (select coalesce(sum(e.amount), 0) from public.pp_events e
                where e.user_id = p_user and e.ref = p_number::text and e.reason in ('screen_test', 'screen_test_up', 'screen_test_id')))
$$;

-- Save unfinished progress at one size (signed-in players, from any device). The latest save wins.
drop function if exists public.st_save(integer, text, integer);
create or replace function public.st_save(p_number integer, p_progress text, p_elapsed integer, p_size integer default 5) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := public.cl_me();
begin
  if me is null then raise exception 'Sign in to save your progress' using errcode = '42501'; end if;
  if p_size not in (4, 5) then raise exception 'Choose Standard or Expert' using errcode = '22023'; end if;
  if p_number not between public.cl_st_number() - 1 and public.cl_st_number() then return; end if;
  if p_progress !~ '^[UDLR]*$' or length(p_progress) > 20000 then raise exception 'Invalid progress' using errcode = '22023'; end if;
  insert into public.screen_tests (user_id, number, size, progress, elapsed_ms)
  values (me, p_number, p_size, p_progress, least(greatest(coalesce(p_elapsed, 0), 0), 86400000))
  on conflict (user_id, number, size) do update set progress = excluded.progress, elapsed_ms = excluded.elapsed_ms, updated_at = now()
    where public.screen_tests.solved_at is null;
end $$;

-- A checked solution at one size (Worker only), with its moves. The first solve of each size counts;
-- the PP awarded is the rise in the puzzle's solving points (10 for Standard, 20 for Expert).
drop function if exists public.cl_st_complete(uuid, integer, integer, integer, text);
create or replace function public.cl_st_complete(p_user uuid, p_number integer, p_moves integer, p_ms integer, p_progress text default '', p_size integer default 5) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare first boolean; amt integer; before integer; after integer;
begin
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'No such player' using errcode = '22023'; end if;
  if p_size not in (4, 5) then raise exception 'Choose Standard or Expert' using errcode = '22023'; end if;
  perform 1 from public.profiles where id = p_user for update; -- one award at a time per player
  select coalesce(max(public.cl_st_points(size)), 0) into before from public.screen_tests
   where user_id = p_user and number = p_number and solved_at is not null;
  insert into public.screen_tests (user_id, number, size) values (p_user, p_number, p_size) on conflict do nothing;
  update public.screen_tests set solved_at = now(), moves = p_moves, ms = p_ms, progress = coalesce(p_progress, ''), updated_at = now()
   where user_id = p_user and number = p_number and size = p_size and solved_at is null;
  first := found;
  after := greatest(before, public.cl_st_points(p_size));
  if first and after > before then
    amt := public.cl_pp_add(p_user, 'participation', case when before = 0 then 'screen_test' else 'screen_test_up' end,
                            p_number::text, after - before, null, now(), true, null);
  end if;
  return public.cl_st_row(p_user, p_number) || jsonb_build_object('first', first, 'awarded', coalesce(amt, 0), 'stats', public.cl_st_stats(p_user));
end $$;

-- A checked guess (Worker only), after solving either size. Naming the actor at the first attempt:
-- +5 PP, once a puzzle. A wrong guess or asking for the answer first means no bonus.
create or replace function public.cl_st_guess(p_user uuid, p_number integer, p_correct boolean, p_reveal boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g integer; done boolean; amt integer;
begin
  perform 1 from public.screen_tests where user_id = p_user and number = p_number for update;
  if not exists (select 1 from public.screen_tests where user_id = p_user and number = p_number and solved_at is not null) then
    raise exception 'Solve the puzzle first' using errcode = '22023';
  end if;
  select max(guesses), bool_or(named) into g, done from public.screen_tests where user_id = p_user and number = p_number;
  if not done then
    update public.screen_tests set
      guesses = g + case when p_reveal then 0 else 1 end,
      identified = (g = 0 and p_correct and not p_reveal),
      named = (p_correct or p_reveal), updated_at = now()
     where user_id = p_user and number = p_number;
    if g = 0 and p_correct and not p_reveal then
      amt := public.cl_pp_add(p_user, 'performance', 'screen_test_id', p_number::text, 5, null, now(), true, null);
    end if;
  end if;
  return public.cl_st_row(p_user, p_number) || jsonb_build_object('bonus', coalesce(amt, 0), 'stats', public.cl_st_stats(p_user));
end $$;

revoke all on function public.cl_st_points(integer), public.cl_st_stats(uuid, integer), public.cl_st_row(uuid, integer),
  public.cl_st_complete(uuid, integer, integer, integer, text, integer), public.cl_st_guess(uuid, integer, boolean, boolean) from public, anon, authenticated;
grant execute on function public.cl_st_complete(uuid, integer, integer, integer, text, integer), public.cl_st_guess(uuid, integer, boolean, boolean) to service_role;
revoke all on function public.st_save(integer, text, integer, integer) from public, anon;
grant execute on function public.st_save(integer, text, integer, integer) to authenticated;
