-- The Daily Screen Test: points for the first difficulty completed each day only, and no naming question.
--
-- Solving awards Easy +5, Standard +10 or Expert +20 for the first size completed that day; other sizes
-- stay playable for fun and personal records and award nothing more. The actor identification question
-- and its +5 bonus are retired: the name is shown on completion. Points already earned (including any
-- earlier upgrade or naming awards) are kept; saved progress and records are unchanged.

create or replace function public.cl_st_complete(p_user uuid, p_number integer, p_moves integer, p_ms integer, p_progress text default '', p_size integer default 5) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare first boolean; amt integer; earlier boolean;
begin
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'No such player' using errcode = '22023'; end if;
  if p_size not in (3, 4, 5) then raise exception 'Choose Easy, Standard or Expert' using errcode = '22023'; end if;
  perform 1 from public.profiles where id = p_user for update; -- one award at a time per player
  earlier := exists (select 1 from public.screen_tests where user_id = p_user and number = p_number and solved_at is not null);
  insert into public.screen_tests (user_id, number, size) values (p_user, p_number, p_size) on conflict do nothing;
  update public.screen_tests set solved_at = now(), moves = p_moves, ms = p_ms, progress = coalesce(p_progress, ''), updated_at = now()
   where user_id = p_user and number = p_number and size = p_size and solved_at is null;
  first := found;
  if first and not earlier then
    amt := public.cl_pp_add(p_user, 'participation', 'screen_test', p_number::text, public.cl_st_points(p_size), null, now(), true, null);
  end if;
  return public.cl_st_row(p_user, p_number) || jsonb_build_object('first', first, 'awarded', coalesce(amt, 0), 'stats', public.cl_st_stats(p_user));
end $$;

-- The naming question is retired: guessing no longer awards anything.
create or replace function public.cl_st_guess(p_user uuid, p_number integer, p_correct boolean, p_reveal boolean default false) returns jsonb
language sql security definer set search_path = '' as $$ select public.cl_st_row(p_user, p_number) || jsonb_build_object('bonus', 0) $$;

revoke all on function public.cl_st_complete(uuid, integer, integer, integer, text, integer) from public, anon, authenticated;
grant execute on function public.cl_st_complete(uuid, integer, integer, integer, text, integer) to service_role;
revoke all on function public.cl_st_guess(uuid, integer, boolean, boolean) from public, anon, authenticated;
grant execute on function public.cl_st_guess(uuid, integer, boolean, boolean) to service_role;
