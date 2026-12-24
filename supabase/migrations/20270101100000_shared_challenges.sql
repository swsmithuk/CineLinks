-- Shared challenge links: who a Daily, course or Quick Play challenge was shared by, so the
-- sender can see how the people they invited did (scores only, never routes) and hear when one
-- finishes or beats them.
--
-- Why senders couldn't see results before: a shared link (/daily/24?via=share) said nothing
-- about who shared it, and one-to-one challenges only covered Quick Play, courses and rooms.
-- A recipient's Daily was recorded, but nothing tied it back to the sender.
--
-- How it works:
--   * Each signed-in player has an opaque share token (never their id or username); the app adds
--     it to the links they share (s=…).
--   * A signed-in recipient who opens such a link is recorded against it (claim_share). Their
--     first verified result for that challenge is attached when the Worker records it. Results
--     are taken only from games the server verified, the same as leaderboards.
--   * The sender sees each recipient's score when the recipient's privacy settings allow it
--     (stats public, or friends-only and they are friends); otherwise only a count. Blocked
--     players never appear.
--   * Notifications: share_done (finished your challenge) or share_beat (finished and beat
--     your score), under the same privacy rule.
-- Leaderboard eligibility is unchanged: this adds nothing to any board.

create table if not exists public.share_tokens (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  token text not null unique check (token ~ '^[a-z0-9]{10}$')
);

create table if not exists public.share_entries (
  id uuid primary key default gen_random_uuid(),
  sender uuid not null references public.profiles (id) on delete cascade,
  recipient uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('daily', 'course', 'quick')),
  ref text not null check (char_length(ref) between 1 and 200),
  game_id uuid references public.games (id) on delete set null,
  strokes integer,
  par integer,
  completed boolean,
  claimed_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (sender, recipient, kind, ref),
  check (sender <> recipient)
);
create index if not exists share_entries_sender on public.share_entries (sender, kind, ref);
create index if not exists share_entries_open on public.share_entries (recipient, kind, ref) where game_id is null;

alter table public.share_tokens enable row level security;
alter table public.share_entries enable row level security;
revoke all on public.share_tokens, public.share_entries from public, anon, authenticated;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('friend_request', 'friend_accepted', 'challenge', 'challenge_done', 'weekly_win', 'league_join',
                  'group_invite', 'group_challenge', 'group_done', 'group_removed',
                  'tour_new', 'tour_major', 'tour_win', 'tour_award', 'share_done', 'share_beat'));

/** Whether p_viewer may see p_user's results (their "Who can see my stats" setting; blocks hide). */
create or replace function public.cl_results_visible(p_viewer uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_viewer = p_user or (not public.cl_blocked(p_viewer, p_user) and exists (
    select 1 from public.profiles p where p.id = p_user and p.username is not null
      and (p.stats_visibility = 'public' or (p.stats_visibility = 'friends' and public.cl_relation(p_viewer, p_user) = 'friends'))))
$$;

/** The signed-in player's share token (made on first use). */
create or replace function public.my_share_token() returns text
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); v_token text;
begin
  select token into v_token from public.share_tokens where user_id = v_me;
  while v_token is null loop
    v_token := substr(replace(gen_random_uuid()::text, '-', ''), 1, 10);
    if exists (select 1 from public.share_tokens where token = v_token) then
      v_token := null;
    else
      insert into public.share_tokens (user_id, token) values (v_me, v_token) on conflict (user_id) do nothing;
      select token into v_token from public.share_tokens where user_id = v_me;
    end if;
  end loop;
  return v_token;
end $$;

/** A challenge's identity: the Daily number, course code or Quick Play pairing. */
create or replace function public.cl_share_ref_ok(p_kind text, p_ref text) returns boolean
language sql immutable set search_path = '' as $$
  select case p_kind
    when 'daily' then p_ref ~ '^[1-9][0-9]{0,5}$'
    when 'course' then p_ref ~ '^[A-Z0-9]{6}$'
    when 'quick' then p_ref ~ '^[^|]{1,80}\|[^|]{1,80}\|[3-8]$'
    else false end
$$;

/** The game that counts for a share: the first verified finished attempt. */
create or replace function public.cl_share_game(p_user uuid, p_kind text, p_ref text) returns public.games
language sql stable security definer set search_path = '' as $$
  select g.* from public.games g
  where g.user_id = p_user and g.verification = 'server'
    and case p_kind when 'daily' then g.daily_number = p_ref::integer and g.mode = 'daily'
                    when 'course' then g.course_code = p_ref
                    else g.challenge_key = p_ref and g.mode = 'quick' end
  order by g.finished_at limit 1
$$;

