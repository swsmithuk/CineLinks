-- 6° to the pin Clubhouse: friends, blocks, reports, notifications, direct
-- challenges, public profiles and head-to-head records.
-- Run in the Supabase SQL Editor after the earlier migrations. Safe to run again.
--
-- Security model (as before): row-level security on every table; players act
-- only through the functions below, which take the player from auth.uid()
-- (never from a parameter), so nobody can act for someone else. Head-to-head
-- records are worked out from server-verified game results only.

-- ---------- Public profiles: a function, not a view (also in 20261222200000) ----------
drop view if exists public.public_profiles;

-- ---------- Privacy settings ----------
alter table public.profiles add column if not exists discoverable boolean not null default true;
alter table public.profiles add column if not exists stats_visibility text not null default 'public';
do $$ begin
  alter table public.profiles add constraint profiles_stats_visibility check (stats_visibility in ('public', 'friends', 'private'));
exception when duplicate_object then null; end $$;
grant update (discoverable, stats_visibility) on public.profiles to authenticated;

-- Games from the same room and round share a match key (the attempt key without the player).
alter table public.games add column if not exists match_key text generated always as (regexp_replace(attempt_key, ':[^:]*$', '')) stored;
create index if not exists games_match on public.games (match_key, user_id);
create index if not exists games_room on public.games (room_code, user_id) where room_code is not null;

-- ---------- Tables ----------
create table if not exists public.friendships (
  requester uuid not null references public.profiles (id) on delete cascade,
  addressee uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  primary key (requester, addressee),
  check (requester <> addressee)
);
create unique index if not exists friendships_pair on public.friendships (least(requester, addressee), greatest(requester, addressee));
create index if not exists friendships_addressee on public.friendships (addressee, status);

create table if not exists public.blocks (
  blocker uuid not null references public.profiles (id) on delete cascade,
  blocked uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);

-- Reports: written by players, read only by moderators (the service role / dashboard).
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter uuid references public.profiles (id) on delete set null,
  reported uuid references public.profiles (id) on delete set null,
  reason text not null check (reason in ('name', 'cheating', 'harassment', 'other')),
  details text check (char_length(details) <= 500),
  status text not null default 'open' check (status in ('open', 'reviewed', 'actioned')),
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('friend_request', 'friend_accepted', 'challenge', 'challenge_done')),
  actor uuid references public.profiles (id) on delete cascade,
  challenge_id uuid,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user on public.notifications (user_id, created_at desc);

create table if not exists public.challenges (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references public.profiles (id) on delete cascade,
  to_user uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('quick', 'course', 'room')),
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'declined', 'cancelled', 'completed')),
  from_game uuid references public.games (id) on delete set null,
  to_game uuid references public.games (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  completed_at timestamptz,
  check (from_user <> to_user)
);
create index if not exists challenges_to on public.challenges (to_user, status);
create index if not exists challenges_from on public.challenges (from_user, status);

alter table public.friendships enable row level security;
alter table public.blocks enable row level security;
alter table public.reports enable row level security;
alter table public.notifications enable row level security;
alter table public.challenges enable row level security;
revoke all on public.friendships, public.blocks, public.reports, public.notifications, public.challenges from anon, authenticated;
-- Players may read rows about themselves; every change goes through the functions.
grant select on public.friendships, public.blocks, public.notifications, public.challenges to authenticated;
drop policy if exists "own friendships" on public.friendships;
create policy "own friendships" on public.friendships for select to authenticated
  using ((select auth.uid()) in (requester, addressee));
drop policy if exists "own blocks" on public.blocks;
create policy "own blocks" on public.blocks for select to authenticated using (blocker = (select auth.uid()));
drop policy if exists "own notifications" on public.notifications;
create policy "own notifications" on public.notifications for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "own challenges" on public.challenges;
create policy "own challenges" on public.challenges for select to authenticated
  using ((select auth.uid()) in (from_user, to_user));
-- reports: no policies at all, so only the service role can read them.

-- ---------- Helpers (internal) ----------
create or replace function public.cl_me() returns uuid language plpgsql stable set search_path = '' as $$
declare v uuid := auth.uid();
begin
  if v is null or not exists (select 1 from public.profiles where id = v) then
    raise exception 'Please sign in' using errcode = '28000';
  end if;
  return v;
