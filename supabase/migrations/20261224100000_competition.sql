-- 6° to the pin competition: leaderboards, the Weekly Challenge, private leagues
-- and the friends activity feed. Run after 20261223100000_clubhouse.sql.
-- Safe to run more than once.
--
-- Every ranking is read from verified game records (written only by the
-- Worker through record_game), never from editable counters. Rules:
--   * Daily Challenge: each player's first result for that day.
--   * Weekly Challenge: each player's first finished round on that week's
--     course, played between Monday 00:00 UTC and the next Monday.
--   * Courses: each player's first competitive round (later rounds are
--     practice). Personal bests include practice and are shown only to the player.
--   * Rankings (XP): XP from verified events.
-- A round where a hole was abandoned ranks below every completed round.
-- Players who turned off "Show me on leaderboards" are counted only in their
-- own view and in leagues they joined.

-- ---------- Weeks ----------
-- Week 1 starts on Monday 21 December 2026 at 00:00 UTC. Each week's course has
-- the code WEEK + two characters (the same scheme as scripts/build-official-courses.ts).
create or replace function public.cl_week(t timestamptz default now()) returns integer
language sql stable set search_path = '' as $$
  select floor(extract(epoch from (t - timestamptz '2026-12-21 00:00:00+00')) / 604800)::integer + 1
$$;
create or replace function public.cl_week_start(w integer) returns timestamptz
language sql immutable set search_path = '' as $$
  select timestamptz '2026-12-21 00:00:00+00' + (w - 1) * interval '7 days'
$$;
create or replace function public.cl_week_code(w integer) returns text
language sql immutable set search_path = '' as $$
  select 'WEEK' || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (w / 32) % 32 + 1, 1)
                || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', w % 32 + 1, 1)
$$;

create table if not exists public.weekly_winners (
  week integer not null,
  user_id uuid not null references public.profiles (id) on delete cascade,
  strokes integer not null,
  par integer not null,
  primary key (week, user_id)
);
create table if not exists public.weekly_settled (
  week integer primary key,
  entrants integer not null,
  settled_at timestamptz not null default now()
);

-- ---------- Leagues ----------
create table if not exists public.leagues (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 3 and 40),
  code text not null unique check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  owner uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create table if not exists public.league_members (
  league_id uuid not null references public.leagues (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (league_id, user_id)
);
create index if not exists league_members_user on public.league_members (user_id);
create index if not exists games_course_rank on public.games (course_code, finished_at) where verification = 'server';

alter table public.weekly_winners enable row level security;
alter table public.weekly_settled enable row level security;
alter table public.leagues enable row level security;
alter table public.league_members enable row level security;
revoke all on public.weekly_winners, public.weekly_settled, public.leagues, public.league_members from anon, authenticated;
grant select on public.leagues, public.league_members to authenticated;

create or replace function public.cl_in_league(l uuid, u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.league_members where league_id = l and user_id = u)
$$;
drop policy if exists "member leagues" on public.leagues;
create policy "member leagues" on public.leagues for select to authenticated using (public.cl_in_league(id, (select auth.uid())));
drop policy if exists "league members" on public.league_members;
create policy "league members" on public.league_members for select to authenticated using (public.cl_in_league(league_id, (select auth.uid())));

-- New kinds of in-app update.
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('friend_request', 'friend_accepted', 'challenge', 'challenge_done', 'weekly_win', 'league_join'));
alter table public.notifications add column if not exists ref text;

