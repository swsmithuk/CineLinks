-- Groups: private leagues grown into persistent Clubhouse groups.
--
-- The existing tables are extended, not copied: every league is now a group,
-- with the same id, members, invite code (/l/CODE links keep working) and
-- weekly points table. Added: an icon, admins, direct invitations from friends,
-- removal with an optional ban, a revocable invite link, group challenges to a
-- practice pair, a course or a live room (entries come from verified results,
-- exactly as for one-to-one challenges), spoiler-free shares of a verified
-- result, an activity feed, records and reports.
--
-- Every table is private: RLS lets members read their own groups' rows and
-- nothing is writable directly; all changes go through the functions below,
-- which check membership and admin rights on the server.

-- ---------- Groups (the leagues tables) ----------
alter table public.leagues add column if not exists icon text not null default 'medal';
alter table public.leagues drop constraint if exists leagues_icon_check;
alter table public.leagues add constraint leagues_icon_check
  check (icon in ('medal', 'trophy', 'clapperboard', 'popcorn', 'film', 'star', 'crown', 'flame', 'rocket', 'ghost', 'drama', 'gem', 'music', 'heart', 'flag', 'target'));
alter table public.league_members add column if not exists role text not null default 'member';
alter table public.league_members drop constraint if exists league_members_role_check;
alter table public.league_members add constraint league_members_role_check check (role in ('admin', 'member'));

