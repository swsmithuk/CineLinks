-- Competitive ranking: lowest score, then the fastest verified active playing time; equal on both share a place.
-- Active time is measured by the game room (per hole, from the actors being revealed to the player's result,
-- capped at the hole's limit; never between holes, on scorecards or before Play) and stored in
-- game_holes.duration_ms. Games recorded before this have no time: they are never given one, and rank
-- after a timed result with the same score. Settled results (weekly winners, Tour results, season winners)
-- are never recalculated.

-- A game's total active time in whole seconds; null unless every hole was timed.
create or replace function public.cl_game_secs(p_game uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case when count(*) > 0 and count(*) = count(h.duration_ms) then round(sum(h.duration_ms)::numeric / 1000)::integer end
  from public.game_holes h where h.game_id = p_game
$$;
revoke all on function public.cl_game_secs(uuid) from public, anon, authenticated;

alter table public.tour_results add column if not exists active_seconds integer check (active_seconds >= 0);

-- The row functions gain the time column (a new result type, so they are recreated).
drop function if exists public.cl_board_rows(text, text, text);
drop function if exists public.cl_tour_rows(text);


create or replace function public.cl_tour_rows(p_code text)
returns table (user_id uuid, score integer, par integer, completed boolean, at timestamptz, secs integer)
language sql stable security definer set search_path = '' as $$
  select e.user_id, g.strokes, g.par, true, g.finished_at, public.cl_game_secs(g.id)
  from public.tour_entries e
  join public.tour_events t on t.code = e.code
  cross join public.tour_config c
  join lateral (select g.id, g.strokes, g.par, g.finished_at from public.games g
                where g.user_id = e.user_id and g.room_code = e.room_code and g.course_code = e.code and g.mode = 'course'
                  and g.verification = 'server' and g.finished_at < t.ends_at + c.grace
                order by g.finished_at limit 1) g on true
  where e.code = upper(p_code)
$$;

create or replace function public.cl_board_rows(p_board text, p_key text, p_period text default 'all')
returns table (user_id uuid, score integer, par integer, completed boolean, at timestamptz, secs integer)
language plpgsql stable security definer set search_path = '' as $$
declare
  since timestamptz := case p_period when 'week' then now() - interval '7 days' when 'month' then now() - interval '30 days' else '-infinity' end;
  w integer;
begin
  if p_board = 'daily' then
    return query select d.user_id, d.strokes, d.par, d.completed, d.created_at, public.cl_game_secs(d.game_id)
      from public.daily_results d where d.daily_number = p_key::integer and d.verification = 'server';
  elsif p_board = 'weekly' then
    w := p_key::integer;
    return query select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at, public.cl_game_secs(g.id) as secs
      from public.games g
      where g.course_code = public.cl_week_code(w) and g.mode = 'course' and g.verification = 'server'
        and g.finished_at >= public.cl_week_start(w) and g.finished_at < public.cl_week_start(w + 1)
      order by g.user_id, g.finished_at;
  elsif p_board = 'course' then
    if public.cl_monthly_ranked(p_key) then
      -- A monthly Ranked edition: each player's best ranked round (rounds started during its month).
      return query select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at, public.cl_game_secs(g.id) as secs
        from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.competitive and g.verification = 'server' and g.finished_at >= since
        order by g.user_id, g.completed desc, g.strokes, public.cl_game_secs(g.id) nulls last, g.finished_at;
    elsif public.cl_best_counts(p_key) then
      return query select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at, public.cl_game_secs(g.id) as secs
        from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.verification = 'server' and g.finished_at >= since
        order by g.user_id, g.completed desc, g.strokes, public.cl_game_secs(g.id) nulls last, g.finished_at;
    else
      return query select r.user_id, r.strokes, r.par, r.completed, r.finished_at, r.secs from (
        select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at, public.cl_game_secs(g.id) as secs
        from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.competitive and g.verification = 'server'
        order by g.user_id, g.finished_at) r
        where r.finished_at >= since;
    end if;
  elsif p_board = 'tour' then
    return query select * from public.cl_tour_rows(p_key);
  elsif p_board = 'xp' then
    if p_period = 'all' then
      return query select pp.user_id, pp.xp, 0, true, pp.updated_at, null::integer from public.player_progress pp where pp.xp > 0;
    else
      return query select e.user_id, sum(e.amount)::integer, 0, true, max(e.created_at), null::integer
        from public.xp_events e where e.created_at >= since group by e.user_id having sum(e.amount) > 0;
    end if;
  end if;
end $$;

revoke all on function public.cl_board_rows(text, text, text), public.cl_tour_rows(text) from public, anon, authenticated;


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
                     else rank() over (order by b.completed desc, b.score, b.secs nulls last) end as rk
    from base b
  )
  select coalesce(jsonb_agg(jsonb_build_object('rank', rk, 'username', username, 'display_name', display_name, 'avatar', avatar,
           'score', score, 'par', par, 'completed', completed, 'secs', secs, 'me', user_id = v_me)
           order by rk, at) filter (where rk <= least(greatest(p_limit, 1), 100)), '[]'::jsonb),
         (select jsonb_build_object('rank', r2.rk, 'score', r2.score, 'par', r2.par, 'completed', r2.completed, 'secs', r2.secs) from ranked r2 where r2.user_id = v_me),
         count(*)
    into v_rows, v_mine, v_total
  from ranked;

  return jsonb_build_object('board', p_board, 'key', v_key, 'scope', p_scope, 'period', p_period,
    'rows', v_rows, 'me', v_mine, 'total', v_total,
    'week', case when p_board = 'weekly' then jsonb_build_object('week', v_key::integer, 'code', public.cl_week_code(v_key::integer),
      'starts_at', public.cl_week_start(v_key::integer), 'ends_at', public.cl_week_start(v_key::integer + 1)) end);
end $$;

create or replace function public.course_stats(p_codes text[])
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(c.code, jsonb_build_object(
    'rounds', (select count(*) from public.games g where g.course_code = c.code and g.mode = 'course' and g.verification = 'server'),
    'players', (select count(distinct g.user_id) from public.games g where g.course_code = c.code and g.mode = 'course' and g.verification = 'server'),
    'record', (select jsonb_build_object('username', p.username, 'display_name', p.display_name, 'strokes', r.score, 'par', r.par, 'at', r.at)
               from public.cl_board_rows('course', c.code) r join public.profiles p on p.id = r.user_id
               where r.completed and p.is_public and p.username is not null order by r.score, r.secs nulls last, r.at limit 1),
    'mine', case when auth.uid() is not null then (
      select jsonb_build_object('rounds', count(*), 'best', min(g.strokes) filter (where g.completed),
        'ranked', (select jsonb_build_object('strokes', r.score, 'par', r.par, 'completed', r.completed)
                   from public.cl_board_rows('course', c.code) r where r.user_id = auth.uid()))
      from public.games g where g.course_code = c.code and g.mode = 'course' and g.verification = 'server' and g.user_id = auth.uid()) end
  )), '{}'::jsonb)
  from (select distinct upper(x) as code from unnest(p_codes[1:40]) x where upper(x) ~ '^[A-Z0-9]{6}$') c
