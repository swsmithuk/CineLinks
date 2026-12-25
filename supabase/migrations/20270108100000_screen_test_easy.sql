-- The Daily Screen Test: a third size, Easy (3 × 3), worth 5 PP for solving.
--
-- Sizes and solving points: Easy 3 × 3 +5, Standard 4 × 4 +10, Expert 5 × 5 +20. Solving a harder size
-- than one already solved earns only the difference (Easy then Standard: +5 then +5; Easy, Standard,
-- Expert: +5, +5, +10); an easier size afterwards adds nothing. Solving is worth at most 20, plus +5
-- once a puzzle for naming the actor at the first attempt: at most 25 a day. Progress, times, moves and
-- personal bests are kept per size. Existing rows and awards are unchanged. Ledger reasons: screen_test
-- (first solve), screen_test_up4 (rising to Standard), screen_test_up (rising to Expert), screen_test_id.

alter table public.screen_tests drop constraint if exists screen_tests_size_check;
alter table public.screen_tests add constraint screen_tests_size_check check (size in (3, 4, 5));

create or replace function public.cl_st_points(p_size integer) returns integer language sql immutable set search_path = '' as $$
  select case p_size when 3 then 5 when 4 then 10 when 5 then 20 else 0 end
$$;

create or replace function public.cl_st_stats(p_user uuid, p_today integer default public.cl_st_number()) returns jsonb language sql stable security definer set search_path = '' as $$
  with s as (select number, size, moves, ms from public.screen_tests where user_id = p_user and solved_at is not null),
  days as (select distinct number from s),
  runs as (select number, number - row_number() over (order by number) as grp from days),
  streaks as (select max(number) as last, count(*)::integer as len from runs group by grp)
  select jsonb_build_object(
    'solved', (select count(*) from days),
    'sizes', jsonb_build_object(
      '3', (select jsonb_build_object('solved', count(*), 'best_ms', min(ms), 'best_moves', min(moves)) from s where size = 3),
      '4', (select jsonb_build_object('solved', count(*), 'best_ms', min(ms), 'best_moves', min(moves)) from s where size = 4),
      '5', (select jsonb_build_object('solved', count(*), 'best_ms', min(ms), 'best_moves', min(moves)) from s where size = 5)),
    'identified', (select count(distinct number) from public.screen_tests where user_id = p_user and identified),
    -- The current streak runs to today or yesterday (today's puzzle may still be ahead).
    'streak', coalesce((select len from streaks where last >= p_today - 1 order by last desc limit 1), 0),
    'best_streak', coalesce((select max(len) from streaks), 0))
$$;

create or replace function public.cl_st_row(p_user uuid, p_number integer) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'number', p_number,
    'sizes', jsonb_build_object(
      '3', (select jsonb_build_object('progress', t.progress, 'elapsed_ms', t.elapsed_ms, 'updated_at', t.updated_at, 'solved', t.solved_at is not null, 'moves', t.moves, 'ms', t.ms)
            from public.screen_tests t where t.user_id = p_user and t.number = p_number and t.size = 3),
      '4', (select jsonb_build_object('progress', t.progress, 'elapsed_ms', t.elapsed_ms, 'updated_at', t.updated_at, 'solved', t.solved_at is not null, 'moves', t.moves, 'ms', t.ms)
            from public.screen_tests t where t.user_id = p_user and t.number = p_number and t.size = 4),
      '5', (select jsonb_build_object('progress', t.progress, 'elapsed_ms', t.elapsed_ms, 'updated_at', t.updated_at, 'solved', t.solved_at is not null, 'moves', t.moves, 'ms', t.ms)
            from public.screen_tests t where t.user_id = p_user and t.number = p_number and t.size = 5)),
    'solved', exists (select 1 from public.screen_tests t where t.user_id = p_user and t.number = p_number and t.solved_at is not null),
    'guesses', coalesce((select max(t.guesses) from public.screen_tests t where t.user_id = p_user and t.number = p_number), 0),
    'identified', coalesce((select bool_or(t.identified) from public.screen_tests t where t.user_id = p_user and t.number = p_number), false),
    'named', coalesce((select bool_or(t.named) from public.screen_tests t where t.user_id = p_user and t.number = p_number), false),
    'earned', (select coalesce(sum(e.amount), 0) from public.pp_events e
                where e.user_id = p_user and e.ref = p_number::text and e.reason in ('screen_test', 'screen_test_up', 'screen_test_up4', 'screen_test_id')))
$$;

create or replace function public.st_save(p_number integer, p_progress text, p_elapsed integer, p_size integer default 5) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := public.cl_me();
begin
  if me is null then raise exception 'Sign in to save your progress' using errcode = '42501'; end if;
  if p_size not in (3, 4, 5) then raise exception 'Choose Easy, Standard or Expert' using errcode = '22023'; end if;
  if p_number not between public.cl_st_number() - 1 and public.cl_st_number() then return; end if;
  if p_progress !~ '^[UDLR]*$' or length(p_progress) > 20000 then raise exception 'Invalid progress' using errcode = '22023'; end if;
  insert into public.screen_tests (user_id, number, size, progress, elapsed_ms)
  values (me, p_number, p_size, p_progress, least(greatest(coalesce(p_elapsed, 0), 0), 86400000))
  on conflict (user_id, number, size) do update set progress = excluded.progress, elapsed_ms = excluded.elapsed_ms, updated_at = now()
    where public.screen_tests.solved_at is null;
end $$;

create or replace function public.cl_st_complete(p_user uuid, p_number integer, p_moves integer, p_ms integer, p_progress text default '', p_size integer default 5) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare first boolean; amt integer; before integer; after integer;
begin
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'No such player' using errcode = '22023'; end if;
  if p_size not in (3, 4, 5) then raise exception 'Choose Easy, Standard or Expert' using errcode = '22023'; end if;
  perform 1 from public.profiles where id = p_user for update; -- one award at a time per player
  select coalesce(max(public.cl_st_points(size)), 0) into before from public.screen_tests
   where user_id = p_user and number = p_number and solved_at is not null;
  insert into public.screen_tests (user_id, number, size) values (p_user, p_number, p_size) on conflict do nothing;
  update public.screen_tests set solved_at = now(), moves = p_moves, ms = p_ms, progress = coalesce(p_progress, ''), updated_at = now()
   where user_id = p_user and number = p_number and size = p_size and solved_at is null;
  first := found;
  after := greatest(before, public.cl_st_points(p_size));
  if first and after > before then
    amt := public.cl_pp_add(p_user, 'participation', case when before = 0 then 'screen_test' when p_size = 5 then 'screen_test_up' else 'screen_test_up4' end,
                            p_number::text, after - before, null, now(), true, null);
  end if;
  return public.cl_st_row(p_user, p_number) || jsonb_build_object('first', first, 'awarded', coalesce(amt, 0), 'stats', public.cl_st_stats(p_user));
end $$;
