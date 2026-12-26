-- First practice hole: remembered against the account, so a registered player sees the
-- beginner-friendly first hole once, on whichever device they use.
--
-- first_practice() says whether this player has already completed their first practice
-- (or, for players from before this migration, any recorded game). mark_first_practice()
-- records it once; repeated calls change nothing. It awards nothing and has no effect on
-- points, levels, leaderboards or the 6° Handicap.

alter table public.profiles add column if not exists first_practice_at timestamptz;

create or replace function public.first_practice() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('done',
    exists (select 1 from public.profiles where id = auth.uid() and first_practice_at is not null)
    or exists (select 1 from public.games where user_id = auth.uid()));
$$;

create or replace function public.mark_first_practice() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  update public.profiles set first_practice_at = now() where id = auth.uid() and first_practice_at is null;
  return jsonb_build_object('done', true);
end $$;

revoke all on function public.first_practice(), public.mark_first_practice() from public, anon, authenticated;
grant execute on function public.first_practice(), public.mark_first_practice() to authenticated;
