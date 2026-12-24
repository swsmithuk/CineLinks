-- Privacy foundations: which versions of the Terms of Use and Privacy Policy
-- each player accepted, a copy of everything stored about a player (access
-- requests), and account deletion that hands groups over properly.

-- ---------- Policy acceptance ----------
create table if not exists public.policy_acceptances (
  user_id uuid not null references public.profiles (id) on delete cascade,
  document text not null check (document in ('terms', 'privacy')),
  version text not null check (version ~ '^[0-9a-z.-]{1,20}$'),
  accepted_at timestamptz not null default now(),
  primary key (user_id, document, version)
);
alter table public.policy_acceptances enable row level security;
revoke all on public.policy_acceptances from anon, authenticated;
grant select on public.policy_acceptances to authenticated;
drop policy if exists "own acceptances" on public.policy_acceptances;
create policy "own acceptances" on public.policy_acceptances for select to authenticated using (user_id = (select auth.uid()));

create or replace function public.cl_accept(p_user uuid, p_terms text, p_privacy text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_terms ~ '^[0-9a-z.-]{1,20}$' then
    insert into public.policy_acceptances (user_id, document, version) values (p_user, 'terms', p_terms) on conflict do nothing;
  end if;
  if p_privacy ~ '^[0-9a-z.-]{1,20}$' then
    insert into public.policy_acceptances (user_id, document, version) values (p_user, 'privacy', p_privacy) on conflict do nothing;
  end if;
end $$;
revoke all on function public.cl_accept(uuid, text, text) from public, anon, authenticated;

-- Sign-up records the versions the player agreed to on the form (sent with the sign-up request).
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, nullif(left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 30), ''))
  on conflict (id) do nothing;
  insert into public.player_progress (user_id) values (new.id) on conflict (user_id) do nothing;
  perform public.cl_accept(new.id, new.raw_user_meta_data ->> 'terms_version', new.raw_user_meta_data ->> 'privacy_version');
  return new;
end $$;

