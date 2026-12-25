-- The Daily Screen Test: a daily 5 × 5 sliding puzzle of a mystery actor's photo.
--
-- One row per player and puzzle: saved progress (the moves so far, replayed on any device), the
-- finished round (moves and active time) and the identification question. The Worker checks every
-- solution by replaying its moves from the day's scramble and checks every guess against the
-- answer it keeps to itself, then calls cl_st_complete / cl_st_guess with the secret key.
-- Player Points go through the progression ledger (cl_pp_add): +10 for solving ('participation')
-- and +5 for naming the actor at the first attempt ('performance'), once per player and puzzle
-- (pp_events is unique per player, reason and reference) and within the weekly cap. Missing a day
-- costs nothing, and nothing here touches handicaps, Tour points or the Daily Challenge streak.

create table if not exists public.screen_tests (
  user_id uuid not null references public.profiles (id) on delete cascade,
  number integer not null check (number >= 1),
  progress text not null default '' check (progress ~ '^[UDLR]*$' and length(progress) <= 20000),
  elapsed_ms integer not null default 0 check (elapsed_ms >= 0),
  moves integer,
  ms integer,
  solved_at timestamptz,
  guesses smallint not null default 0,
  identified boolean not null default false, -- named correctly at the first attempt
  named boolean not null default false,      -- the answer is known (named or revealed)
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, number)
);
alter table public.screen_tests enable row level security;
-- No policies and no table privileges: players read and write only through the functions below.
revoke all on public.screen_tests from public, anon, authenticated;

-- Puzzle numbers: #1 is 25 December 2026, turning at UTC midnight (src/engine/screentest.ts).
create or replace function public.cl_st_number(t timestamptz default now()) returns integer
language sql immutable set search_path = '' as $$
  select floor(extract(epoch from (t - timestamptz '2026-12-25 00:00:00+00')) / 86400)::integer + 1
$$;

create or replace function public.cl_st_stats(p_user uuid, p_today integer default public.cl_st_number()) returns jsonb language sql stable security definer set search_path = '' as $$
  with s as (select number, moves, ms from public.screen_tests where user_id = p_user and solved_at is not null),
  runs as (select number, number - row_number() over (order by number) as grp from s),
  streaks as (select max(number) as last, count(*)::integer as len from runs group by grp)
  select jsonb_build_object(
    'solved', (select count(*) from s),
    'best_ms', (select min(ms) from s),
    'best_moves', (select min(moves) from s),
    'identified', (select count(*) from public.screen_tests where user_id = p_user and identified),
    -- The current streak runs to today or yesterday (today's puzzle may still be ahead).
    'streak', coalesce((select len from streaks where last >= p_today - 1 order by last desc limit 1), 0),
    'best_streak', coalesce((select max(len) from streaks), 0))
$$;

create or replace function public.cl_st_row(p_user uuid, p_number integer) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'number', p_number,
    'progress', coalesce(t.progress, ''), 'elapsed_ms', coalesce(t.elapsed_ms, 0), 'updated_at', t.updated_at,
    'solved', t.solved_at is not null, 'moves', t.moves, 'ms', t.ms,
    'guesses', coalesce(t.guesses, 0), 'identified', coalesce(t.identified, false), 'named', coalesce(t.named, false),
    'earned', (select coalesce(sum(e.amount), 0) from public.pp_events e
                where e.user_id = p_user and e.ref = p_number::text and e.reason in ('screen_test', 'screen_test_id')))
  from (select 1) x left join public.screen_tests t on t.user_id = p_user and t.number = p_number
$$;