-- Direct invitations (a member invites a friend); removed-and-banned players.
create table if not exists public.group_invites (
  group_id uuid not null references public.leagues (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  invited_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);
create index if not exists group_invites_user on public.group_invites (user_id);
create table if not exists public.group_bans (
  group_id uuid not null references public.leagues (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

-- A challenge to the whole group. Payloads are those of one-to-one challenges.
create table if not exists public.group_challenges (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.leagues (id) on delete cascade,
  from_user uuid references public.profiles (id) on delete set null,
  kind text not null check (kind in ('quick', 'course', 'room')),
  payload jsonb not null,
  status text not null default 'open' check (status in ('open', 'completed', 'cancelled')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  completed_at timestamptz
);
create index if not exists group_challenges_group on public.group_challenges (group_id, created_at desc);
-- One row per member at the time of the challenge: game_id is their verified result.
create table if not exists public.group_challenge_entries (
  challenge_id uuid not null references public.group_challenges (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  game_id uuid references public.games (id) on delete set null,
  primary key (challenge_id, user_id)
);
create index if not exists group_entries_open on public.group_challenge_entries (user_id) where game_id is null;

-- A verified result shared with a group: the server copies the numbers from the
-- player's own game, so nothing can be made up, and never stores a route.
create table if not exists public.group_shares (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.leagues (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  game_id uuid references public.games (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (group_id, game_id)
);
create index if not exists group_shares_group on public.group_shares (group_id, created_at desc);

alter table public.reports add column if not exists group_id uuid references public.leagues (id) on delete set null;

alter table public.group_invites enable row level security;
alter table public.group_bans enable row level security;
alter table public.group_challenges enable row level security;
alter table public.group_challenge_entries enable row level security;
alter table public.group_shares enable row level security;
revoke all on public.group_invites, public.group_bans, public.group_challenges, public.group_challenge_entries, public.group_shares from anon, authenticated;
grant select on public.group_invites, public.group_challenges, public.group_challenge_entries, public.group_shares to authenticated;

create or replace function public.cl_group_admin(g uuid, u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.leagues where id = g and owner = u)
      or exists (select 1 from public.league_members where league_id = g and user_id = u and role = 'admin')
$$;
revoke all on function public.cl_group_admin(uuid, uuid) from public, anon;

drop policy if exists "group invites" on public.group_invites;
create policy "group invites" on public.group_invites for select to authenticated
  using (user_id = (select auth.uid()) or public.cl_in_league(group_id, (select auth.uid())));
-- group_bans: no policy, so only the functions (and the service role) can read it.
drop policy if exists "group challenges" on public.group_challenges;
create policy "group challenges" on public.group_challenges for select to authenticated using (public.cl_in_league(group_id, (select auth.uid())));
drop policy if exists "group entries" on public.group_challenge_entries;
create policy "group entries" on public.group_challenge_entries for select to authenticated
  using (exists (select 1 from public.group_challenges c where c.id = challenge_id and public.cl_in_league(c.group_id, (select auth.uid()))));
drop policy if exists "group shares" on public.group_shares;
create policy "group shares" on public.group_shares for select to authenticated using (public.cl_in_league(group_id, (select auth.uid())));

-- New kinds of in-app update, linked to their group.
alter table public.notifications add column if not exists group_id uuid references public.leagues (id) on delete cascade;
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('friend_request', 'friend_accepted', 'challenge', 'challenge_done', 'weekly_win', 'league_join',
                  'group_invite', 'group_challenge', 'group_done', 'group_removed'));

create or replace function public.my_notifications()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'at', n.created_at, 'read', n.read_at is not null,
    'actor', case when n.actor is not null then public.cl_card(n.actor) end, 'challenge', n.challenge_id, 'ref', n.ref, 'group', n.group_id) order by n.created_at desc), '[]'::jsonb)
  from (select * from public.notifications where user_id = public.cl_me() order by created_at desc limit 30) n
$$;

-- ---------- Creating, joining and leaving ----------
create or replace function public.cl_group_icon(p text) returns text language sql immutable set search_path = '' as $$
  select case when p in ('medal', 'trophy', 'clapperboard', 'popcorn', 'film', 'star', 'crown', 'flame', 'rocket', 'ghost', 'drama', 'gem', 'music', 'heart', 'flag', 'target') then p else 'medal' end
$$;

create or replace function public.create_group(p_name text, p_icon text default 'medal')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  r := public.create_league(p_name);
  update public.leagues set icon = public.cl_group_icon(p_icon) where id = (r ->> 'id')::uuid;
  return r || jsonb_build_object('icon', public.cl_group_icon(p_icon));
end $$;

create or replace function public.update_group(p_id uuid, p_name text, p_icon text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if not public.cl_group_admin(p_id, v_me) then raise exception 'Only the group''s admins can change it' using errcode = '42501'; end if;
  if char_length(v_name) not between 3 and 40 then raise exception 'Choose a group name of 3 to 40 characters' using errcode = '22023'; end if;
  update public.leagues set name = v_name, icon = public.cl_group_icon(p_icon) where id = p_id;
end $$;

-- What an invite shows before joining (also to visitors): name, icon and size only.
create or replace function public.league_preview(p_code text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', l.name, 'code', l.code, 'icon', l.icon, 'members', (select count(*) from public.league_members m where m.league_id = l.id),
    'member', auth.uid() is not null and public.cl_in_league(l.id, auth.uid()), 'id', case when public.cl_in_league(l.id, auth.uid()) then l.id end)
  from public.leagues l where l.code = upper(p_code)
$$;

create or replace function public.cl_join_group(l public.leagues, v_me uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if public.cl_in_league(l.id, v_me) then return jsonb_build_object('id', l.id, 'name', l.name, 'code', l.code); end if;
  if exists (select 1 from public.group_bans where group_id = l.id and user_id = v_me) then raise exception 'You can''t join this group' using errcode = '42501'; end if;
  if (select count(*) from public.league_members where league_id = l.id) >= 50 then raise exception 'This group is full (50 players)' using errcode = '54000'; end if;
  if (select count(*) from public.league_members where user_id = v_me) >= 20 then raise exception 'You can be in up to 20 groups' using errcode = '54000'; end if;
  if l.owner is not null and public.cl_blocked(v_me, l.owner) then raise exception 'You can''t join this group' using errcode = '42501'; end if;
  insert into public.league_members (league_id, user_id) values (l.id, v_me);
  delete from public.group_invites where group_id = l.id and user_id = v_me;
  delete from public.notifications where user_id = v_me and kind = 'group_invite' and group_id = l.id;
  if l.owner is not null and l.owner <> v_me then
    insert into public.notifications (user_id, kind, actor, ref, group_id) values (l.owner, 'league_join', v_me, l.name, l.id);
  end if;
  return jsonb_build_object('id', l.id, 'name', l.name, 'code', l.code);
end $$;
revoke all on function public.cl_join_group(public.leagues, uuid) from public, anon, authenticated;

create or replace function public.join_league(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); l public.leagues;
begin
  select * into l from public.leagues where code = upper(coalesce(p_code, ''));
  if l.id is null then raise exception 'No group has that code. The link may have been replaced.' using errcode = 'P0002'; end if;
  return public.cl_join_group(l, v_me);
end $$;

-- A member invites a friend; the friend accepts (or declines) from the Clubhouse.
create or replace function public.invite_to_group(p_id uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); l public.leagues;
begin
  select * into l from public.leagues where id = p_id;
  if l.id is null or not public.cl_in_league(p_id, v_me) then raise exception 'You are not in this group' using errcode = '42501'; end if;
  if public.cl_relation(v_me, p_user) <> 'friends' then raise exception 'You can invite your friends' using errcode = '42501'; end if;
  if public.cl_in_league(p_id, p_user) then return; end if;
  if exists (select 1 from public.group_bans where group_id = p_id and user_id = p_user) then raise exception 'That player can''t join this group' using errcode = '42501'; end if;
  if l.owner is not null and public.cl_blocked(p_user, l.owner) then raise exception 'That player can''t join this group' using errcode = '42501'; end if;
  if (select count(*) from public.group_invites where invited_by = v_me and created_at > now() - interval '1 day') >= 40 then
    raise exception 'That''s a lot of invitations for one day. Please try again tomorrow.' using errcode = '54000';
  end if;
  insert into public.group_invites (group_id, user_id, invited_by) values (p_id, p_user, v_me) on conflict do nothing;
  if found then
    insert into public.notifications (user_id, kind, actor, ref, group_id) values (p_user, 'group_invite', v_me, l.name, p_id);
  end if;
end $$;

create or replace function public.respond_group_invite(p_id uuid, p_accept boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); l public.leagues;
begin
  if not exists (select 1 from public.group_invites where group_id = p_id and user_id = v_me) then raise exception 'That invitation is no longer open' using errcode = 'P0002'; end if;
  if not p_accept then
    delete from public.group_invites where group_id = p_id and user_id = v_me;
    delete from public.notifications where user_id = v_me and kind = 'group_invite' and group_id = p_id;
    return null;
  end if;
  select * into l from public.leagues where id = p_id;
  return public.cl_join_group(l, v_me);
end $$;

-- Admins cancel any pending invitation; the inviter may cancel their own.
create or replace function public.cancel_group_invite(p_id uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  delete from public.group_invites where group_id = p_id and user_id = p_user and (invited_by = v_me or public.cl_group_admin(p_id, v_me));
  if not found then raise exception 'You can''t cancel that invitation' using errcode = '42501'; end if;
  delete from public.notifications where user_id = p_user and kind = 'group_invite' and group_id = p_id;
end $$;

-- Replaces the invite code: the old link and code stop working at once.
create or replace function public.reset_group_link(p_id uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); v_code text;
begin
  if not public.cl_group_admin(p_id, v_me) then raise exception 'Only the group''s admins can replace the link' using errcode = '42501'; end if;
  v_code := public.cl_new_code();
  update public.leagues set code = v_code where id = p_id;
  return v_code;
end $$;

-- Admins remove members (the owner can also remove admins); a ban stops them rejoining.
create or replace function public.remove_group_member(p_id uuid, p_user uuid, p_ban boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); l public.leagues;
begin
  select * into l from public.leagues where id = p_id;
  if l.id is null or not public.cl_group_admin(p_id, v_me) then raise exception 'Only the group''s admins can remove members' using errcode = '42501'; end if;
  if p_user = v_me then raise exception 'Use Leave group instead' using errcode = '22023'; end if;
  if p_user = l.owner then raise exception 'The group''s owner can''t be removed' using errcode = '42501'; end if;
  if public.cl_group_admin(p_id, p_user) and l.owner is distinct from v_me then raise exception 'Only the owner can remove an admin' using errcode = '42501'; end if;
  delete from public.league_members where league_id = p_id and user_id = p_user;
  delete from public.group_challenge_entries e using public.group_challenges c
   where e.challenge_id = c.id and c.group_id = p_id and c.status = 'open' and e.user_id = p_user and e.game_id is null;
  if p_ban then insert into public.group_bans (group_id, user_id) values (p_id, p_user) on conflict do nothing; end if;
  insert into public.notifications (user_id, kind, ref) values (p_user, 'group_removed', l.name);
end $$;

create or replace function public.unban_group_member(p_id uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.cl_group_admin(p_id, public.cl_me()) then raise exception 'Only the group''s admins can do that' using errcode = '42501'; end if;
  delete from public.group_bans where group_id = p_id and user_id = p_user;
end $$;

create or replace function public.set_group_admin(p_id uuid, p_user uuid, p_admin boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select owner from public.leagues where id = p_id) is distinct from public.cl_me() then raise exception 'Only the owner can choose admins' using errcode = '42501'; end if;
  update public.league_members set role = case when p_admin then 'admin' else 'member' end where league_id = p_id and user_id = p_user;
end $$;

-- Leaving hands the group to an admin (or the longest-standing member); the last one out closes it.
create or replace function public.leave_league(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  delete from public.league_members where league_id = p_id and user_id = v_me;
  delete from public.group_challenge_entries e using public.group_challenges c
   where e.challenge_id = c.id and c.group_id = p_id and c.status = 'open' and e.user_id = v_me and e.game_id is null;
  if not exists (select 1 from public.league_members where league_id = p_id) then
    delete from public.leagues where id = p_id;
  elsif (select owner from public.leagues where id = p_id) = v_me then
    update public.leagues set owner = (select user_id from public.league_members where league_id = p_id order by (role = 'admin') desc, joined_at limit 1) where id = p_id;
  end if;
end $$;

create or replace function public.report_group(p_id uuid, p_reason text, p_details text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  if not public.cl_in_league(p_id, v_me) and not exists (select 1 from public.group_invites where group_id = p_id and user_id = v_me) then
    raise exception 'You can only report a group you belong to or were invited to' using errcode = '42501';
  end if;
  if (select count(*) from public.reports where reporter = v_me and created_at > now() - interval '1 day') >= 10 then raise exception 'Thanks, we have your reports' using errcode = '54000'; end if;
  insert into public.reports (reporter, reported, reason, details, group_id)
  values (v_me, (select owner from public.leagues where id = p_id), case when p_reason in ('name', 'cheating', 'harassment') then p_reason else 'other' end, left(p_details, 500), p_id);
end $$;

-- ---------- Group challenges ----------
-- The same payloads and checks as a one-to-one challenge. Every member at the
-- time gets an entry; their first verified result on it after the challenge is
-- sent fills it (the sender's existing result counts, as with friends).
create or replace function public.challenge_group(p_id uuid, p_kind text, p_payload jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); v_payload jsonb; v_id uuid; v_game uuid; l public.leagues;
begin
  select * into l from public.leagues where id = p_id;
  if l.id is null or not public.cl_in_league(p_id, v_me) then raise exception 'You are not in this group' using errcode = '42501'; end if;
  if (select count(*) from public.group_challenges where from_user = v_me and created_at > now() - interval '1 day') >= 20 then
    raise exception 'That''s a lot of group challenges for one day. Please try again tomorrow.' using errcode = '54000';
  end if;
  if p_kind = 'quick' then
    if char_length(p_payload ->> 's') not between 1 and 80 or char_length(p_payload ->> 't') not between 1 and 80
       or coalesce(p_payload ->> 'p', '') !~ '^[3-8]$' then raise exception 'That challenge isn''t valid'; end if;
    v_payload := jsonb_build_object('s', p_payload ->> 's', 't', p_payload ->> 't', 'p', (p_payload ->> 'p')::integer,
      'd', case when p_payload ->> 'd' in ('easy', 'medium', 'hard') then p_payload ->> 'd' else 'medium' end,
      'tm', least(greatest(coalesce((p_payload ->> 'tm')::integer, 0), 0), 300),
      'key', concat_ws('|', p_payload ->> 's', p_payload ->> 't', p_payload ->> 'p'));
    select id into v_game from public.games where user_id = v_me and verification = 'server' and challenge_key = v_payload ->> 'key' order by finished_at desc limit 1;
  elsif p_kind = 'course' then
    if coalesce(p_payload ->> 'code', '') !~ '^[A-HJ-NP-Z2-9]{6}$' then raise exception 'That course code isn''t valid'; end if;
    v_payload := jsonb_build_object('code', p_payload ->> 'code', 'name', left(coalesce(p_payload ->> 'name', p_payload ->> 'code'), 60));
    select id into v_game from public.games where user_id = v_me and verification = 'server' and course_code = v_payload ->> 'code' and completed order by strokes, finished_at limit 1;
  elsif p_kind = 'room' then
    if coalesce(p_payload ->> 'code', '') !~ '^[A-HJ-NP-Z2-9]{5}$' then raise exception 'That game code isn''t valid'; end if;
    v_payload := jsonb_build_object('code', p_payload ->> 'code', 'mode', left(coalesce(p_payload ->> 'mode', 'game'), 30));
  else
    raise exception 'Unknown challenge';
  end if;
  insert into public.group_challenges (group_id, from_user, kind, payload, expires_at)
  values (p_id, v_me, p_kind, v_payload, now() + case when p_kind = 'room' then interval '6 hours' else interval '14 days' end)
  returning id into v_id;
  insert into public.group_challenge_entries (challenge_id, user_id, game_id)
    select v_id, m.user_id, case when m.user_id = v_me then v_game end from public.league_members m where m.league_id = p_id;
  insert into public.notifications (user_id, kind, actor, ref, group_id)
    select m.user_id, 'group_challenge', v_me, l.name, p_id from public.league_members m
    where m.league_id = p_id and m.user_id <> v_me and not public.cl_blocked(m.user_id, v_me);
  return v_id;
end $$;

create or replace function public.cancel_group_challenge(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); c public.group_challenges;
begin
  select * into c from public.group_challenges where id = p_id;
  if c.id is null or c.status <> 'open' or not (c.from_user = v_me or public.cl_group_admin(c.group_id, v_me)) then
    raise exception 'You can''t cancel that challenge' using errcode = '42501';
  end if;
  update public.group_challenges set status = 'cancelled' where id = p_id;
end $$;

-- Each new verified result may complete one-to-one challenges (unchanged) and group entries.
create or replace function public.cl_on_game_groups() returns trigger language plpgsql security definer set search_path = '' as $$
declare c public.group_challenges; l public.leagues;
begin
  if new.verification <> 'server' then return new; end if;
  for c in select gc.* from public.group_challenges gc join public.group_challenge_entries e on e.challenge_id = gc.id
           where e.user_id = new.user_id and e.game_id is null and gc.status = 'open' and gc.expires_at > now()
             and (gc.kind = 'room' or new.finished_at >= gc.created_at)
             and ((gc.kind = 'quick' and gc.payload ->> 'key' = new.challenge_key)
               or (gc.kind = 'course' and gc.payload ->> 'code' = new.course_code)
               or (gc.kind = 'room' and gc.payload ->> 'code' = new.room_code and new.players > 1))
           for update of gc
  loop
    update public.group_challenge_entries set game_id = new.id where challenge_id = c.id and user_id = new.user_id;
    if not exists (select 1 from public.group_challenge_entries where challenge_id = c.id and game_id is null) then
      update public.group_challenges set status = 'completed', completed_at = now() where id = c.id;
      select * into l from public.leagues where id = c.group_id;
      insert into public.notifications (user_id, kind, ref, group_id)
        select e.user_id, 'group_done', l.name, c.group_id from public.group_challenge_entries e where e.challenge_id = c.id;
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.cl_on_game_groups() from public, anon, authenticated;
drop trigger if exists cl_games_groups on public.games;
create trigger cl_games_groups after insert on public.games for each row execute function public.cl_on_game_groups();

-- ---------- Sharing a verified result ----------
-- p_kind: daily (ref: number), weekly (ref: week), course (ref: code), quick (ref: s|t|p), room (ref: room code).
-- The player's own matching verified game is attached; the group sees its numbers, never a route.
create or replace function public.share_to_group(p_id uuid, p_kind text, p_ref text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); v_game uuid;
begin
  if not public.cl_in_league(p_id, v_me) then raise exception 'You are not in this group' using errcode = '42501'; end if;
  select g.id into v_game from public.games g
   where g.user_id = v_me and g.verification = 'server'
     and case p_kind
       when 'daily' then g.daily_number = p_ref::integer and g.mode = 'daily'
       when 'weekly' then g.course_code = public.cl_week_code(p_ref::integer) and g.mode = 'course'
       when 'course' then g.course_code = upper(p_ref) and g.mode = 'course'
       when 'quick' then g.challenge_key = p_ref
       when 'room' then g.room_code = upper(p_ref)
       else false end
   order by g.finished_at desc limit 1;
  if v_game is null then raise exception 'Your result isn''t saved yet. Try again in a moment.' using errcode = 'P0002'; end if;
  if (select count(*) from public.group_shares where user_id = v_me and created_at > now() - interval '1 day') >= 30 then
    raise exception 'That''s a lot of shares for one day' using errcode = '54000';
  end if;
  insert into public.group_shares (group_id, user_id, game_id) values (p_id, v_me, v_game) on conflict do nothing;
end $$;

-- ---------- Reading ----------
create or replace function public.my_groups()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'icon', l.icon, 'code', l.code,
        'owner', l.owner = auth.uid(), 'admin', public.cl_group_admin(l.id, auth.uid()),
        'members', (select count(*) from public.league_members x where x.league_id = l.id),
        'open', (select count(*) from public.group_challenges c join public.group_challenge_entries e on e.challenge_id = c.id
                 where c.group_id = l.id and c.status = 'open' and c.expires_at > now() and e.user_id = auth.uid() and e.game_id is null)) order by m.joined_at)
      from public.league_members m join public.leagues l on l.id = m.league_id where m.user_id = public.cl_me()), '[]'::jsonb),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'icon', l.icon,
        'members', (select count(*) from public.league_members x where x.league_id = l.id), 'by', public.cl_card(i.invited_by)) order by i.created_at desc)
      from public.group_invites i join public.leagues l on l.id = i.group_id where i.user_id = auth.uid()), '[]'::jsonb))
$$;
-- Kept for older pages.
create or replace function public.my_leagues()
returns jsonb language sql stable security definer set search_path = '' as $$ select public.my_groups() -> 'groups' $$;

create or replace function public.cl_entry_json(g uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('strokes', x.strokes, 'par', x.par, 'completed', x.completed) from public.games x where x.id = g
$$;

create or replace function public.group_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); l public.leagues; v_admin boolean;
begin
  select * into l from public.leagues where id = p_id;
  if l.id is null or not public.cl_in_league(p_id, v_me) then raise exception 'You are not in this group' using errcode = '42501'; end if;
  v_admin := public.cl_group_admin(p_id, v_me);
  return jsonb_build_object('id', l.id, 'name', l.name, 'icon', l.icon, 'code', l.code, 'owner', l.owner = v_me, 'admin', v_admin, 'created_at', l.created_at,
    'members', (select coalesce(jsonb_agg(public.cl_card(m.user_id) || jsonb_build_object('role', case when m.user_id = l.owner then 'owner' else m.role end,
                  'me', m.user_id = v_me, 'blocked', public.cl_relation(v_me, m.user_id) = 'blocked', 'friend', public.cl_relation(v_me, m.user_id) = 'friends')
                  order by (m.user_id = l.owner) desc, (m.role = 'admin') desc, m.joined_at), '[]'::jsonb)
                from public.league_members m where m.league_id = p_id),
    'invites', (select coalesce(jsonb_agg(public.cl_card(i.user_id) || jsonb_build_object('by', public.cl_card(i.invited_by), 'mine', i.invited_by = v_me) order by i.created_at desc), '[]'::jsonb)
                from public.group_invites i where i.group_id = p_id),
    'banned', case when v_admin then (select coalesce(jsonb_agg(public.cl_card(b.user_id)), '[]'::jsonb) from public.group_bans b where b.group_id = p_id) else '[]'::jsonb end,
    'table', (select coalesce(jsonb_agg(public.cl_card(t.user_id) || jsonb_build_object('points', t.points, 'played', t.played, 'wins', t.wins,
                'me', t.user_id = v_me) order by t.points desc, t.wins desc, t.played), '[]'::jsonb)
              from public.cl_league_table(p_id) t),
    'challenges', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'payload', c.payload, 'at', c.created_at,
        'status', case when c.status = 'open' and c.expires_at < now() then 'closed' else c.status end, 'expires', c.expires_at,
        'from', public.cl_card(c.from_user), 'mine', c.from_user = v_me,
        'entries', (select coalesce(jsonb_agg(public.cl_card(e.user_id) || jsonb_build_object('me', e.user_id = v_me,
              'result', case when e.game_id is not null then public.cl_entry_json(e.game_id) end)
              order by (e.game_id is null), (select x.completed from public.games x where x.id = e.game_id) desc, (select x.strokes from public.games x where x.id = e.game_id)), '[]'::jsonb)
            from public.group_challenge_entries e where e.challenge_id = c.id)) order by (c.status = 'open' and c.expires_at > now()) desc, c.created_at desc), '[]'::jsonb)
      from (select * from public.group_challenges where group_id = p_id and status <> 'cancelled' order by created_at desc limit 20) c),
    'stats', public.cl_group_stats(p_id));