-- ---------- Ranked results ----------
-- One row per player for a board: score (strokes, or XP), par, completed, when.
create or replace function public.cl_board_rows(p_board text, p_key text, p_period text default 'all')
returns table (user_id uuid, score integer, par integer, completed boolean, at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  since timestamptz := case p_period when 'week' then now() - interval '7 days' when 'month' then now() - interval '30 days' else '-infinity' end;
  w integer;
begin
  if p_board = 'daily' then
    return query select d.user_id, d.strokes, d.par, d.completed, d.created_at
      from public.daily_results d where d.daily_number = p_key::integer and d.verification = 'server';
  elsif p_board = 'weekly' then
    w := p_key::integer;
    return query select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at
      from public.games g
      where g.course_code = public.cl_week_code(w) and g.mode = 'course' and g.verification = 'server'
        and g.finished_at >= public.cl_week_start(w) and g.finished_at < public.cl_week_start(w + 1)
      order by g.user_id, g.finished_at;
  elsif p_board = 'course' then
    return query select r.user_id, r.strokes, r.par, r.completed, r.finished_at from (
      select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at
      from public.games g
      where g.course_code = upper(p_key) and g.mode = 'course' and g.competitive and g.verification = 'server'
      order by g.user_id, g.finished_at) r
      where r.finished_at >= since;
  elsif p_board = 'xp' then
    if p_period = 'all' then
      return query select pp.user_id, pp.xp, 0, true, pp.updated_at from public.player_progress pp where pp.xp > 0;
    else
      return query select e.user_id, sum(e.amount)::integer, 0, true, max(e.created_at)
        from public.xp_events e where e.created_at >= since group by e.user_id having sum(e.amount) > 0;
    end if;
  end if;
end $$;

-- Who a scope covers, for the viewer: 'global', 'friends' or 'league:<id>'.
create or replace function public.cl_scope_ok(p_scope text, p_viewer uuid, p_user uuid, p_public boolean)
returns boolean language sql stable security definer set search_path = '' as $$
  select case
    when p_user = p_viewer then true
    when p_scope = 'global' then p_public
    when p_scope = 'friends' then p_public and p_viewer is not null and public.cl_relation(p_viewer, p_user) = 'friends'
    when p_scope like 'league:%' then p_viewer is not null
      and public.cl_in_league(substr(p_scope, 8)::uuid, p_viewer) and public.cl_in_league(substr(p_scope, 8)::uuid, p_user)
    else false end
$$;

/**
 * A leaderboard: the top rows, the viewer's own position and the number ranked.
 * Boards: daily (key: number), weekly (key: week), course (key: code), xp.
 * Periods (course and xp): all, month, week.
 */
create or replace function public.leaderboard(p_board text, p_key text default null, p_scope text default 'global',
  p_period text default 'all', p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_key text := p_key;
  v_rows jsonb;
  v_mine jsonb;
  v_total integer;
  higher boolean := p_board = 'xp';
begin
  if p_board not in ('daily', 'weekly', 'course', 'xp') or p_period not in ('all', 'month', 'week')
     or not (p_scope in ('global', 'friends') or p_scope ~ '^league:[0-9a-f-]{36}$') then
    raise exception 'Unknown leaderboard' using errcode = '22023';
  end if;
  if p_board = 'weekly' and v_key is null then v_key := public.cl_week()::text; end if;
  if p_board = 'daily' and (v_key is null or v_key !~ '^\d{1,6}$') then raise exception 'Choose a day' using errcode = '22023'; end if;
  if p_board = 'weekly' and v_key !~ '^\d{1,5}$' then raise exception 'Choose a week' using errcode = '22023'; end if;
  if p_board = 'course' and (v_key is null or upper(v_key) !~ '^[A-Z0-9]{6}$') then raise exception 'Choose a course' using errcode = '22023'; end if;
  if p_scope <> 'global' and v_me is null then raise exception 'Please sign in' using errcode = '28000'; end if;
  if p_scope like 'league:%' and not public.cl_in_league(substr(p_scope, 8)::uuid, v_me) then
    raise exception 'You are not in this league' using errcode = '42501';
  end if;

  with base as (
    select r.*, p.username, p.display_name, p.avatar
    from public.cl_board_rows(p_board, v_key, p_period) r
    join public.profiles p on p.id = r.user_id
    where p.username is not null and public.cl_scope_ok(p_scope, v_me, r.user_id, p.is_public)
      and (v_me is null or r.user_id = v_me or not public.cl_blocked(v_me, r.user_id))
  ), ranked as (
    select b.*, case when higher then rank() over (order by b.score desc)
                     else rank() over (order by b.completed desc, b.score) end as rk
    from base b
  )
  select coalesce(jsonb_agg(jsonb_build_object('rank', rk, 'username', username, 'display_name', display_name, 'avatar', avatar,
           'score', score, 'par', par, 'completed', completed, 'me', user_id = v_me)
           order by rk, at) filter (where rk <= least(greatest(p_limit, 1), 100)), '[]'::jsonb),
         (select jsonb_build_object('rank', r2.rk, 'score', r2.score, 'par', r2.par, 'completed', r2.completed) from ranked r2 where r2.user_id = v_me),
         count(*)
    into v_rows, v_mine, v_total
  from ranked;

  return jsonb_build_object('board', p_board, 'key', v_key, 'scope', p_scope, 'period', p_period,
    'rows', v_rows, 'me', v_mine, 'total', v_total,
    'week', case when p_board = 'weekly' then jsonb_build_object('week', v_key::integer, 'code', public.cl_week_code(v_key::integer),
      'starts_at', public.cl_week_start(v_key::integer), 'ends_at', public.cl_week_start(v_key::integer + 1)) end);
end $$;

-- Records and round counts for several courses at once (the Official Courses list).
create or replace function public.course_stats(p_codes text[])
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(c.code, jsonb_build_object(
    'rounds', (select count(*) from public.games g where g.course_code = c.code and g.mode = 'course' and g.verification = 'server'),
    'players', (select count(distinct g.user_id) from public.games g where g.course_code = c.code and g.mode = 'course' and g.verification = 'server'),
    'record', (select jsonb_build_object('username', p.username, 'display_name', p.display_name, 'strokes', r.score, 'par', r.par, 'at', r.at)
               from public.cl_board_rows('course', c.code) r join public.profiles p on p.id = r.user_id
               where r.completed and p.is_public and p.username is not null order by r.score, r.at limit 1),
    'mine', case when auth.uid() is not null then (
      select jsonb_build_object('rounds', count(*), 'best', min(g.strokes) filter (where g.completed),
        'ranked', (select jsonb_build_object('strokes', r.score, 'par', r.par, 'completed', r.completed)
                   from public.cl_board_rows('course', c.code) r where r.user_id = auth.uid()))
      from public.games g where g.course_code = c.code and g.mode = 'course' and g.verification = 'server' and g.user_id = auth.uid()) end
  )), '{}'::jsonb)
  from (select distinct upper(x) as code from unnest(p_codes[1:40]) x where upper(x) ~ '^[A-Z0-9]{6}$') c
$$;

-- ---------- Weekly Challenge ----------
-- Settles finished weeks once: the winners (every player tied first) get the
-- Weekly Champion trophy and an in-app update.
create or replace function public.cl_settle_weeks() returns void
language plpgsql security definer set search_path = '' as $$
declare w integer; n integer; best record;
begin
  for w in select g from generate_series(1, public.cl_week() - 1) g
           where not exists (select 1 from public.weekly_settled s where s.week = g) loop
    select count(*) into n from public.cl_board_rows('weekly', w::text);
    insert into public.weekly_settled (week, entrants) values (w, n) on conflict do nothing;
    if not found then continue; end if;
    select r.score, r.completed into best from public.cl_board_rows('weekly', w::text) r order by r.completed desc, r.score limit 1;
    if best is null or not best.completed then continue; end if;
    insert into public.weekly_winners (week, user_id, strokes, par)
      select w, r.user_id, r.score, r.par from public.cl_board_rows('weekly', w::text) r where r.completed and r.score = best.score
      on conflict do nothing;
    insert into public.player_achievements (user_id, achievement, source)
      select ww.user_id, 'weekly_champion', 'server' from public.weekly_winners ww where ww.week = w
      on conflict do nothing;
    insert into public.notifications (user_id, kind, ref)
      select ww.user_id, 'weekly_win', w::text from public.weekly_winners ww where ww.week = w;
  end loop;
end $$;

-- This week's competition and the archive of earlier weeks.
create or replace function public.weekly_overview(p_archive integer default 12)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cur integer := public.cl_week();
begin
  perform public.cl_settle_weeks();
  return jsonb_build_object(
    'week', cur, 'code', public.cl_week_code(cur),
    'starts_at', public.cl_week_start(cur), 'ends_at', public.cl_week_start(cur + 1),
    'entrants', (select count(*) from public.cl_board_rows('weekly', cur::text)),
    'archive', coalesce((select jsonb_agg(jsonb_build_object('week', s.week, 'code', public.cl_week_code(s.week), 'entrants', s.entrants,
        'starts_at', public.cl_week_start(s.week),
        'winners', coalesce((select jsonb_agg(jsonb_build_object('username', case when p.is_public then p.username end,
            'display_name', case when p.is_public then p.display_name end, 'avatar', p.avatar, 'strokes', ww.strokes, 'par', ww.par))
          from public.weekly_winners ww join public.profiles p on p.id = ww.user_id where ww.week = s.week), '[]'::jsonb))
        order by s.week desc)
      from (select * from public.weekly_settled where week < cur order by week desc limit least(greatest(p_archive, 1), 52)) s), '[]'::jsonb));
end $$;

-- ---------- Leagues ----------
create or replace function public.cl_new_code() returns text
language plpgsql volatile set search_path = '' as $$
declare c text; a text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
begin
  loop
    c := '';
    for i in 1..6 loop c := c || substr(a, 1 + floor(random() * 32)::integer, 1); end loop;
    exit when not exists (select 1 from public.leagues where code = c);
  end loop;
  return c;
end $$;

create or replace function public.create_league(p_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); v_id uuid; v_code text; v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if char_length(v_name) not between 3 and 40 then raise exception 'Choose a league name of 3 to 40 characters' using errcode = '22023'; end if;
  if (select count(*) from public.leagues where owner = v_me) >= 10 then raise exception 'You can run up to 10 leagues' using errcode = '54000'; end if;
  if (select count(*) from public.league_members where user_id = v_me) >= 20 then raise exception 'You can be in up to 20 leagues' using errcode = '54000'; end if;
  v_code := public.cl_new_code();
  insert into public.leagues (name, code, owner) values (v_name, v_code, v_me) returning id into v_id;
  insert into public.league_members (league_id, user_id) values (v_id, v_me);
  return jsonb_build_object('id', v_id, 'code', v_code, 'name', v_name);
end $$;

-- What an invite shows before joining (also to visitors): name and size only.
create or replace function public.league_preview(p_code text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', l.name, 'code', l.code, 'members', (select count(*) from public.league_members m where m.league_id = l.id),
    'member', auth.uid() is not null and public.cl_in_league(l.id, auth.uid()), 'id', case when public.cl_in_league(l.id, auth.uid()) then l.id end)
  from public.leagues l where l.code = upper(p_code)
$$;

create or replace function public.join_league(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); l public.leagues;
begin
  select * into l from public.leagues where code = upper(coalesce(p_code, ''));
  if l.id is null then raise exception 'No league has that code' using errcode = 'P0002'; end if;
  if public.cl_in_league(l.id, v_me) then return jsonb_build_object('id', l.id, 'name', l.name, 'code', l.code); end if;
  if (select count(*) from public.league_members where league_id = l.id) >= 50 then raise exception 'This league is full (50 players)' using errcode = '54000'; end if;
  if (select count(*) from public.league_members where user_id = v_me) >= 20 then raise exception 'You can be in up to 20 leagues' using errcode = '54000'; end if;
  if l.owner is not null and public.cl_blocked(v_me, l.owner) then raise exception 'You can''t join this league' using errcode = '42501'; end if;
  insert into public.league_members (league_id, user_id) values (l.id, v_me);
  if l.owner is not null and l.owner <> v_me then
    insert into public.notifications (user_id, kind, actor, ref) values (l.owner, 'league_join', v_me, l.name);
  end if;
  return jsonb_build_object('id', l.id, 'name', l.name, 'code', l.code);
end $$;

create or replace function public.leave_league(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  delete from public.league_members where league_id = p_id and user_id = v_me;
  if not exists (select 1 from public.league_members where league_id = p_id) then
    delete from public.leagues where id = p_id;
  elsif (select owner from public.leagues where id = p_id) = v_me then
    update public.leagues set owner = (select user_id from public.league_members where league_id = p_id order by joined_at limit 1) where id = p_id;
  end if;
end $$;

-- Standings across weeks: in each Weekly Challenge, a member scores one point
-- for every member who played and finished at or below them (so first of five
-- scores 5). Weeks count from the week the league was created.
create or replace function public.cl_league_table(p_id uuid)
returns table (user_id uuid, points bigint, played bigint, wins bigint)
language sql stable security definer set search_path = '' as $$
  with l as (select created_at from public.leagues where id = p_id),
  res as (
    select wk.w, r.user_id, r.score, r.completed
    from generate_series(public.cl_week((select created_at from l)), public.cl_week()) as wk(w)
    cross join lateral public.cl_board_rows('weekly', wk.w::text) r
    where public.cl_in_league(p_id, r.user_id)
  ), ranked as (
    select *, rank() over (partition by w order by completed desc, score) rk, count(*) over (partition by w) n from res
  )
  select m.user_id, coalesce(sum(r.n - r.rk + 1), 0), count(r.w), count(*) filter (where r.rk = 1 and r.w < public.cl_week())
  from public.league_members m left join ranked r on r.user_id = m.user_id
  where m.league_id = p_id group by m.user_id
$$;

create or replace function public.my_leagues()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'code', l.code, 'owner', l.owner = auth.uid(),
    'members', (select count(*) from public.league_members x where x.league_id = l.id)) order by m.joined_at), '[]'::jsonb)
  from public.league_members m join public.leagues l on l.id = m.league_id where m.user_id = public.cl_me()
