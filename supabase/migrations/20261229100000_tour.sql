-- The 6° Tour: limited-time, timed championships with annual Tour points.
--
-- The calendar and the frozen courses live in the Worker (data/tour.json); the
-- Worker copies each championship's dates and tier here (tour_sync, never
-- changing one that has started). A ranked entry is registered by the Worker
-- when a signed-in player starts their first round of a championship course
-- (tour_enter): one per player per course (each length has its own code), so a
-- restarted or abandoned round never earns another ranked attempt. The ranked
-- result is the verified round played in that entry's own game room.
--
-- Ranking: stroke play. Every finished round ranks by total strokes, with a
-- timed-out or unfinished hole counted as the game's incomplete penalty; ties
-- share a position. An entry whose round was never finished has no position.
-- Championships settle after they close (tour_settle, idempotent: run by the
-- Worker's hourly schedule and on every Tour read), awarding points, trophies
-- and notifications once. Times are UTC. Safe to run more than once.

-- ---------- Tables ----------
create table if not exists public.tour_config (
  id smallint primary key default 1 check (id = 1),
  -- Category multipliers (1 Major, 2 Annual Championship, 3 Special Event), points by finishing position (best position first: [up to position, points]),
  -- points for every other finisher, and how long after closing a round in progress may still finish.
  points jsonb not null default '{"multipliers": {"1": 4, "2": 2, "3": 1},
    "positions": [[1, 100], [2, 80], [3, 65], [4, 55], [5, 45], [10, 30], [25, 20]], "other": 10}',
  grace interval not null default interval '3 hours'
);
insert into public.tour_config (id) values (1) on conflict do nothing;
-- An earlier draft of this file used four tiers: move its untouched defaults to the three categories.
update public.tour_config set points = jsonb_set(points, '{multipliers}', '{"1": 4, "2": 2, "3": 1}')
  where points -> 'multipliers' = '{"1": 4, "2": 3, "3": 2, "4": 1}'::jsonb;

create table if not exists public.tour_events (
  code text primary key check (code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  edition text not null,
  championship text not null,
  name text not null,
  tier smallint not null check (tier between 1 and 3), -- 1 Major, 2 Annual Championship, 3 Special Event
  major text check (major in ('academy', 'hollywood', 'british', 'legends')),
  year integer not null,
  holes smallint not null check (holes in (9, 18)),
  par integer not null,
  timer integer not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at)
);
create index if not exists tour_events_year on public.tour_events (year, holes);

create table if not exists public.tour_entries (
  user_id uuid not null references public.profiles (id) on delete cascade,
  code text not null references public.tour_events (code),
  room_code text not null,
  entered_at timestamptz not null default now(),
  primary key (user_id, code)
);
create table if not exists public.tour_results (
  code text not null references public.tour_events (code),
  user_id uuid not null references public.profiles (id) on delete cascade,
  position integer not null,
  strokes integer not null,
  par integer not null,
  points integer not null,
  primary key (code, user_id)
);
create index if not exists tour_results_user on public.tour_results (user_id);
create table if not exists public.tour_settled (code text primary key references public.tour_events (code), entrants integer not null, settled_at timestamptz not null default now());
create table if not exists public.tour_seasons (year integer, holes smallint, settled_at timestamptz not null default now(), primary key (year, holes));
create table if not exists public.tour_season_winners (
  year integer not null, holes smallint not null, user_id uuid not null references public.profiles (id) on delete cascade, points integer not null,
  primary key (year, holes, user_id)
);
create table if not exists public.tour_notified (code text not null, kind text not null, at timestamptz not null default now(), primary key (code, kind));

alter table public.tour_config enable row level security;
alter table public.tour_events enable row level security;
alter table public.tour_entries enable row level security;
alter table public.tour_results enable row level security;
alter table public.tour_settled enable row level security;
alter table public.tour_seasons enable row level security;
alter table public.tour_season_winners enable row level security;
alter table public.tour_notified enable row level security;
revoke all on public.tour_config, public.tour_events, public.tour_entries, public.tour_results, public.tour_settled,
  public.tour_seasons, public.tour_season_winners, public.tour_notified from anon, authenticated;