-- Save unfinished progress (signed-in players, from any device). The latest save wins.
create or replace function public.st_save(p_number integer, p_progress text, p_elapsed integer) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := public.cl_me();
begin
  if me is null then raise exception 'Sign in to save your progress' using errcode = '42501'; end if;
  if p_number not between public.cl_st_number() - 1 and public.cl_st_number() then return; end if;
  if p_progress !~ '^[UDLR]*$' or length(p_progress) > 20000 then raise exception 'Invalid progress' using errcode = '22023'; end if;
  insert into public.screen_tests (user_id, number, progress, elapsed_ms)
  values (me, p_number, p_progress, least(greatest(coalesce(p_elapsed, 0), 0), 86400000))
  on conflict (user_id, number) do update set progress = excluded.progress, elapsed_ms = excluded.elapsed_ms, updated_at = now()
    where public.screen_tests.solved_at is null;
end $$;

-- Today's row (or puzzle p_number, today or yesterday) and the player's Screen Test record.
create or replace function public.st_me(p_number integer default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me uuid := public.cl_me(); n integer := coalesce(p_number, public.cl_st_number());
begin
  if me is null then raise exception 'Sign in to see your Screen Test record' using errcode = '42501'; end if;
  if n not between public.cl_st_number() - 1 and public.cl_st_number() then n := public.cl_st_number(); end if;
  return public.cl_st_row(me, n) || jsonb_build_object('stats', public.cl_st_stats(me));
end $$;

-- A checked solution (Worker only), with its moves (kept so the solved puzzle shows on any device).
-- The first one counts: +10 PP, once.
create or replace function public.cl_st_complete(p_user uuid, p_number integer, p_moves integer, p_ms integer, p_progress text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare first boolean; amt integer;
begin
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'No such player' using errcode = '22023'; end if;
  insert into public.screen_tests (user_id, number) values (p_user, p_number) on conflict do nothing;
  update public.screen_tests set solved_at = now(), moves = p_moves, ms = p_ms, progress = coalesce(p_progress, ''), updated_at = now()
   where user_id = p_user and number = p_number and solved_at is null;
  first := found;
  if first then
    amt := public.cl_pp_add(p_user, 'participation', 'screen_test', p_number::text, 10, null, now(), true, null);
  end if;
  return public.cl_st_row(p_user, p_number) || jsonb_build_object('first', first, 'awarded', coalesce(amt, 0), 'stats', public.cl_st_stats(p_user));
end $$;

-- A checked guess (Worker only), after solving. Naming the actor at the first attempt: +5 PP, once.
-- A wrong guess or asking for the answer first means no bonus, however the question ends.
create or replace function public.cl_st_guess(p_user uuid, p_number integer, p_correct boolean, p_reveal boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare t public.screen_tests; amt integer;
begin
  select * into t from public.screen_tests where user_id = p_user and number = p_number for update;
  if t.solved_at is null then raise exception 'Solve the puzzle first' using errcode = '22023'; end if;
  if not t.named then
    update public.screen_tests set
      guesses = guesses + case when p_reveal then 0 else 1 end,
      identified = (t.guesses = 0 and p_correct and not p_reveal),
      named = (p_correct or p_reveal), updated_at = now()
     where user_id = p_user and number = p_number;
    if t.guesses = 0 and p_correct and not p_reveal then
      amt := public.cl_pp_add(p_user, 'performance', 'screen_test_id', p_number::text, 5, null, now(), true, null);
    end if;
  end if;
  return public.cl_st_row(p_user, p_number) || jsonb_build_object('bonus', coalesce(amt, 0), 'stats', public.cl_st_stats(p_user));
end $$;

revoke all on function public.cl_st_stats(uuid, integer), public.cl_st_row(uuid, integer), public.cl_st_complete(uuid, integer, integer, integer, text),
  public.cl_st_guess(uuid, integer, boolean, boolean) from public, anon, authenticated;
grant execute on function public.cl_st_complete(uuid, integer, integer, integer, text), public.cl_st_guess(uuid, integer, boolean, boolean) to service_role;
revoke all on function public.st_save(integer, text, integer), public.st_me(integer) from public, anon;
grant execute on function public.st_save(integer, text, integer), public.st_me(integer) to authenticated;
grant execute on function public.cl_st_number(timestamptz) to anon, authenticated;