$$;

create or replace function public.league_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me(); l public.leagues;
begin
  select * into l from public.leagues where id = p_id;
  if l.id is null or not public.cl_in_league(p_id, v_me) then raise exception 'You are not in this league' using errcode = '42501'; end if;
  return jsonb_build_object('id', l.id, 'name', l.name, 'code', l.code, 'owner', l.owner = v_me, 'created_at', l.created_at,
    'table', (select coalesce(jsonb_agg(public.cl_card(t.user_id) || jsonb_build_object('points', t.points, 'played', t.played, 'wins', t.wins,
                'me', t.user_id = v_me) order by t.points desc, t.wins desc, t.played), '[]'::jsonb)
              from public.cl_league_table(p_id) t),
    'week', public.leaderboard('weekly', null, 'league:' || p_id, 'all', 50));
end $$;

-- ---------- Friends activity ----------
-- Recent highlights from friends who share their stats with friends: trophies,
-- course records, weekly wins and finished challenges. Never routes.
create or replace function public.friends_activity(p_limit integer default 30)
returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select public.cl_me() as id),
  fr as (
    select case when f.requester = me.id then f.addressee else f.requester end as id
    from public.friendships f, me where f.status = 'accepted' and me.id in (f.requester, f.addressee)
  ),
  ok as (select fr.id from fr join public.profiles p on p.id = fr.id where p.stats_visibility <> 'private'),
  ev as (
    select a.user_id as who, 'achievement' as kind, a.earned_at as at, jsonb_build_object('key', a.achievement) as data
    from public.player_achievements a join ok on ok.id = a.user_id
    where a.source = 'server' and a.earned_at > now() - interval '30 days'
    union all
    select ww.user_id, 'weekly_win', public.cl_week_start(ww.week + 1), jsonb_build_object('week', ww.week, 'strokes', ww.strokes, 'par', ww.par)
    from public.weekly_winners ww join ok on ok.id = ww.user_id where public.cl_week_start(ww.week + 1) > now() - interval '30 days'
    union all
    select g.user_id, 'course_record', g.finished_at, jsonb_build_object('code', g.course_code, 'strokes', g.strokes, 'par', g.par)
    from public.games g join ok on ok.id = g.user_id
    where g.official and g.mode = 'course' and g.competitive and g.completed and g.verification = 'server'
      and g.finished_at > now() - interval '30 days'
      and not exists (select 1 from public.games e where e.course_code = g.course_code and e.mode = 'course' and e.competitive
                      and e.completed and e.verification = 'server' and e.finished_at < g.finished_at and e.strokes <= g.strokes)
    union all
    select c.from_user, 'challenge_done', c.completed_at,
      jsonb_build_object('kind', c.kind, 'with', case when c.to_user = (select id from me) or c.to_user in (select id from fr) then public.cl_card(c.to_user) end)
    from public.challenges c join ok on ok.id = c.from_user where c.status = 'completed' and c.completed_at > now() - interval '30 days'
  )
  select coalesce(jsonb_agg(jsonb_build_object('who', public.cl_card(ev.who), 'kind', ev.kind, 'at', ev.at, 'data', ev.data) order by ev.at desc), '[]'::jsonb)
  from (select * from ev order by at desc limit least(greatest(p_limit, 1), 50)) ev