-- Players see their own entries and results directly; everything else is served by the functions below.
grant select on public.tour_entries, public.tour_results to authenticated;
drop policy if exists "own tour entries" on public.tour_entries;
create policy "own tour entries" on public.tour_entries for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "own tour results" on public.tour_results;
create policy "own tour results" on public.tour_results for select to authenticated using (user_id = (select auth.uid()));

-- Tour notifications.
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('friend_request', 'friend_accepted', 'challenge', 'challenge_done', 'weekly_win', 'league_join',
                  'group_invite', 'group_challenge', 'group_done', 'group_removed',
                  'tour_new', 'tour_major', 'tour_win', 'tour_award'));

-- ---------- Calendar and entries (Worker only) ----------
create or replace function public.tour_sync(p_events jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare e jsonb; n integer := 0;
begin
  for e in select * from jsonb_array_elements(p_events) loop
    insert into public.tour_events (code, edition, championship, name, tier, major, year, holes, par, timer, starts_at, ends_at)
    values (e ->> 'code', e ->> 'edition', e ->> 'championship', e ->> 'name', (e ->> 'tier')::smallint, e ->> 'major', (e ->> 'year')::integer,
      (e ->> 'holes')::smallint, (e ->> 'par')::integer, (e ->> 'timer')::integer, (e ->> 'starts_at')::timestamptz, (e ->> 'ends_at')::timestamptz)
    on conflict (code) do update set edition = excluded.edition, championship = excluded.championship, name = excluded.name, tier = excluded.tier,
      major = excluded.major, year = excluded.year, holes = excluded.holes, par = excluded.par, timer = excluded.timer,
      starts_at = excluded.starts_at, ends_at = excluded.ends_at
    where public.tour_events.starts_at > now() and excluded.starts_at > now(); -- frozen once started
    if found then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- A signed-in player's first round of a live championship course is their ranked entry.
create or replace function public.tour_enter(p_user uuid, p_code text, p_room text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare t public.tour_events;
begin
  select * into t from public.tour_events where code = upper(p_code);
  if t.code is null or now() < t.starts_at or now() >= t.ends_at then
    return jsonb_build_object('ranked', false, 'reason', 'closed');
  end if;
  if not exists (select 1 from public.profiles where id = p_user and username is not null) then
    return jsonb_build_object('ranked', false, 'reason', 'no_username');
  end if;
  insert into public.tour_entries (user_id, code, room_code) values (p_user, t.code, upper(p_room)) on conflict do nothing;
  if found then return jsonb_build_object('ranked', true); end if;
  return jsonb_build_object('ranked', false, 'reason', 'entered',
    'room', (select room_code from public.tour_entries where user_id = p_user and code = t.code));
end $$;

-- ---------- Boards ----------
-- The ranked round of each entry: the verified round recorded from the entry's own room.
create or replace function public.cl_tour_rows(p_code text)
returns table (user_id uuid, score integer, par integer, completed boolean, at timestamptz)
language sql stable security definer set search_path = '' as $$
  select e.user_id, g.strokes, g.par, true, g.finished_at
  from public.tour_entries e
  join public.tour_events t on t.code = e.code
  cross join public.tour_config c
  join lateral (select g.strokes, g.par, g.finished_at from public.games g
                where g.user_id = e.user_id and g.room_code = e.room_code and g.course_code = e.code and g.mode = 'course'
                  and g.verification = 'server' and g.finished_at < t.ends_at + c.grace
                order by g.finished_at limit 1) g on true
  where e.code = upper(p_code)
$$;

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
    if public.cl_best_counts(p_key) then
      return query select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at
        from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.verification = 'server' and g.finished_at >= since
        order by g.user_id, g.completed desc, g.strokes, g.finished_at;
    else
      return query select r.user_id, r.strokes, r.par, r.completed, r.finished_at from (
        select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at
        from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.competitive and g.verification = 'server'
        order by g.user_id, g.finished_at) r
        where r.finished_at >= since;
    end if;
  elsif p_board = 'tour' then
    return query select * from public.cl_tour_rows(p_key);
  elsif p_board = 'xp' then
    if p_period = 'all' then
      return query select pp.user_id, pp.xp, 0, true, pp.updated_at from public.player_progress pp where pp.xp > 0;
    else
      return query select e.user_id, sum(e.amount)::integer, 0, true, max(e.created_at)
        from public.xp_events e where e.created_at >= since group by e.user_id having sum(e.amount) > 0;
    end if;
  end if;
end $$;
revoke all on function public.cl_board_rows(text, text, text), public.cl_tour_rows(text) from public, anon, authenticated;

-- The shared leaderboard, now also for Tour courses (board 'tour', key: course code).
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
  if p_board not in ('daily', 'weekly', 'course', 'xp', 'tour') or p_period not in ('all', 'month', 'week')
     or not (p_scope in ('global', 'friends') or p_scope ~ '^league:[0-9a-f-]{36}$') then
    raise exception 'Unknown leaderboard' using errcode = '22023';
  end if;
  if p_board = 'weekly' and v_key is null then v_key := public.cl_week()::text; end if;
  if p_board = 'daily' and (v_key is null or v_key !~ '^\d{1,6}$') then raise exception 'Choose a day' using errcode = '22023'; end if;
  if p_board = 'weekly' and v_key !~ '^\d{1,5}$' then raise exception 'Choose a week' using errcode = '22023'; end if;
  if p_board in ('course', 'tour') and (v_key is null or upper(v_key) !~ '^[A-Z0-9]{6}$') then raise exception 'Choose a course' using errcode = '22023'; end if;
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

-- ---------- Points, settlement and trophies ----------
create or replace function public.cl_tour_points(p_position integer, p_tier integer) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce((select (x ->> 1)::integer from jsonb_array_elements(c.points -> 'positions') x
                   where p_position <= (x ->> 0)::integer order by (x ->> 0)::integer limit 1), (c.points ->> 'other')::integer)
         * coalesce((c.points -> 'multipliers' ->> p_tier::text)::integer, 1)
  from public.tour_config c
$$;

create or replace function public.cl_tour_award(p_user uuid, p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.player_achievements (user_id, achievement, source) values (p_user, p_key, 'server') on conflict do nothing;
  if found then
    insert into public.notifications (user_id, kind, ref) values (p_user, 'tour_award', p_key);
  end if;
end $$;

/** Settles every championship that has closed (and its season, once the year is over). Idempotent. */
create or replace function public.tour_settle() returns integer
language plpgsql security definer set search_path = '' as $$
declare t public.tour_events; r record; n integer := 0; g interval;
begin
  select grace into g from public.tour_config;
  -- Cheap exit when there's nothing to do (this runs on every Tour read).
  if not exists (select 1 from public.tour_events e where e.ends_at + g < now() and not exists (select 1 from public.tour_settled s where s.code = e.code))
     and not exists (select 1 from public.tour_events e where e.year < extract(year from now() - g) and not exists (select 1 from public.tour_seasons s where s.year = e.year and s.holes = e.holes)) then
    return 0;
  end if;
  perform pg_advisory_xact_lock(hashtext('tour_settle'));
  for t in select * from public.tour_events e where e.ends_at + g < now()
             and not exists (select 1 from public.tour_settled s where s.code = e.code) order by e.ends_at loop
    insert into public.tour_results (code, user_id, position, strokes, par, points)
      select t.code, x.user_id, x.pos, x.score, x.par, public.cl_tour_points(x.pos::integer, t.tier)
      from (select b.*, rank() over (order by b.score) as pos from public.cl_tour_rows(t.code) b) x
    on conflict do nothing;
    insert into public.tour_settled (code, entrants) values (t.code, (select count(*) from public.tour_entries where code = t.code)) on conflict do nothing;
    n := n + 1;
    -- Winners (a shared first place wins too) and trophies.
    for r in select user_id from public.tour_results where code = t.code and position = 1 loop
      insert into public.notifications (user_id, kind, ref) values (r.user_id, 'tour_win', t.code);
      perform public.cl_tour_award(r.user_id, 'tour_winner');
      if t.major is not null then perform public.cl_tour_award(r.user_id, 'tour_major_' || t.major); end if;
    end loop;
    for r in select user_id from public.tour_results where code = t.code loop
      perform public.cl_tour_award(r.user_id, 'tour_finisher');
    end loop;
    -- Grand Slam (all four Majors in one year) and Career Grand Slam (all four, any years), per length.
    for r in select w.user_id from public.tour_results w join public.tour_events e on e.code = w.code
             where w.position = 1 and e.major is not null and e.holes = t.holes and w.user_id in (select user_id from public.tour_results where code = t.code and position = 1)
             group by w.user_id having count(distinct e.major) = 4 loop
      perform public.cl_tour_award(r.user_id, 'tour_career_slam_' || t.holes);
    end loop;
    for r in select w.user_id from public.tour_results w join public.tour_events e on e.code = w.code
             where w.position = 1 and e.major is not null and e.holes = t.holes and e.year = t.year
               and w.user_id in (select user_id from public.tour_results where code = t.code and position = 1)
             group by w.user_id having count(distinct e.major) = 4 loop
      perform public.cl_tour_award(r.user_id, 'tour_grand_slam_' || t.holes);
    end loop;
  end loop;

  -- Seasons: once every championship of a year has settled, crown the Tour Champion of each length
  -- (and each group's champion).
  for r in select e.year, e.holes from public.tour_events e
           where not exists (select 1 from public.tour_seasons s where s.year = e.year and s.holes = e.holes)
           group by e.year, e.holes
           having bool_and(exists (select 1 from public.tour_settled s where s.code = e.code)) and max(e.ends_at) + g < now() loop
    insert into public.tour_season_winners (year, holes, user_id, points)
      select r.year, r.holes, s.user_id, s.pts from (
        select x.user_id, sum(x.points)::integer as pts, rank() over (order by sum(x.points) desc) as rk
        from public.tour_results x join public.tour_events e on e.code = x.code
        where e.year = r.year and e.holes = r.holes group by x.user_id) s
      where s.rk = 1
    on conflict do nothing;
    perform public.cl_tour_award(w.user_id, 'tour_season_champion') from public.tour_season_winners w where w.year = r.year and w.holes = r.holes;
    perform public.cl_tour_award(gw.user_id, 'tour_group_champion') from (
      select m.league_id, x.user_id, rank() over (partition by m.league_id order by sum(x.points) desc) as rk
      from public.league_members m join public.tour_results x on x.user_id = m.user_id join public.tour_events e on e.code = x.code
      where e.year = r.year and e.holes = r.holes
      group by m.league_id, x.user_id
      having (select count(*) from public.league_members m2 where m2.league_id = m.league_id) >= 3) gw
    where gw.rk = 1;
    insert into public.tour_seasons (year, holes) values (r.year, r.holes) on conflict do nothing;
  end loop;
  return n;
end $$;

/** Hourly: settle, then announce new championships to recent Tour players and upcoming Majors to active players. */
create or replace function public.tour_tick() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare t public.tour_events; settled integer; sent integer := 0;
begin
  settled := public.tour_settle();
  -- One announcement per championship (its 18-hole code stands for the edition).
  for t in select * from public.tour_events e where e.holes = 18 and e.starts_at <= now() and now() < e.starts_at + interval '2 days'
             and not exists (select 1 from public.tour_notified n where n.code = e.code and n.kind = 'tour_new') loop
    insert into public.tour_notified (code, kind) values (t.code, 'tour_new') on conflict do nothing;
    if found then
      insert into public.notifications (user_id, kind, ref)
        select distinct e.user_id, 'tour_new', t.code from public.tour_entries e where e.entered_at > now() - interval '120 days';
      sent := sent + 1;
    end if;
  end loop;
  for t in select * from public.tour_events e where e.holes = 18 and e.tier = 1 and e.starts_at - interval '3 days' <= now() and now() < e.starts_at
             and not exists (select 1 from public.tour_notified n where n.code = e.code and n.kind = 'tour_major') loop
    insert into public.tour_notified (code, kind) values (t.code, 'tour_major') on conflict do nothing;
    if found then
      insert into public.notifications (user_id, kind, ref)
        select distinct g.user_id, 'tour_major', t.code from public.games g join public.profiles p on p.id = g.user_id
        where g.finished_at > now() - interval '30 days' and p.username is not null;
      sent := sent + 1;
    end if;
  end loop;
  return jsonb_build_object('settled', settled, 'announced', sent);
end $$;

-- ---------- Reads ----------
create or replace function public.cl_tour_scope_ok(p_scope text, p_viewer uuid, p_user uuid, p_public boolean) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.cl_scope_ok(p_scope, p_viewer, p_user, p_public) and (p_viewer is null or p_user = p_viewer or not public.cl_blocked(p_viewer, p_user))
$$;

/** Annual Tour standings for one length: points, championships entered, wins and Majors won. */
create or replace function public.tour_standings(p_year integer, p_holes integer, p_scope text default 'global', p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_me uuid := auth.uid(); v jsonb;
begin
  perform public.tour_settle();
  if p_holes not in (9, 18) or not (p_scope in ('global', 'friends') or p_scope ~ '^league:[0-9a-f-]{36}$') then
    raise exception 'Unknown standings' using errcode = '22023';
  end if;
  if p_scope <> 'global' and v_me is null then raise exception 'Please sign in' using errcode = '28000'; end if;
  if p_scope like 'league:%' and not public.cl_in_league(substr(p_scope, 8)::uuid, v_me) then
    raise exception 'You are not in this group' using errcode = '42501';
  end if;
  with pts as (
    select x.user_id, sum(x.points)::integer as points, count(*)::integer as finished,
           count(*) filter (where x.position = 1)::integer as wins,
           count(*) filter (where x.position = 1 and e.major is not null)::integer as majors
    from public.tour_results x join public.tour_events e on e.code = x.code
    where e.year = p_year and e.holes = p_holes group by x.user_id
  ), ent as (
    select en.user_id, count(*)::integer as entered from public.tour_entries en join public.tour_events e on e.code = en.code
    where e.year = p_year and e.holes = p_holes group by en.user_id
  ), base as (
    select pts.*, coalesce(ent.entered, pts.finished) as entered, p.username, p.display_name, p.avatar,
           rank() over (order by pts.points desc) as rk
    from pts left join ent on ent.user_id = pts.user_id join public.profiles p on p.id = pts.user_id
    where p.username is not null and public.cl_tour_scope_ok(p_scope, v_me, pts.user_id, p.is_public)
  )
  select jsonb_build_object(
    'year', p_year, 'holes', p_holes, 'scope', p_scope,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('rank', rk, 'username', username, 'display_name', display_name, 'avatar', avatar,
              'points', points, 'entered', entered, 'wins', wins, 'majors', majors, 'me', user_id = v_me) order by rk, username)
              from base where rk <= least(greatest(p_limit, 1), 100)), '[]'::jsonb),
    'me', (select jsonb_build_object('rank', rk, 'points', points, 'entered', entered, 'wins', wins, 'majors', majors) from base where user_id = v_me),
    'total', (select count(*) from base),
    'season', jsonb_build_object(
      'championships', (select count(*) from public.tour_events where year = p_year and holes = p_holes),
      'settled', (select count(*) from public.tour_events e join public.tour_settled s on s.code = e.code where e.year = p_year and e.holes = p_holes)))
  into v;
  return v;
end $$;

/** The signed-in player's Tour: entries and ranked rounds, results, points, Majors and Tour trophies. */
create or replace function public.tour_me(p_year integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare u uuid := public.cl_me();
begin
  perform public.tour_settle();
  return jsonb_build_object(
    'entries', coalesce((select jsonb_agg(jsonb_build_object('code', e.code, 'room', e.room_code, 'entered_at', e.entered_at,
       'strokes', r.score, 'par', r.par, 'finished', r.user_id is not null)) from public.tour_entries e
       left join lateral (select * from public.cl_tour_rows(e.code) x where x.user_id = u) r on true
       join public.tour_events t on t.code = e.code where e.user_id = u and t.year >= p_year - 1), '[]'::jsonb),
    'results', coalesce((select jsonb_agg(jsonb_build_object('code', x.code, 'position', x.position, 'strokes', x.strokes, 'par', x.par, 'points', x.points,
       'year', t.year, 'holes', t.holes, 'tier', t.tier, 'major', t.major, 'name', t.name, 'entrants', s.entrants) order by t.ends_at desc)
       from public.tour_results x join public.tour_events t on t.code = x.code left join public.tour_settled s on s.code = x.code where x.user_id = u), '[]'::jsonb),
    'majors', coalesce((select jsonb_agg(jsonb_build_object('major', t.major, 'year', t.year, 'holes', t.holes))
       from public.tour_results x join public.tour_events t on t.code = x.code where x.user_id = u and x.position = 1 and t.major is not null), '[]'::jsonb),
    'seasons', coalesce((select jsonb_agg(jsonb_build_object('year', w.year, 'holes', w.holes, 'points', w.points)) from public.tour_season_winners w where w.user_id = u), '[]'::jsonb),
    'trophies', coalesce((select jsonb_agg(jsonb_build_object('key', a.achievement, 'at', a.earned_at)) from public.player_achievements a
       where a.user_id = u and a.achievement like 'tour\_%'), '[]'::jsonb));
end $$;

/** A player's public Major wins (for profiles): never anything private. */
create or replace function public.tour_majors(p_username text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('major', t.major, 'year', t.year, 'holes', t.holes)), '[]'::jsonb)
  from public.profiles p join public.tour_results x on x.user_id = p.id join public.tour_events t on t.code = x.code
  where lower(p.username) = lower(p_username) and p.is_public and x.position = 1 and t.major is not null
$$;

/** Settled championships with their winners, newest first; optionally one year and tier. */
create or replace function public.tour_history(p_year integer default null, p_tier integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_me uuid := auth.uid();
begin
  perform public.tour_settle();
  return coalesce((select jsonb_agg(jsonb_build_object('code', t.code, 'edition', t.edition, 'name', t.name, 'year', t.year, 'tier', t.tier, 'major', t.major,
      'holes', t.holes, 'par', t.par, 'starts_at', t.starts_at, 'ends_at', t.ends_at, 'entrants', s.entrants,
      'winners', coalesce((select jsonb_agg(jsonb_build_object('username', p.username, 'display_name', p.display_name, 'avatar', p.avatar, 'strokes', x.strokes))
         from public.tour_results x join public.profiles p on p.id = x.user_id
         where x.code = t.code and x.position = 1 and p.username is not null and public.cl_tour_scope_ok('global', v_me, x.user_id, p.is_public)), '[]'::jsonb),
      'mine', (select jsonb_build_object('position', x.position, 'strokes', x.strokes, 'points', x.points) from public.tour_results x where x.code = t.code and x.user_id = v_me))
    order by t.ends_at desc, t.holes)
    from public.tour_events t join public.tour_settled s on s.code = t.code
    where (p_year is null or t.year = p_year) and (p_tier is null or t.tier = p_tier)), '[]'::jsonb);
end $$;

-- Data export includes the Tour (the earlier export is kept as cl_export_core).
do $$ begin
  if not exists (select 1 from pg_proc where proname = 'cl_export_core' and pronamespace = 'public'::regnamespace) then
    alter function public.export_my_data() rename to cl_export_core;
  end if;
end $$;
create or replace function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := public.cl_me();
begin
  return public.cl_export_core() || jsonb_build_object(
    'tour_entries', coalesce((select jsonb_agg(to_jsonb(e) - 'user_id') from public.tour_entries e where e.user_id = u), '[]'::jsonb),
    'tour_results', coalesce((select jsonb_agg(to_jsonb(x) - 'user_id') from public.tour_results x where x.user_id = u), '[]'::jsonb),
    'tour_season_titles', coalesce((select jsonb_agg(to_jsonb(w) - 'user_id') from public.tour_season_winners w where w.user_id = u), '[]'::jsonb));
end $$;

revoke all on function public.tour_sync(jsonb), public.tour_enter(uuid, text, text), public.tour_settle(), public.tour_tick(),
  public.cl_tour_points(integer, integer), public.cl_tour_award(uuid, text), public.cl_tour_scope_ok(text, uuid, uuid, boolean),
  public.cl_export_core() from public, anon, authenticated;
grant execute on function public.tour_sync(jsonb), public.tour_enter(uuid, text, text), public.tour_tick() to service_role;
revoke all on function public.tour_standings(integer, integer, text, integer), public.tour_me(integer), public.tour_majors(text),
  public.tour_history(integer, integer), public.export_my_data(), public.leaderboard(text, text, text, text, integer) from public;
grant execute on function public.tour_standings(integer, integer, text, integer), public.tour_majors(text), public.tour_history(integer, integer),
  public.leaderboard(text, text, text, text, integer) to anon, authenticated;
grant execute on function public.tour_me(integer), public.export_my_data() to authenticated;

-- Make the new functions visible to the API at once.
notify pgrst, 'reload schema';