end $$;

create or replace function public.cl_blocked(a uuid, b uuid) returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.blocks where (blocker = a and blocked = b) or (blocker = b and blocked = a))
$$;

create or replace function public.cl_relation(me uuid, other uuid) returns text language sql stable set search_path = '' as $$
  select case
    when me is null then 'guest'
    when me = other then 'self'
    when exists (select 1 from public.blocks where blocker = me and blocked = other) then 'blocked'
    else coalesce((select case when f.status = 'accepted' then 'friends' when f.requester = me then 'pending_out' else 'pending_in' end
                   from public.friendships f
                   where least(f.requester, f.addressee) = least(me, other) and greatest(f.requester, f.addressee) = greatest(me, other)), 'none')
  end
$$;

create or replace function public.cl_notify(p_user uuid, p_kind text, p_actor uuid, p_challenge uuid default null)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, kind, actor, challenge_id) values (p_user, p_kind, p_actor, p_challenge)
$$;

create or replace function public.cl_card(p uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', pr.id, 'username', pr.username, 'display_name', pr.display_name, 'avatar', pr.avatar,
    'xp', coalesce(pp.xp, 0), 'finished', coalesce(pp.holes_completed, 0), 'rounds', coalesce(pp.rounds, 0))
  from public.profiles pr left join public.player_progress pp on pp.user_id = pr.id where pr.id = p
$$;

revoke all on function public.cl_me(), public.cl_blocked(uuid, uuid), public.cl_relation(uuid, uuid),
  public.cl_notify(uuid, text, uuid, uuid), public.cl_card(uuid) from public, anon, authenticated;

-- ---------- Public profiles and search ----------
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

