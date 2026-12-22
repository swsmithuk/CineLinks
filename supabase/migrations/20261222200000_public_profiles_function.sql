-- Replace the public_profiles view with a function (clears Supabase's
-- "Security Definer view" warning). Same fields as before: chosen public
-- fields of players who opted in, never e-mail. Safe to run again.

drop view if exists public.public_profiles;

create or replace function public.public_profiles(p_username text default null, p_limit integer default 50, p_offset integer default 0)
returns table (id uuid, username text, display_name text, avatar text, country text, member_since timestamptz, xp integer)
language sql stable security definer set search_path = '' as $$
  select p.id, p.username, p.display_name, p.avatar,
         case when p.show_country then p.country end,
         p.created_at,
         coalesce(pr.xp, 0)::integer
  from public.profiles p
  left join public.player_progress pr on pr.user_id = p.id
  where p.is_public and p.username is not null
    and (p_username is null or p.username = lower(p_username))
  order by p.username
  limit least(greatest(coalesce(p_limit, 50), 1), 100) offset greatest(coalesce(p_offset, 0), 0);
$$;
revoke all on function public.public_profiles(text, integer, integer) from public;
grant execute on function public.public_profiles(text, integer, integer) to anon, authenticated;