$$;

create or replace function public.cl_settle_weeks() returns void
language plpgsql security definer set search_path = '' as $$
declare w integer; n integer; best record;
begin
  for w in select g from generate_series(1, public.cl_week() - 1) g
           where not exists (select 1 from public.weekly_settled s where s.week = g) loop
    select count(*) into n from public.cl_board_rows('weekly', w::text);
    insert into public.weekly_settled (week, entrants) values (w, n) on conflict do nothing;
    if not found then continue; end if;
    select r.score, r.completed, r.secs into best from public.cl_board_rows('weekly', w::text) r order by r.completed desc, r.score, r.secs nulls last limit 1;
    if best is null or not best.completed then continue; end if;
    insert into public.weekly_winners (week, user_id, strokes, par)
      select w, r.user_id, r.score, r.par from public.cl_board_rows('weekly', w::text) r where r.completed and r.score = best.score and r.secs is not distinct from best.secs
      on conflict do nothing;
    insert into public.player_achievements (user_id, achievement, source)
      select ww.user_id, 'weekly_champion', 'server' from public.weekly_winners ww where ww.week = w
      on conflict do nothing;
    insert into public.notifications (user_id, kind, ref)
      select ww.user_id, 'weekly_win', w::text from public.weekly_winners ww where ww.week = w;
  end loop;
end $$;

create or replace function public.cl_league_table(p_id uuid)
returns table (user_id uuid, points bigint, played bigint, wins bigint)
language sql stable security definer set search_path = '' as $$
  with l as (select created_at from public.leagues where id = p_id),
  res as (
    select wk.w, r.user_id, r.score, r.completed, r.secs
    from generate_series(public.cl_week((select created_at from l)), public.cl_week()) as wk(w)
    cross join lateral public.cl_board_rows('weekly', wk.w::text) r
    where public.cl_in_league(p_id, r.user_id)
  ), ranked as (
    select *, rank() over (partition by w order by completed desc, score, secs nulls last) rk, count(*) over (partition by w) n from res
  )
  select m.user_id, coalesce(sum(r.n - r.rk + 1), 0), count(r.w), count(*) filter (where r.rk = 1 and r.w < public.cl_week())
  from public.league_members m left join ranked r on r.user_id = m.user_id
  where m.league_id = p_id group by m.user_id