$$;

-- In-app updates now carry a reference (a week, a league name).
create or replace function public.my_notifications()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'at', n.created_at, 'read', n.read_at is not null,
    'actor', case when n.actor is not null then public.cl_card(n.actor) end, 'challenge', n.challenge_id, 'ref', n.ref) order by n.created_at desc), '[]'::jsonb)
  from (select * from public.notifications where user_id = public.cl_me() order by created_at desc limit 30) n
$$;

-- ---------- Grand tour: one course from each of the twelve championships ----------
-- (It used to mean all eight original official courses; anyone who earned it keeps it.)
create or replace function public.check_achievements(p_user uuid, p_source text default 'server')
returns text[] language plpgsql security definer set search_path = '' as $$
declare pr public.player_progress; earned text[] := '{}'; k text;
begin
  select * into pr from public.player_progress where user_id = p_user;
  if not found then return earned; end if;
  foreach k in array array[
    case when pr.holes_completed >= 1 then 'first_links' end,
    case when pr.birdies + pr.eagles + pr.aces >= 1 then 'birdie' end,
    case when pr.eagles + pr.aces >= 1 then 'eagle_eye' end,
    case when pr.albatrosses + pr.aces >= 1 then 'albatross' end,
    case when pr.aces >= 1 then 'hole_in_one' end,
    case when pr.rounds >= 1 then 'full_round' end,
    case when pr.multiplayer_wins >= 1 then 'champion' end,
    case when pr.best_streak >= 3 then 'on_a_roll' end,
    case when pr.best_streak >= 7 then 'regular' end,
    case when pr.best_streak >= 14 then 'fortnight' end,
    case when pr.best_streak >= 30 then 'monthly_regular' end,
    case when pr.best_streak >= 100 then 'centurion' end,
    case when pr.connections >= 100 then 'hundred_links' end,
    case when pr.multiplayer_wins >= 10 then 'serial_winner' end,
    case when pr.under_par_rounds >= 1 then 'under_par' end,
    case when pr.bogey_free_rounds >= 1 then 'bogey_free' end,
    case when (select count(distinct f.family) from (values
      ('HLLYW9', 'hollywood'),
      ('HLLYWD', 'hollywood'),
      ('BRTSHN', 'english'),
      ('ENGLSH', 'english'),
      ('AMERC9', 'american'),
      ('AMERCA', 'american'),
      ('AUSSY9', 'australian'),
      ('AUSSYS', 'australian'),
      ('LAUGHS', 'comedy'),
      ('GAGREL', 'comedy'),
      ('STUNT9', 'action'),
      ('STUNTS', 'action'),
      ('CLASSC', 'golden-era'),
      ('GLDERA', 'golden-era'),
      ('AWARD9', 'academy'),
      ('AWARDS', 'academy'),
      ('SUPERH', 'superhero'),
      ('CAPEDS', 'superhero'),
      ('DECADE', 'nineties'),
      ('VHSTPE', 'nineties'),
      ('SCARES', 'horror'),
      ('CREEPS', 'horror'),
      ('FESTVE', 'festive'),
      ('YULETD', 'festive')) as f(code, family) where f.code = any (pr.official_courses)) >= 12 then 'grand_tour' end
  ] loop
    if k is not null then
      insert into public.player_achievements (user_id, achievement, source) values (p_user, k, p_source) on conflict do nothing;
      if found then earned := earned || k; end if;
    end if;
  end loop;
  return earned;
end $$;

-- ---------- Privileges ----------
revoke all on function public.cl_board_rows(text, text, text), public.cl_scope_ok(text, uuid, uuid, boolean),
  public.cl_settle_weeks(), public.cl_new_code(), public.cl_league_table(uuid), public.cl_in_league(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.cl_in_league(uuid, uuid) to authenticated; -- used by row-level security
revoke all on function public.leaderboard(text, text, text, text, integer), public.course_stats(text[]), public.weekly_overview(integer),
  public.create_league(text), public.league_preview(text), public.join_league(text), public.leave_league(uuid), public.my_leagues(),
  public.league_detail(uuid), public.friends_activity(integer), public.my_notifications(),
  public.cl_week(timestamptz), public.cl_week_start(integer), public.cl_week_code(integer) from public;
grant execute on function public.leaderboard(text, text, text, text, integer), public.course_stats(text[]), public.weekly_overview(integer),
  public.league_preview(text), public.cl_week(timestamptz), public.cl_week_start(integer), public.cl_week_code(integer) to anon, authenticated;
grant execute on function public.create_league(text), public.join_league(text), public.leave_league(uuid), public.my_leagues(),
  public.league_detail(uuid), public.friends_activity(integer), public.my_notifications() to authenticated;