-- One player's profile, limited by their privacy settings and the viewer's relationship.
create or replace function public.player_profile(p_username text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  p public.profiles;
  pp public.player_progress;
  v_rel text;
  v_stats boolean;
  v_out jsonb;
begin
  select * into p from public.profiles where username = lower(p_username);
  if p.id is null then return null; end if;
  if v_me is not null and v_me <> p.id and public.cl_blocked(v_me, p.id) then return null; end if;
  v_rel := public.cl_relation(v_me, p.id);
  if not (p.discoverable or v_rel in ('self', 'friends', 'pending_in', 'pending_out')) then return null; end if;
  v_stats := v_rel = 'self' or p.stats_visibility = 'public' or (p.stats_visibility = 'friends' and v_rel = 'friends');
  select * into pp from public.player_progress where user_id = p.id;
  v_out := jsonb_build_object(
    'id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar', p.avatar,
    'country', case when p.show_country then p.country end, 'member_since', p.created_at,
    'xp', coalesce(pp.xp, 0), 'relation', v_rel, 'stats_visible', v_stats,
    'achievements', coalesce((select jsonb_agg(jsonb_build_object('key', a.achievement, 'provisional', a.provisional) order by a.earned_at desc)
                              from public.player_achievements a where a.user_id = p.id and a.source = 'server'), '[]'));
  if v_stats then
    v_out := v_out || jsonb_build_object(
      'stats', jsonb_build_object('finished', pp.holes_completed, 'strokes', pp.strokes_completed, 'aces', pp.aces, 'eagles', pp.eagles,
        'birdies', pp.birdies, 'rounds', pp.rounds, 'under_par_rounds', pp.under_par_rounds, 'daily_streak', pp.daily_streak,
        'best_streak', pp.best_streak, 'multiplayer_games', pp.multiplayer_games, 'multiplayer_wins', pp.multiplayer_wins),
      'form', coalesce((select jsonb_agg(d order by f) from (select g.strokes - g.par as d, g.finished_at as f from public.games g
                          where g.user_id = p.id and g.verification = 'server' and g.hole_count = 1 and g.completed
                          order by g.finished_at desc limit 10) x), '[]'),
      'best', jsonb_build_object(
        'nine', (select jsonb_build_object('strokes', strokes, 'par', par) from public.games where user_id = p.id and verification = 'server' and completed and hole_count = 9 order by strokes, finished_at limit 1),
        'eighteen', (select jsonb_build_object('strokes', strokes, 'par', par) from public.games where user_id = p.id and verification = 'server' and completed and hole_count = 18 order by strokes, finished_at limit 1)),
      'recent', coalesce((select jsonb_agg(jsonb_build_object('mode', mode, 'strokes', strokes, 'par', par, 'completed', completed, 'holes', hole_count,
                            'outcome', outcome, 'daily', daily_number, 'course', course_code, 'at', finished_at) order by finished_at desc)
                          from (select * from public.games where user_id = p.id and verification = 'server' order by finished_at desc limit 8) r), '[]'));
  end if;
  return v_out;
end $$;

-- Find players by username (prefix). Signed-in players only.
create or replace function public.search_players(p_query text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); v_q text := lower(trim(coalesce(p_query, '')));
begin
  v_q := regexp_replace(v_q, '^@', '');
  if char_length(v_q) < 2 or v_q !~ '^[a-z0-9_]+$' then return '[]'; end if;
  return coalesce((select jsonb_agg(public.cl_card(p.id) || jsonb_build_object('relation', public.cl_relation(v_me, p.id)) order by p.username)
    from (select id, username from public.profiles
          where username like v_q || '%' and id <> v_me and discoverable and not public.cl_blocked(v_me, id)
          order by username limit 20) p), '[]');
end $$;

-- ---------- Friends ----------
create or replace function public.request_friend(p_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); v_rel text;
begin
  if p_user is null or p_user = v_me or not exists (select 1 from public.profiles where id = p_user) then raise exception 'Player not found'; end if;
  if public.cl_blocked(v_me, p_user) then raise exception 'You can''t add this player'; end if;
  v_rel := public.cl_relation(v_me, p_user);
  if v_rel = 'friends' or v_rel = 'pending_out' then return v_rel; end if;
  if v_rel = 'pending_in' then -- they already asked: accept
    update public.friendships set status = 'accepted', responded_at = now() where requester = p_user and addressee = v_me;
    perform public.cl_notify(p_user, 'friend_accepted', v_me);
    delete from public.notifications where user_id = v_me and actor = p_user and kind = 'friend_request';
    return 'friends';
  end if;
  if (select count(*) from public.friendships where requester = v_me and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Too many friend requests. Please try again later.';
  end if;
  insert into public.friendships (requester, addressee) values (v_me, p_user);
  perform public.cl_notify(p_user, 'friend_request', v_me);
  return 'pending_out';
end $$;

create or replace function public.respond_friend(p_user uuid, p_accept boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  if not exists (select 1 from public.friendships where requester = p_user and addressee = v_me and status = 'pending') then
    raise exception 'That request is no longer waiting';
  end if;
  if p_accept then
    update public.friendships set status = 'accepted', responded_at = now() where requester = p_user and addressee = v_me;
    perform public.cl_notify(p_user, 'friend_accepted', v_me);
  else
    delete from public.friendships where requester = p_user and addressee = v_me;
  end if;
  delete from public.notifications where user_id = v_me and actor = p_user and kind = 'friend_request';
  return case when p_accept then 'friends' else 'none' end;
end $$;

-- Cancel my request, or remove a friend.
create or replace function public.remove_friend(p_user uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  delete from public.friendships
   where least(requester, addressee) = least(v_me, p_user) and greatest(requester, addressee) = greatest(v_me, p_user);
  delete from public.notifications where user_id = p_user and actor = v_me and kind = 'friend_request';
  update public.challenges set status = 'cancelled'
   where status = 'pending' and ((from_user = v_me and to_user = p_user) or (from_user = p_user and to_user = v_me));
  return 'none';
end $$;

create or replace function public.block_player(p_user uuid, p_block boolean default true)
returns text language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  if p_user = v_me then raise exception 'You can''t block yourself'; end if;
  if not p_block then
    delete from public.blocks where blocker = v_me and blocked = p_user;
    return 'none';
  end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'Player not found'; end if;
  insert into public.blocks (blocker, blocked) values (v_me, p_user) on conflict do nothing;
  perform public.remove_friend(p_user);
  delete from public.notifications where user_id = v_me and actor = p_user;
  return 'blocked';
end $$;

create or replace function public.report_player(p_user uuid, p_reason text, p_details text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  if p_user = v_me or not exists (select 1 from public.profiles where id = p_user) then raise exception 'Player not found'; end if;
  if (select count(*) from public.reports where reporter = v_me and created_at > now() - interval '1 day') >= 10 then
    raise exception 'You have sent several reports today. Thank you: we''ll review them.';
  end if;
  insert into public.reports (reporter, reported, reason, details) values (v_me, p_user, p_reason, nullif(left(trim(p_details), 500), ''));
  return true;
end $$;

-- My friends, requests and unread count in one call.
create or replace function public.my_social()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  return jsonb_build_object(
    'friends', coalesce((select jsonb_agg(public.cl_card(o) || jsonb_build_object('since', f.responded_at) order by lower(coalesce(pr.display_name, pr.username)))
      from public.friendships f
      cross join lateral (select case when f.requester = v_me then f.addressee else f.requester end as o) x
      join public.profiles pr on pr.id = x.o
      where f.status = 'accepted' and v_me in (f.requester, f.addressee)), '[]'),
    'incoming', coalesce((select jsonb_agg(public.cl_card(f.requester) order by f.created_at desc)
      from public.friendships f where f.addressee = v_me and f.status = 'pending'), '[]'),
    'outgoing', coalesce((select jsonb_agg(public.cl_card(f.addressee) order by f.created_at desc)
      from public.friendships f where f.requester = v_me and f.status = 'pending'), '[]'),
    'unread', (select count(*) from public.notifications where user_id = v_me and read_at is null));
end $$;

-- ---------- Notifications ----------
create or replace function public.my_notifications()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'read', n.read_at is not null, 'at', n.created_at,
      'challenge', n.challenge_id, 'actor', public.cl_card(n.actor)) order by n.created_at desc)
    from (select * from public.notifications where user_id = v_me order by created_at desc limit 30) n), '[]');
end $$;

create or replace function public.read_notifications()
returns void language sql security definer set search_path = '' as $$
  update public.notifications set read_at = now() where user_id = public.cl_me() and read_at is null;
  delete from public.notifications where user_id = public.cl_me() and created_at < now() - interval '60 days';
$$;

-- ---------- Challenges ----------
-- kind 'quick':  {s, t, p, d, tm} the challenge link (sender's result is attached automatically)
-- kind 'course': {code, name}     a course: each player's result on it
-- kind 'room':   {code, mode}     a live room the sender has opened (Quick Duel, golf, match play)
create or replace function public.send_challenge(p_user uuid, p_kind text, p_payload jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := public.cl_me();
  v_payload jsonb;
  v_from_game uuid;
  v_id uuid;
begin
  if public.cl_relation(v_me, p_user) <> 'friends' then raise exception 'You can only challenge your friends'; end if;
  if public.cl_blocked(v_me, p_user) then raise exception 'You can''t challenge this player'; end if;
  if (select count(*) from public.challenges where from_user = v_me and created_at > now() - interval '1 day') >= 50 then
    raise exception 'That''s a lot of challenges for one day. Please try again tomorrow.';
  end if;
  if p_kind = 'quick' then
    if char_length(p_payload ->> 's') not between 1 and 80 or char_length(p_payload ->> 't') not between 1 and 80
       or (p_payload ->> 'p') !~ '^[3-8]$' then raise exception 'That challenge isn''t valid'; end if;
    v_payload := jsonb_build_object('s', p_payload ->> 's', 't', p_payload ->> 't', 'p', (p_payload ->> 'p')::integer,
      'd', case when p_payload ->> 'd' in ('easy', 'medium', 'hard') then p_payload ->> 'd' else 'medium' end,
      'tm', least(greatest(coalesce((p_payload ->> 'tm')::integer, 0), 0), 300),
      'key', concat_ws('|', p_payload ->> 's', p_payload ->> 't', p_payload ->> 'p'));
    select id into v_from_game from public.games
     where user_id = v_me and verification = 'server' and challenge_key = v_payload ->> 'key' order by finished_at desc limit 1;
  elsif p_kind = 'course' then
    if coalesce(p_payload ->> 'code', '') !~ '^[A-HJ-NP-Z2-9]{6}$' then raise exception 'That course code isn''t valid'; end if;
    v_payload := jsonb_build_object('code', p_payload ->> 'code', 'name', left(coalesce(p_payload ->> 'name', p_payload ->> 'code'), 60));
    select id into v_from_game from public.games
     where user_id = v_me and verification = 'server' and course_code = v_payload ->> 'code' and completed order by strokes, finished_at limit 1;
  elsif p_kind = 'room' then
    if coalesce(p_payload ->> 'code', '') !~ '^[A-HJ-NP-Z2-9]{5}$' then raise exception 'That game code isn''t valid'; end if;
    v_payload := jsonb_build_object('code', p_payload ->> 'code', 'mode', left(coalesce(p_payload ->> 'mode', 'game'), 30));
    if exists (select 1 from public.challenges where from_user = v_me and to_user = p_user and kind = 'room' and status = 'pending'
               and payload ->> 'code' = v_payload ->> 'code') then
      return (select id from public.challenges where from_user = v_me and to_user = p_user and kind = 'room' and payload ->> 'code' = v_payload ->> 'code' limit 1);
    end if;
  else
    raise exception 'Unknown challenge';
  end if;
  insert into public.challenges (from_user, to_user, kind, payload, from_game, expires_at)
  values (v_me, p_user, p_kind, v_payload, v_from_game, now() + case when p_kind = 'room' then interval '6 hours' else interval '14 days' end)
  returning id into v_id;
  perform public.cl_notify(p_user, 'challenge', v_me, v_id);
  return v_id;
end $$;

create or replace function public.respond_challenge(p_id uuid, p_action text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); c public.challenges;
begin
  select * into c from public.challenges where id = p_id and v_me in (from_user, to_user);
  if c.id is null or c.status <> 'pending' then raise exception 'That challenge is no longer open'; end if;
  if p_action = 'decline' and c.to_user = v_me then
    update public.challenges set status = 'declined' where id = p_id;
  elsif p_action = 'cancel' and c.from_user = v_me then
    update public.challenges set status = 'cancelled' where id = p_id;
    delete from public.notifications where challenge_id = p_id and kind = 'challenge';
  else
    raise exception 'That isn''t possible';
  end if;
  return 'ok';
end $$;

create or replace function public.my_challenges()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'payload', c.payload, 'status',
        case when c.status = 'pending' and c.expires_at < now() then 'expired' else c.status end,
      'incoming', c.to_user = v_me, 'other', public.cl_card(case when c.to_user = v_me then c.from_user else c.to_user end),
      'mine', (select jsonb_build_object('strokes', g.strokes, 'par', g.par, 'completed', g.completed) from public.games g where g.id = case when c.to_user = v_me then c.to_game else c.from_game end),
      'theirs', case when c.status = 'completed' then (select jsonb_build_object('strokes', g.strokes, 'par', g.par, 'completed', g.completed) from public.games g where g.id = case when c.to_user = v_me then c.from_game else c.to_game end) end,
      'at', c.created_at) order by c.created_at desc)
    from (select * from public.challenges where v_me in (from_user, to_user)
          and (status = 'pending' or created_at > now() - interval '30 days') order by created_at desc limit 30) c), '[]');