$$;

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
    insert into public.tour_results (code, user_id, position, strokes, par, points, active_seconds)
      select t.code, x.user_id, x.pos, x.score, x.par, public.cl_tour_points(x.pos::integer, t.tier), x.secs
      from (select b.*, rank() over (order by b.score, b.secs nulls last) as pos from public.cl_tour_rows(t.code) b) x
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
        select x.user_id, sum(x.points)::integer as pts, rank() over (order by sum(x.points) desc, case when count(*) = count(x.active_seconds) then sum(x.active_seconds) end nulls last) as rk
        from public.tour_results x join public.tour_events e on e.code = x.code
        where e.year = r.year and e.holes = r.holes group by x.user_id) s
      where s.rk = 1
    on conflict do nothing;
    perform public.cl_tour_award(w.user_id, 'tour_season_champion') from public.tour_season_winners w where w.year = r.year and w.holes = r.holes;
    perform public.cl_tour_award(gw.user_id, 'tour_group_champion') from (
      select m.league_id, x.user_id, rank() over (partition by m.league_id order by sum(x.points) desc, case when count(*) = count(x.active_seconds) then sum(x.active_seconds) end nulls last) as rk
      from public.league_members m join public.tour_results x on x.user_id = m.user_id join public.tour_events e on e.code = x.code
      where e.year = r.year and e.holes = r.holes
      group by m.league_id, x.user_id
      having (select count(*) from public.league_members m2 where m2.league_id = m.league_id) >= 3) gw
    where gw.rk = 1;
    insert into public.tour_seasons (year, holes) values (r.year, r.holes) on conflict do nothing;
  end loop;
  return n;
end $$;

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
           count(*) filter (where x.position = 1 and e.major is not null)::integer as majors,
           case when count(*) = count(x.active_seconds) then sum(x.active_seconds)::integer end as secs
    from public.tour_results x join public.tour_events e on e.code = x.code
    where e.year = p_year and e.holes = p_holes group by x.user_id
  ), ent as (
    select en.user_id, count(*)::integer as entered from public.tour_entries en join public.tour_events e on e.code = en.code
    where e.year = p_year and e.holes = p_holes group by en.user_id
  ), base as (
    select pts.*, coalesce(ent.entered, pts.finished) as entered, p.username, p.display_name, p.avatar,
           rank() over (order by pts.points desc, pts.secs nulls last) as rk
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
              order by (e.game_id is null), (select x.completed from public.games x where x.id = e.game_id) desc, (select x.strokes from public.games x where x.id = e.game_id), public.cl_game_secs(e.game_id) nulls last), '[]'::jsonb)
            from public.group_challenge_entries e where e.challenge_id = c.id)) order by (c.status = 'open' and c.expires_at > now()) desc, c.created_at desc), '[]'::jsonb)
      from (select * from public.group_challenges where group_id = p_id and status <> 'cancelled' order by created_at desc limit 20) c),
    'stats', public.cl_group_stats(p_id));
end $$;

create or replace function public.cl_group_stats(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with m as (select user_id from public.league_members where league_id = p_id),
  bd as (select d.user_id, d.daily_number, d.strokes, d.par from public.daily_results d join m using (user_id)
         where d.verification = 'server' and d.completed order by d.strokes - d.par, public.cl_game_secs(d.game_id) nulls last, d.created_at limit 1),
  bw as (select g.user_id, g.course_code, g.strokes, g.par from public.games g join m using (user_id)
         where g.verification = 'server' and g.mode = 'course' and g.completed and g.course_code like 'WEEK%' order by g.strokes - g.par, public.cl_game_secs(g.id) nulls last, g.finished_at limit 1),
  cw as (select x.user_id, count(*) n from (
           select distinct on (c.id) e.user_id from public.group_challenges c join public.group_challenge_entries e on e.challenge_id = c.id join public.games g on g.id = e.game_id
           where c.group_id = p_id and c.status = 'completed' and g.completed order by c.id, g.strokes, public.cl_game_secs(g.id) nulls last, g.finished_at) x
         group by x.user_id order by n desc limit 1)
  select jsonb_build_object(
    'members', (select count(*) from m),
    'dailies', (select count(*) from public.daily_results d join m using (user_id) where d.verification = 'server'),
    'challenges', (select count(*) from public.group_challenges where group_id = p_id and status = 'completed'),
    'best_daily', (select jsonb_build_object('who', public.cl_card(user_id), 'number', daily_number, 'strokes', strokes, 'par', par) from bd),
    'best_weekly', (select jsonb_build_object('who', public.cl_card(user_id), 'code', course_code, 'strokes', strokes, 'par', par) from bw),
    'challenge_wins', (select jsonb_build_object('who', public.cl_card(user_id), 'n', n) from cw))
$$;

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
            order by e.game_id is null, e.completed desc nulls last, e.strokes, public.cl_game_secs(e.game_id) nulls last, e.finished_at)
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