/** Attach a recipient's result to an open share entry and tell the sender (if they may see it). */
create or replace function public.cl_share_attach(e public.share_entries, g public.games) returns void
language plpgsql security definer set search_path = '' as $$
declare mine public.games;
begin
  update public.share_entries set game_id = g.id, strokes = g.strokes, par = g.par, completed = g.completed, finished_at = g.finished_at
   where id = e.id and game_id is null;
  if not found or not public.cl_results_visible(e.sender, e.recipient) then return; end if;
  mine := public.cl_share_game(e.sender, e.kind, e.ref);
  insert into public.notifications (user_id, kind, actor, ref)
  values (e.sender,
    case when g.completed and mine.id is not null and (not mine.completed or g.strokes < mine.strokes) then 'share_beat' else 'share_done' end,
    e.recipient, e.kind || ':' || e.ref);
end $$;

/** A signed-in recipient opened a shared link. */
create or replace function public.claim_share(p_token text, p_kind text, p_ref text) returns text
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); v_sender uuid; e public.share_entries; g public.games;
begin
  if not public.cl_share_ref_ok(p_kind, p_ref) then raise exception 'That challenge isn''t valid' using errcode = '22023'; end if;
  select user_id into v_sender from public.share_tokens where token = p_token;
  if v_sender is null or v_sender = v_me or public.cl_blocked(v_me, v_sender) then return 'ignored'; end if;
  if (select count(*) from public.share_entries where recipient = v_me and claimed_at > now() - interval '1 day') >= 100 then
    return 'ignored';
  end if;
  insert into public.share_entries (sender, recipient, kind, ref) values (v_sender, v_me, p_kind, p_ref)
  on conflict (sender, recipient, kind, ref) do nothing
  returning * into e;
  if e.id is null then return 'known'; end if;
  -- Already played (before opening the link, or before signing in): the first verified result counts.
  g := public.cl_share_game(v_me, p_kind, p_ref);
  if g.id is not null then perform public.cl_share_attach(e, g); end if;
  return 'ok';
end $$;

-- Each verified result completes the recipient's open share entries for that challenge.
create or replace function public.cl_on_game_shares() returns trigger language plpgsql security definer set search_path = '' as $$
declare e public.share_entries;
begin
  if new.verification <> 'server' then return new; end if;
  for e in select * from public.share_entries
           where recipient = new.user_id and game_id is null
             and ((kind = 'daily' and new.mode = 'daily' and ref = new.daily_number::text)
               or (kind = 'course' and ref = new.course_code)
               or (kind = 'quick' and new.mode = 'quick' and ref = new.challenge_key))
  loop
    perform public.cl_share_attach(e, new);
  end loop;
  return new;
end $$;
drop trigger if exists cl_games_shares on public.games;
create trigger cl_games_shares after insert on public.games for each row execute function public.cl_on_game_shares();

/** The sender's view: who played what they shared, newest first. Scores only, never routes. */
create or replace function public.my_shared_results(p_kind text default null, p_ref text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  return coalesce((
    select jsonb_agg(x order by x ->> 'last' desc) from (
      select jsonb_build_object('kind', e.kind, 'ref', e.ref, 'last', max(coalesce(e.finished_at, e.claimed_at)),
        'mine', (select jsonb_build_object('strokes', g.strokes, 'par', g.par, 'completed', g.completed) from public.cl_share_game(v_me, e.kind, e.ref) g where g.id is not null),
        'players', coalesce(jsonb_agg(jsonb_build_object('player', public.cl_card(e.recipient), 'strokes', e.strokes, 'par', e.par,
            'completed', e.completed, 'finished', e.game_id is not null, 'at', coalesce(e.finished_at, e.claimed_at))
            order by e.game_id is null, e.completed desc nulls last, e.strokes, e.finished_at)
          filter (where public.cl_results_visible(v_me, e.recipient)), '[]'::jsonb),
        'hidden', count(*) filter (where not public.cl_results_visible(v_me, e.recipient) and not public.cl_blocked(v_me, e.recipient)),
        'opened', count(*) filter (where not public.cl_blocked(v_me, e.recipient)),
        'finished', count(*) filter (where e.game_id is not null and not public.cl_blocked(v_me, e.recipient))) x
      from public.share_entries e
      where e.sender = v_me and (p_kind is null or e.kind = p_kind) and (p_ref is null or e.ref = p_ref)
        and e.claimed_at > now() - interval '90 days'
      group by e.kind, e.ref
      order by max(coalesce(e.finished_at, e.claimed_at)) desc
      limit 30) s(x)), '[]'::jsonb);
end $$;

revoke all on function public.cl_results_visible(uuid, uuid), public.cl_share_ref_ok(text, text), public.cl_share_game(uuid, text, text),
  public.cl_share_attach(public.share_entries, public.games), public.cl_on_game_shares() from public, anon, authenticated;
revoke all on function public.my_share_token(), public.claim_share(text, text, text), public.my_shared_results(text, text) from public, anon;
grant execute on function public.my_share_token(), public.claim_share(text, text, text), public.my_shared_results(text, text) to authenticated;

notify pgrst, 'reload schema';