end $$;

-- Records among the group's members (verified results only).
create or replace function public.cl_group_stats(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with m as (select user_id from public.league_members where league_id = p_id),
  bd as (select d.user_id, d.daily_number, d.strokes, d.par from public.daily_results d join m using (user_id)
         where d.verification = 'server' and d.completed order by d.strokes - d.par, d.created_at limit 1),
  bw as (select g.user_id, g.course_code, g.strokes, g.par from public.games g join m using (user_id)
         where g.verification = 'server' and g.mode = 'course' and g.completed and g.course_code like 'WEEK%' order by g.strokes - g.par, g.finished_at limit 1),
  cw as (select x.user_id, count(*) n from (
           select distinct on (c.id) e.user_id from public.group_challenges c join public.group_challenge_entries e on e.challenge_id = c.id join public.games g on g.id = e.game_id
           where c.group_id = p_id and c.status = 'completed' and g.completed order by c.id, g.strokes, g.finished_at) x
         group by x.user_id order by n desc limit 1)
  select jsonb_build_object(
    'members', (select count(*) from m),
    'dailies', (select count(*) from public.daily_results d join m using (user_id) where d.verification = 'server'),
    'challenges', (select count(*) from public.group_challenges where group_id = p_id and status = 'completed'),
    'best_daily', (select jsonb_build_object('who', public.cl_card(user_id), 'number', daily_number, 'strokes', strokes, 'par', par) from bd),
    'best_weekly', (select jsonb_build_object('who', public.cl_card(user_id), 'code', course_code, 'strokes', strokes, 'par', par) from bw),
    'challenge_wins', (select jsonb_build_object('who', public.cl_card(user_id), 'n', n) from cw))
$$;

-- Recent activity: joins, shared results, group challenges, trophies and weekly wins of
-- members who share their stats (not 'private'). Players the viewer has blocked are left out.
create or replace function public.group_activity(p_id uuid, p_limit integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  if not public.cl_in_league(p_id, v_me) then raise exception 'You are not in this group' using errcode = '42501'; end if;
  return (with m as (
      select lm.user_id, lm.joined_at, p.stats_visibility <> 'private' as open from public.league_members lm join public.profiles p on p.id = lm.user_id
      where lm.league_id = p_id and not exists (select 1 from public.blocks b where b.blocker = v_me and b.blocked = lm.user_id)),
    ev as (
      select m.user_id who, 'join' kind, m.joined_at at, '{}'::jsonb data from m
      union all
      select s.user_id, 'share', s.created_at, jsonb_build_object('mode', g.mode, 'daily', g.daily_number, 'code', g.course_code, 'holes', g.hole_count,
          'strokes', g.strokes, 'par', g.par, 'completed', g.completed, 'players', g.players, 'rank', g.rank)
        from public.group_shares s join m on m.user_id = s.user_id join public.games g on g.id = s.game_id where s.group_id = p_id
      union all
      select c.from_user, 'challenge', c.created_at, jsonb_build_object('kind', c.kind, 'name', coalesce(c.payload ->> 'name', c.payload ->> 'mode'))
        from public.group_challenges c join m on m.user_id = c.from_user where c.group_id = p_id and c.status <> 'cancelled'
      union all
      select null, 'challenge_done', c.completed_at, jsonb_build_object('kind', c.kind, 'name', coalesce(c.payload ->> 'name', c.payload ->> 'mode'))
        from public.group_challenges c where c.group_id = p_id and c.status = 'completed'
      union all
      select a.user_id, 'achievement', a.earned_at, jsonb_build_object('key', a.achievement)
        from public.player_achievements a join m on m.user_id = a.user_id where m.open and a.source = 'server' and a.earned_at > now() - interval '60 days'
      union all
      select ww.user_id, 'weekly_win', public.cl_week_start(ww.week + 1), jsonb_build_object('week', ww.week, 'strokes', ww.strokes, 'par', ww.par)
        from public.weekly_winners ww join m on m.user_id = ww.user_id where m.open)
    select coalesce(jsonb_agg(jsonb_build_object('who', case when ev.who is not null then public.cl_card(ev.who) end, 'kind', ev.kind, 'at', ev.at, 'data', ev.data) order by ev.at desc), '[]'::jsonb)
    from (select * from ev where at <= now() order by at desc limit least(greatest(p_limit, 1), 50)) ev);
end $$;

-- league_detail stays for older pages (and now carries the group fields).
create or replace function public.league_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  return public.group_detail(p_id) || jsonb_build_object('week', public.leaderboard('weekly', null, 'league:' || p_id, 'all', 50));
end $$;

grant execute on function public.create_group(text, text), public.update_group(uuid, text, text), public.invite_to_group(uuid, uuid),
  public.respond_group_invite(uuid, boolean), public.cancel_group_invite(uuid, uuid), public.reset_group_link(uuid),
  public.remove_group_member(uuid, uuid, boolean), public.unban_group_member(uuid, uuid), public.set_group_admin(uuid, uuid, boolean),
  public.report_group(uuid, text, text), public.challenge_group(uuid, text, jsonb), public.cancel_group_challenge(uuid),
  public.share_to_group(uuid, text, text), public.my_groups(), public.group_detail(uuid), public.group_activity(uuid, integer) to authenticated;
revoke execute on function public.create_group(text, text), public.update_group(uuid, text, text), public.invite_to_group(uuid, uuid),
  public.respond_group_invite(uuid, boolean), public.cancel_group_invite(uuid, uuid), public.reset_group_link(uuid),
  public.remove_group_member(uuid, uuid, boolean), public.unban_group_member(uuid, uuid), public.set_group_admin(uuid, uuid, boolean),
  public.report_group(uuid, text, text), public.challenge_group(uuid, text, jsonb), public.cancel_group_challenge(uuid),
  public.share_to_group(uuid, text, text), public.my_groups(), public.group_detail(uuid), public.group_activity(uuid, integer) from anon;
revoke all on function public.cl_group_stats(uuid), public.cl_entry_json(uuid) from public, anon, authenticated;