-- A signed-in player accepts updated versions (or accepts for the first time, for accounts made earlier).
create or replace function public.accept_policies(p_terms text, p_privacy text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.cl_accept(public.cl_me(), p_terms, p_privacy);
end $$;
grant execute on function public.accept_policies(text, text) to authenticated;
revoke execute on function public.accept_policies(text, text) from anon;

-- ---------- Access: a copy of everything stored about the signed-in player ----------
create or replace function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := public.cl_me();
begin
  return jsonb_build_object(
    'exported_at', now(),
    'account', (select jsonb_strip_nulls(jsonb_build_object('id', j -> 'id', 'email', j -> 'email', 'created_at', j -> 'created_at',
                  'email_confirmed_at', j -> 'email_confirmed_at', 'last_sign_in_at', j -> 'last_sign_in_at'))
                from (select to_jsonb(a) j from auth.users a where a.id = u) x),
    'profile', (select to_jsonb(p) from public.profiles p where p.id = u),
    'progress', (select to_jsonb(p) from public.player_progress p where p.user_id = u),
    'policy_acceptances', (select coalesce(jsonb_agg(to_jsonb(x) - 'user_id'), '[]') from public.policy_acceptances x where x.user_id = u),
    'games', (select coalesce(jsonb_agg(to_jsonb(g) || jsonb_build_object('holes', (select coalesce(jsonb_agg(to_jsonb(h) - 'game_id'), '[]') from public.game_holes h where h.game_id = g.id)) order by g.finished_at), '[]')
              from public.games g where g.user_id = u),
    'daily_results', (select coalesce(jsonb_agg(to_jsonb(x) - 'user_id'), '[]') from public.daily_results x where x.user_id = u),
    'xp_events', (select coalesce(jsonb_agg(to_jsonb(x) - 'user_id'), '[]') from public.xp_events x where x.user_id = u),
    'achievements', (select coalesce(jsonb_agg(to_jsonb(x) - 'user_id'), '[]') from public.player_achievements x where x.user_id = u),
    'weekly_wins', (select coalesce(jsonb_agg(to_jsonb(x) - 'user_id'), '[]') from public.weekly_winners x where x.user_id = u),
    'saved_courses', (select coalesce(jsonb_agg(to_jsonb(x) - 'user_id'), '[]') from public.saved_courses x where x.user_id = u),
    'games_in_progress', (select coalesce(jsonb_agg(to_jsonb(x) - 'user_id'), '[]') from public.active_games x where x.user_id = u),
    'linked_devices', (select coalesce(jsonb_agg(jsonb_build_object('device_hash', x.device_hash)), '[]') from public.player_devices x where x.user_id = u),
    'imports', (select coalesce(jsonb_agg(to_jsonb(x) - 'user_id'), '[]') from public.local_imports x where x.user_id = u),
    'friends', (select coalesce(jsonb_agg(jsonb_build_object('player', public.cl_card(case when f.requester = u then f.addressee else f.requester end), 'status', f.status, 'requested_by_me', f.requester = u, 'since', f.created_at)), '[]')
                from public.friendships f where u in (f.requester, f.addressee)),
    'blocked', (select coalesce(jsonb_agg(jsonb_build_object('player', public.cl_card(b.blocked), 'at', b.created_at)), '[]') from public.blocks b where b.blocker = u),
    'reports_made', (select coalesce(jsonb_agg(jsonb_build_object('reason', r.reason, 'details', r.details, 'status', r.status, 'at', r.created_at)), '[]') from public.reports r where r.reporter = u),
    'challenges', (select coalesce(jsonb_agg(to_jsonb(c) - 'from_user' - 'to_user' || jsonb_build_object('sent', c.from_user = u)), '[]') from public.challenges c where u in (c.from_user, c.to_user)),
    'notifications', (select coalesce(jsonb_agg(to_jsonb(n) - 'user_id'), '[]') from public.notifications n where n.user_id = u),
    'groups', (select coalesce(jsonb_agg(jsonb_build_object('name', l.name, 'role', case when l.owner = u then 'owner' else m.role end, 'joined_at', m.joined_at)), '[]')
               from public.league_members m join public.leagues l on l.id = m.league_id where m.user_id = u),
    'group_challenges_sent', (select coalesce(jsonb_agg(to_jsonb(c) - 'from_user'), '[]') from public.group_challenges c where c.from_user = u),
    'group_shares', (select coalesce(jsonb_agg(to_jsonb(s) - 'user_id'), '[]') from public.group_shares s where s.user_id = u)
  );
end $$;
grant execute on function public.export_my_data() to authenticated;
revoke execute on function public.export_my_data() from anon;

-- ---------- Deletion ----------
-- Called by the Worker (service role) just before the account is deleted. Groups the
-- player owns pass to an admin or the longest-standing member, or close if empty;
-- open group-challenge entries are dropped. Everything else goes by cascade when the
-- account is deleted (reports keep only their reason, with the reporter removed).
-- Returns the player's linked device keys (hashed), so the community route database
-- can unlink them too.
create or replace function public.cl_prepare_delete(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare g uuid; devices jsonb;
begin
  for g in select league_id from public.league_members where user_id = p_user loop
    delete from public.league_members where league_id = g and user_id = p_user;
    delete from public.group_challenge_entries e using public.group_challenges c
     where e.challenge_id = c.id and c.group_id = g and c.status = 'open' and e.user_id = p_user and e.game_id is null;
    if not exists (select 1 from public.league_members where league_id = g) then
      delete from public.leagues where id = g;
    elsif (select owner from public.leagues where id = g) = p_user then
      update public.leagues set owner = (select user_id from public.league_members where league_id = g order by (role = 'admin') desc, joined_at limit 1) where id = g;
    end if;
  end loop;
  -- Groups the player owned without being a member (none expected) are closed.
  delete from public.leagues l where l.owner = p_user and not exists (select 1 from public.league_members m where m.league_id = l.id);
  select coalesce(jsonb_agg(device_hash), '[]') into devices
    from (select device_hash from public.player_devices where user_id = p_user union select device_hash from public.local_imports where user_id = p_user) d;
  return jsonb_build_object('devices', devices);
end $$;
revoke all on function public.cl_prepare_delete(uuid) from public, anon, authenticated;
grant execute on function public.cl_prepare_delete(uuid) to service_role;