end $$;

-- Each new verified result may complete a challenge between two players.
create or replace function public.cl_on_game() returns trigger language plpgsql security definer set search_path = '' as $$
declare c public.challenges;
begin
  if new.verification <> 'server' then return new; end if;
  for c in select * from public.challenges
           where status = 'pending' and expires_at > now() and new.user_id in (from_user, to_user)
             and ((kind = 'quick' and payload ->> 'key' = new.challenge_key)
               or (kind = 'course' and payload ->> 'code' = new.course_code)
               or (kind = 'room' and payload ->> 'code' = new.room_code and new.players > 1))
           for update
  loop
    if new.user_id = c.to_user and c.to_game is null and (c.kind = 'room' or new.finished_at >= c.created_at) then
      c.to_game := new.id;
    elsif new.user_id = c.from_user and c.from_game is null then
      c.from_game := new.id;
    end if;
    update public.challenges set from_game = c.from_game, to_game = c.to_game,
      status = case when c.from_game is not null and c.to_game is not null then 'completed' else status end,
      completed_at = case when c.from_game is not null and c.to_game is not null then now() end
     where id = c.id;
    if c.from_game is not null and c.to_game is not null then
      perform public.cl_notify(c.from_user, 'challenge_done', c.to_user, c.id);
      perform public.cl_notify(c.to_user, 'challenge_done', c.from_user, c.id);
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.cl_on_game() from public, anon, authenticated;
drop trigger if exists cl_games_challenges on public.games;
create trigger cl_games_challenges after insert on public.games for each row execute function public.cl_on_game();

-- ---------- Head to head ----------
-- Results between two registered players, from verified games only:
--  * shared rooms (same room and round): stroke play by strokes, match play by its result;
--  * completed quick and course challenges: each player's linked result.
create or replace function public.head_to_head(p_user uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  if p_user = v_me or public.cl_blocked(v_me, p_user) then return null; end if;
  return (
    with h as (
      select g1.finished_at as at, case when g1.mode = 'match' then 'match' when g1.mode in ('duel', 'quick') then 'duel' else 'stroke' end as grp,
             case when g1.mode = 'match' then case g1.outcome when 'win' then 'W' when 'loss' then 'L' else 'D' end
                  when g1.strokes < g2.strokes then 'W' when g1.strokes > g2.strokes then 'L' else 'D' end as r,
             g1.strokes as me, g2.strokes as them
      from public.games g1 join public.games g2 on g2.match_key = g1.match_key and g2.user_id = p_user
      where g1.user_id = v_me and g1.verification = 'server' and g2.verification = 'server' and g1.players > 1 and g1.mode <> 'daily'
      union all
      select greatest(mine.finished_at, theirs.finished_at), case when c.kind = 'quick' then 'duel' else 'stroke' end,
             case when mine.strokes < theirs.strokes then 'W' when mine.strokes > theirs.strokes then 'L' else 'D' end,
             mine.strokes, theirs.strokes
      from public.challenges c
      join public.games mine on mine.id = case when c.from_user = v_me then c.from_game else c.to_game end
      join public.games theirs on theirs.id = case when c.from_user = v_me then c.to_game else c.from_game end
      where c.status = 'completed' and c.kind in ('quick', 'course')
        and ((c.from_user = v_me and c.to_user = p_user) or (c.from_user = p_user and c.to_user = v_me))
    ),
    ordered as (select h.*, row_number() over (order by at desc) as i from h),
    streak as (
      select o.r, count(*) as n from ordered o
      where o.i < coalesce((select min(x.i) from ordered x where x.r <> (select r from ordered where i = 1)), 1e9)
      group by o.r
    )
    select jsonb_build_object(
      'played', (select count(*) from h),
      'wins', (select count(*) from h where r = 'W'), 'losses', (select count(*) from h where r = 'L'), 'draws', (select count(*) from h where r = 'D'),
      'by_mode', coalesce((select jsonb_object_agg(grp, jsonb_build_object('played', n, 'wins', w, 'losses', l, 'draws', d))
                  from (select grp, count(*) n, count(*) filter (where r = 'W') w, count(*) filter (where r = 'L') l, count(*) filter (where r = 'D') d from h group by grp) m), '{}'),
      'recent', coalesce((select jsonb_agg(jsonb_build_object('at', at, 'mode', grp, 'result', r, 'me', me, 'them', them) order by at desc)
                  from (select * from ordered where i <= 10) x), '[]'),
      'streak', (select jsonb_build_object('who', case when r = 'W' then 'me' else 'them' end, 'n', n) from streak where r in ('W', 'L')),
      'player', public.cl_card(p_user))
  );
end $$;

-- ---------- Grants ----------
revoke all on function public.player_profile(text), public.search_players(text), public.request_friend(uuid), public.respond_friend(uuid, boolean),
  public.remove_friend(uuid), public.block_player(uuid, boolean), public.report_player(uuid, text, text), public.my_social(),
  public.my_notifications(), public.read_notifications(), public.send_challenge(uuid, text, jsonb), public.respond_challenge(uuid, text),
  public.my_challenges(), public.head_to_head(uuid), public.public_profiles(text, integer, integer) from public;
grant execute on function public.player_profile(text), public.public_profiles(text, integer, integer) to anon, authenticated;
grant execute on function public.search_players(text), public.request_friend(uuid), public.respond_friend(uuid, boolean),
  public.remove_friend(uuid), public.block_player(uuid, boolean), public.report_player(uuid, text, text), public.my_social(),
  public.my_notifications(), public.read_notifications(), public.send_challenge(uuid, text, jsonb), public.respond_challenge(uuid, text),
  public.my_challenges(), public.head_to_head(uuid) to authenticated;
