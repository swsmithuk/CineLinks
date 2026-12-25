-- Handicap scoring: a capped 6° Handicap, playing handicaps locked at the start of each round,
-- Gross and Net views for official courses and The 6° Tour, a Tour Handicap Winner, and handicap
-- play for friends' challenges, group challenges and live rounds with friends.
--
-- Gross scores are never changed: they decide champions, rankings and Tour points as before.
-- Net = gross strokes - playing handicap, calculated here from the handicap the player held when
-- the round started, and stored with the result. Daily and Weekly Challenges stay gross only.

-- ---------- Settings ----------
update public.progression_config set settings = jsonb_set(settings, '{handicap}', (settings -> 'handicap') || jsonb_build_object(
  'max', 28.0,                    -- the highest 6° Handicap (18-hole equivalent)
  'nine_share', 0.5,              -- 9-hole rounds use half the handicap
  'max_playing_18', 28, 'max_playing_9', 14,
  'net_allow_provisional', false  -- net eligibility needs an established (20-round) and active handicap
)), updated_at = now();

-- ---------- The cap: stored values capped, the uncapped calculation kept ----------
alter table public.handicap_history add column if not exists raw numeric(5, 1);
update public.handicap_history set raw = value where raw is null;
update public.handicap_history set value = least(value, 28.0) where value > 28.0;

drop function if exists public.cl_hcp_calc(uuid, timestamptz);
/** Best 8 of the latest 20 (provisional from 5: the best 40%); value is capped at the maximum, raw is not. */
create function public.cl_hcp_calc(p_user uuid, p_until timestamptz default now(),
  out value numeric, out rounds integer, out provisional boolean, out raw numeric)
language plpgsql stable security definer set search_path = '' as $$
declare h jsonb := public.cl_pp_cfg() -> 'handicap'; k integer;
begin
  select count(*) into rounds from public.cl_hcp_rounds(p_user, p_until);
  if rounds < (h ->> 'provisional_min')::integer then value := null; provisional := true; return; end if;
  provisional := rounds < (h ->> 'window')::integer;
  k := case when provisional then greatest(1, round(rounds * (h ->> 'provisional_share')::numeric)::integer) else (h ->> 'best')::integer end;
  select round(avg(x.diff), 1) into raw from (select r.diff from public.cl_hcp_rounds(p_user, p_until) r order by r.diff limit k) x;
  value := least(raw, (h ->> 'max')::numeric);
end $$;

-- ---------- Playing handicaps, locked when the round starts ----------
alter table public.games
  add column if not exists hcp_index numeric(4, 1),      -- the 6° Handicap held when the round started
  add column if not exists hcp_provisional boolean,
  add column if not exists playing_hcp smallint,         -- strokes received (negative: a plus handicap); null = not eligible
  add column if not exists net_strokes smallint,         -- strokes - playing_hcp
  add column if not exists hcp_play boolean not null default false; -- a live round with friends set to use handicaps

/** The handicap a player held just before a moment: from rounds finished earlier only. */
create or replace function public.cl_hcp_at(p_user uuid, p_at timestamptz, out value numeric, out provisional boolean, out active boolean)
language sql stable security definer set search_path = '' as $$
  select x.value, x.provisional, x.at >= p_at - make_interval(days => (public.cl_pp_cfg() -> 'handicap' ->> 'inactive_days')::integer)
  from public.handicap_history x where x.user_id = p_user and x.at < p_at order by x.at desc, x.id desc limit 1
$$;

/** Full handicap for 18 holes (at most 28), half for 9 (at most 14), to the nearest stroke (halves away from zero). */
create or replace function public.cl_playing_hcp(p_index numeric, p_holes integer) returns integer
language sql stable security definer set search_path = '' as $$
  select case when p_index is null then null
    when p_holes = 9 then least(round(p_index * (h ->> 'nine_share')::numeric)::integer, (h ->> 'max_playing_9')::integer)
    else least(round(p_index)::integer, (h ->> 'max_playing_18')::integer) end
  from (select public.cl_pp_cfg() -> 'handicap' as h) c
$$;

create or replace function public.cl_games_hcp() returns trigger language plpgsql security definer set search_path = '' as $$
declare h record; cfg jsonb;
begin
  if new.verification = 'server' and new.mode in ('course', 'golf', 'live_golf') and new.hole_count in (9, 18)
     and new.daily_number is null and coalesce(upper(new.course_code), '') not like 'WEEK%' then
    begin
      cfg := public.cl_pp_cfg() -> 'handicap';
      select * into h from public.cl_hcp_at(new.user_id, coalesce(new.started_at, new.finished_at, now()));
      new.hcp_index := h.value;
      new.hcp_provisional := h.provisional;
      if h.value is not null and h.active and (not h.provisional or (cfg ->> 'net_allow_provisional')::boolean) then
        new.playing_hcp := public.cl_playing_hcp(h.value, new.hole_count);
        new.net_strokes := new.strokes - new.playing_hcp;
      end if;
    exception when others then
      raise warning 'handicap for a game of % failed: %', new.user_id, sqlerrm; -- never lose a result
    end;
  end if;
  return new;
end $$;
drop trigger if exists cl_games_hcp on public.games;
create trigger cl_games_hcp before insert on public.games for each row execute function public.cl_games_hcp();

-- ---------- Net rows: official courses and Tour championships ----------
-- The same round as the gross board (Tour: the first eligible attempt; first-attempt courses: the
-- first competitive round), counted only when its locked playing handicap made it eligible. Where a
-- course ranks each player's best round, the net board ranks their best net round.
create or replace function public.cl_net_rows(p_board text, p_key text, p_period text default 'all')
returns table (user_id uuid, score integer, par integer, completed boolean, at timestamptz, secs integer, gross integer, hcp integer)
language plpgsql stable security definer set search_path = '' as $$
declare since timestamptz := case p_period when 'week' then now() - interval '7 days' when 'month' then now() - interval '30 days' else '-infinity' end;
begin
  if p_board = 'tour' then
    return query select e.user_id, g.net_strokes::integer, g.par, true, g.finished_at, public.cl_game_secs(g.id), g.strokes, g.playing_hcp::integer
      from public.tour_entries e
      join public.tour_events t on t.code = e.code
      cross join public.tour_config c
      join lateral (select x.id, x.strokes, x.par, x.finished_at, x.net_strokes, x.playing_hcp from public.games x
                    where x.user_id = e.user_id and x.room_code = e.room_code and x.course_code = e.code and x.mode = 'course'
                      and x.verification = 'server' and x.finished_at < t.ends_at + c.grace
                    order by x.finished_at limit 1) g on true
      where e.code = upper(p_key) and g.playing_hcp is not null;
  elsif p_board = 'course' and upper(p_key) not like 'WEEK%' then
    if public.cl_monthly_ranked(p_key) or public.cl_best_counts(p_key) then
      return query select distinct on (g.user_id) g.user_id, g.net_strokes::integer, g.par, g.completed, g.finished_at, public.cl_game_secs(g.id), g.strokes, g.playing_hcp::integer
        from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.official and g.verification = 'server' and g.playing_hcp is not null
          and g.finished_at >= since and (g.competitive or not public.cl_monthly_ranked(p_key))
        order by g.user_id, g.completed desc, g.net_strokes, public.cl_game_secs(g.id) nulls last, g.finished_at;
    else
      return query select r.user_id, r.net_strokes::integer, r.par, r.completed, r.finished_at, public.cl_game_secs(r.id), r.strokes, r.playing_hcp::integer from (
        select distinct on (g.user_id) g.* from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.competitive and g.verification = 'server'
        order by g.user_id, g.finished_at) r
        where r.finished_at >= since and r.official and r.playing_hcp is not null;
    end if;
  end if;
end $$;

drop function if exists public.leaderboard(text, text, text, text, integer);

create or replace function public.leaderboard(p_board text, p_key text default null, p_scope text default 'global',
  p_period text default 'all', p_limit integer default 50, p_net boolean default false)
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
  if p_net and p_board not in ('course', 'tour') then raise exception 'Net scores are only for official courses and The 6° Tour' using errcode = '22023'; end if;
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
    from (select b.*, null::integer as gross, null::integer as hcp from public.cl_board_rows(p_board, v_key, p_period) b where not p_net
          union all select n.* from public.cl_net_rows(p_board, v_key, p_period) n where p_net) r
    join public.profiles p on p.id = r.user_id
    where p.username is not null and public.cl_scope_ok(p_scope, v_me, r.user_id, p.is_public)
      and (v_me is null or r.user_id = v_me or not public.cl_blocked(v_me, r.user_id))
  ), ranked as (
    select b.*, case when higher then rank() over (order by b.score desc)
                     else rank() over (order by b.completed desc, b.score, b.secs nulls last) end as rk
    from base b
  )
  select coalesce(jsonb_agg(jsonb_build_object('rank', rk, 'username', username, 'display_name', display_name, 'avatar', avatar, 'level', public.cl_level_of(user_id),
           'score', score, 'par', par, 'completed', completed, 'secs', secs, 'gross', gross, 'hcp', hcp, 'me', user_id = v_me)
           order by rk, at) filter (where rk <= least(greatest(p_limit, 1), 100)), '[]'::jsonb),
         (select jsonb_build_object('rank', r2.rk, 'score', r2.score, 'par', r2.par, 'completed', r2.completed, 'secs', r2.secs, 'gross', r2.gross, 'hcp', r2.hcp) from ranked r2 where r2.user_id = v_me),
         count(*)
    into v_rows, v_mine, v_total
  from ranked;

  return jsonb_build_object('board', p_board, 'key', v_key, 'scope', p_scope, 'period', p_period,
    'net', p_net, 'rows', v_rows, 'me', v_mine, 'total', v_total,
    'week', case when p_board = 'weekly' then jsonb_build_object('week', v_key::integer, 'code', public.cl_week_code(v_key::integer),
      'starts_at', public.cl_week_start(v_key::integer), 'ends_at', public.cl_week_start(v_key::integer + 1)) end);
end $$;

revoke all on function public.leaderboard(text, text, text, text, integer, boolean) from public;
grant execute on function public.leaderboard(text, text, text, text, integer, boolean) to anon, authenticated;

create or replace function public.cl_hcp_update(p_user uuid, p_game uuid, p_notify boolean default true) returns void
language plpgsql security definer set search_path = '' as $$
declare v_at timestamptz; c record; prev numeric; best numeric; h jsonb := public.cl_pp_cfg() -> 'handicap';
begin
  select finished_at into v_at from public.games where id = p_game;
  if not exists (select 1 from public.cl_hcp_rounds(p_user, v_at) r where r.game_id = p_game) then return; end if;
  select * into c from public.cl_hcp_calc(p_user, v_at);
  if c.value is null then return; end if;
  select x.value into prev from public.handicap_history x where x.user_id = p_user order by x.at desc, x.id desc limit 1;
  select min(x.value) into best from public.handicap_history x where x.user_id = p_user;
  insert into public.handicap_history (user_id, game_id, value, rounds, provisional, at, raw)
  values (p_user, p_game, c.value, c.rounds, c.provisional, v_at, c.raw) on conflict (user_id, game_id) do nothing;
  if not found or not p_notify then return; end if;
  if best is not null and c.value < best then
    perform public.cl_pp_note(p_user, 'hcp_best', c.value::text, 1);
  elsif prev is not null and prev - c.value >= (h ->> 'improvement')::numeric then
    perform public.cl_pp_note(p_user, 'hcp_drop', prev::text || ':' || c.value::text, 1);
  end if;
end $$;
create or replace function public.cl_hcp_json(p_user uuid, p_history boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c record; last_at timestamptz; old numeric; h jsonb := public.cl_pp_cfg() -> 'handicap';
begin
  select * into c from public.cl_hcp_calc(p_user, now());
  select max(r.at) into last_at from public.cl_hcp_rounds(p_user, now()) r;
  -- Trend: against the handicap of about a month ago (or the oldest record, if newer).
  select x.value into old from public.handicap_history x where x.user_id = p_user and x.at <= now() - interval '30 days' order by x.at desc limit 1;
  if old is null then select x.value into old from public.handicap_history x where x.user_id = p_user order by x.at, x.id limit 1; end if;
  return jsonb_build_object(
    'value', c.value, 'max', (h ->> 'max')::numeric, 'capped', c.raw > c.value, 'provisional', c.provisional, 'rounds', c.rounds, 'needed', (h ->> 'provisional_min')::integer,
    'inactive', last_at is null or last_at < now() - make_interval(days => (h ->> 'inactive_days')::integer), 'last_round', last_at,
    'best', (select min(x.value) from public.handicap_history x where x.user_id = p_user),
    'trend', case when c.value is not null and old is not null then round(c.value - old, 1) end,
    'history', case when p_history then coalesce((select jsonb_agg(jsonb_build_object('at', y.at, 'value', y.value, 'provisional', y.provisional) order by y.at)
      from (select * from public.handicap_history x where x.user_id = p_user order by x.at desc, x.id desc limit 30) y), '[]'::jsonb) end);
end $$;

-- ---------- The 6° Tour: the Handicap Winner (gross still decides the Champion and Tour points) ----------
alter table public.tour_results
  add column if not exists playing_hcp smallint,
  add column if not exists net_strokes smallint,
  add column if not exists net_position integer;

/** When a championship's results are final: net scores of eligible players, the net order and the Handicap Winner. */
create or replace function public.cl_tour_net(p_code text) returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if exists (select 1 from public.tour_results where code = p_code and net_position is not null) then return; end if; -- decided once
  update public.tour_results x set playing_hcp = n.hcp, net_strokes = n.score
    from public.cl_net_rows('tour', p_code) n where x.code = p_code and x.user_id = n.user_id;
  update public.tour_results x set net_position = o.pos
    from (select y.user_id, rank() over (order by y.net_strokes - y.par, y.active_seconds nulls last) as pos
          from public.tour_results y where y.code = p_code and y.net_strokes is not null) o
    where x.code = p_code and x.user_id = o.user_id;
  for r in select user_id from public.tour_results where code = p_code and net_position = 1 loop
    insert into public.notifications (user_id, kind, ref) values (r.user_id, 'tour_hcp_win', p_code);
    perform public.cl_tour_award(r.user_id, 'tour_handicap_winner');
  end loop;
end $$;
create or replace function public.cl_on_tour_results_net() returns trigger language plpgsql security definer set search_path = '' as $$
declare c text;
begin
  for c in select distinct code from new_rows loop
    begin
      perform public.cl_tour_net(c);
    exception when others then
      raise warning 'net results for % failed: %', c, sqlerrm; -- never block settlement
    end;
  end loop;
  return null;
end $$;
drop trigger if exists cl_tour_results_net on public.tour_results;
create trigger cl_tour_results_net after insert on public.tour_results referencing new table as new_rows
  for each statement execute function public.cl_on_tour_results_net();

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('friend_request', 'friend_accepted', 'challenge', 'challenge_done', 'weekly_win', 'league_join',
                  'group_invite', 'group_challenge', 'group_done', 'group_removed',
                  'tour_new', 'tour_major', 'tour_win', 'tour_award', 'share_done', 'share_beat', 'tour_hcp_win',
                  'pp_level', 'pp_warn', 'pp_bonus', 'hcp_best', 'hcp_drop'));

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
      'hcp_winners', coalesce((select jsonb_agg(jsonb_build_object('username', p.username, 'display_name', p.display_name, 'avatar', p.avatar, 'strokes', x.strokes, 'net', x.net_strokes, 'hcp', x.playing_hcp))
         from public.tour_results x join public.profiles p on p.id = x.user_id
         where x.code = t.code and x.net_position = 1 and p.username is not null and public.cl_tour_scope_ok('global', v_me, x.user_id, p.is_public)), '[]'::jsonb),
      'mine', (select jsonb_build_object('position', x.position, 'strokes', x.strokes, 'points', x.points, 'net_position', x.net_position, 'net', x.net_strokes, 'hcp', x.playing_hcp) from public.tour_results x where x.code = t.code and x.user_id = v_me))
    order by t.ends_at desc, t.holes)
    from public.tour_events t join public.tour_settled s on s.code = t.code
    where (p_year is null or t.year = p_year) and (p_tier is null or t.tier = p_tier)), '[]'::jsonb);
end $$;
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
    'results', coalesce((select jsonb_agg(jsonb_build_object('code', x.code, 'position', x.position, 'strokes', x.strokes, 'par', x.par, 'points', x.points, 'net_position', x.net_position, 'net', x.net_strokes, 'hcp', x.playing_hcp,
       'year', t.year, 'holes', t.holes, 'tier', t.tier, 'major', t.major, 'name', t.name, 'entrants', s.entrants) order by t.ends_at desc)
       from public.tour_results x join public.tour_events t on t.code = x.code left join public.tour_settled s on s.code = x.code where x.user_id = u), '[]'::jsonb),
    'majors', coalesce((select jsonb_agg(jsonb_build_object('major', t.major, 'year', t.year, 'holes', t.holes))
       from public.tour_results x join public.tour_events t on t.code = x.code where x.user_id = u and x.position = 1 and t.major is not null), '[]'::jsonb),
    'seasons', coalesce((select jsonb_agg(jsonb_build_object('year', w.year, 'holes', w.holes, 'points', w.points)) from public.tour_season_winners w where w.user_id = u), '[]'::jsonb),
    'trophies', coalesce((select jsonb_agg(jsonb_build_object('key', a.achievement, 'at', a.earned_at)) from public.player_achievements a
       where a.user_id = u and a.achievement like 'tour\_%'), '[]'::jsonb));
end $$;

-- ---------- Friends, groups and leagues: play with or without handicaps ----------
/** A result for a challenge; with handicaps on, also its locked playing handicap and net score. */
create or replace function public.cl_entry_json(g uuid, p_hcp boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('strokes', x.strokes, 'par', x.par, 'completed', x.completed)
    || case when p_hcp then jsonb_build_object('hcp', x.playing_hcp, 'net', x.net_strokes, 'secs', public.cl_game_secs(x.id)) else '{}'::jsonb end
  from public.games x where x.id = g
$$;

/** Net results of a live round with friends that was set to use handicaps (for players of that round only). */
create or replace function public.room_net(p_room text) returns jsonb language sql stable security definer set search_path = '' as $$
  with me as (select x.round from public.games x where x.user_id = public.cl_me() and x.room_code = upper(p_room) and x.hcp_play
              order by x.finished_at desc limit 1),
  g as (select distinct on (x.user_id) x.* from public.games x
        where x.room_code = upper(p_room) and x.hcp_play and x.verification = 'server' and x.round is not distinct from (select round from me)
          and exists (select 1 from me)
        order by x.user_id, x.finished_at desc)
  select coalesce(jsonb_agg(jsonb_build_object('username', p.username, 'display_name', p.display_name, 'avatar', p.avatar, 'me', g.user_id = public.cl_me(),
      'strokes', g.strokes, 'par', g.par, 'completed', g.completed, 'hcp', g.playing_hcp, 'net', g.net_strokes, 'secs', public.cl_game_secs(g.id))
      order by (g.net_strokes is null), g.completed desc, g.net_strokes, public.cl_game_secs(g.id) nulls last, g.strokes), '[]'::jsonb)
  from g join public.profiles p on p.id = g.user_id
$$;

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
    v_payload := jsonb_build_object('code', p_payload ->> 'code', 'name', left(coalesce(p_payload ->> 'name', p_payload ->> 'code'), 60), 'hcp', coalesce(p_payload -> 'hcp' = 'true'::jsonb, false));
    select id into v_game from public.games where user_id = v_me and verification = 'server' and course_code = v_payload ->> 'code' and completed order by strokes, finished_at limit 1;
  elsif p_kind = 'room' then
    if coalesce(p_payload ->> 'code', '') !~ '^[A-HJ-NP-Z2-9]{5}$' then raise exception 'That game code isn''t valid'; end if;
    v_payload := jsonb_build_object('code', p_payload ->> 'code', 'mode', left(coalesce(p_payload ->> 'mode', 'game'), 30), 'hcp', coalesce(p_payload -> 'hcp' = 'true'::jsonb, false));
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
    v_payload := jsonb_build_object('code', p_payload ->> 'code', 'name', left(coalesce(p_payload ->> 'name', p_payload ->> 'code'), 60), 'hcp', coalesce(p_payload -> 'hcp' = 'true'::jsonb, false));
    select id into v_from_game from public.games
     where user_id = v_me and verification = 'server' and course_code = v_payload ->> 'code' and completed order by strokes, finished_at limit 1;
  elsif p_kind = 'room' then
    if coalesce(p_payload ->> 'code', '') !~ '^[A-HJ-NP-Z2-9]{5}$' then raise exception 'That game code isn''t valid'; end if;
    v_payload := jsonb_build_object('code', p_payload ->> 'code', 'mode', left(coalesce(p_payload ->> 'mode', 'game'), 30), 'hcp', coalesce(p_payload -> 'hcp' = 'true'::jsonb, false));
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
              'result', case when e.game_id is not null then public.cl_entry_json(e.game_id, coalesce(c.payload -> 'hcp' = 'true'::jsonb, false)) end)
              order by (e.game_id is null), (select x.completed from public.games x where x.id = e.game_id) desc, (select x.strokes from public.games x where x.id = e.game_id), public.cl_game_secs(e.game_id) nulls last), '[]'::jsonb)
            from public.group_challenge_entries e where e.challenge_id = c.id)) order by (c.status = 'open' and c.expires_at > now()) desc, c.created_at desc), '[]'::jsonb)
      from (select * from public.group_challenges where group_id = p_id and status <> 'cancelled' order by created_at desc limit 20) c),
    'stats', public.cl_group_stats(p_id));
end $$;
create or replace function public.my_challenges()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_me uuid := public.cl_me();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'payload', c.payload, 'status',
        case when c.status = 'pending' and c.expires_at < now() then 'expired' else c.status end,
      'incoming', c.to_user = v_me, 'other', public.cl_card(case when c.to_user = v_me then c.from_user else c.to_user end),
      'mine', public.cl_entry_json(case when c.to_user = v_me then c.to_game else c.from_game end, coalesce(c.payload -> 'hcp' = 'true'::jsonb, false)),
      'theirs', case when c.status = 'completed' then public.cl_entry_json(case when c.to_user = v_me then c.from_game else c.to_game end, coalesce(c.payload -> 'hcp' = 'true'::jsonb, false)) end,
      'at', c.created_at) order by c.created_at desc)
    from (select * from public.challenges where v_me in (from_user, to_user)
          and (status = 'pending' or created_at > now() - interval '30 days') order by created_at desc limit 30) c), '[]');
end $$;
create or replace function public.record_game(p_user uuid, p_game jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  gid uuid; h jsonb; v_xp integer := 0; bonus integer := 0; d integer; new_ach text[] := '{}';
  v_mode text := p_game ->> 'mode';
  v_daily integer := (p_game ->> 'daily_number')::integer;
  v_holes integer := (p_game ->> 'hole_count')::integer;
  v_completed boolean := (p_game ->> 'completed')::boolean;
  v_competitive boolean := coalesce((p_game ->> 'competitive')::boolean, true);
  golf boolean := v_mode in ('golf', 'live_golf', 'match', 'course');
  all_done boolean := true; bogey_free boolean := true; daily_counted boolean := false;
  pr public.player_progress;
begin
  if not exists (select 1 from public.profiles where id = p_user) then
    raise exception 'unknown player';
  end if;
  insert into public.games (user_id, attempt_key, mode, room_code, round, course_code, course_version, official, daily_number,
    challenge_key, difficulty, category, timer_seconds, hole_count, strokes, par, completed, players, rank, outcome,
    competitive, verification, started_at, finished_at, hcp_play)
  values (p_user, p_game ->> 'attempt_key', v_mode, p_game ->> 'room_code', (p_game ->> 'round')::integer,
    p_game ->> 'course_code', p_game ->> 'course_version', coalesce((p_game ->> 'official')::boolean, false), v_daily,
    p_game ->> 'challenge_key', p_game ->> 'difficulty', p_game ->> 'category', coalesce((p_game ->> 'timer_seconds')::integer, 0),
    v_holes, (p_game ->> 'strokes')::integer, (p_game ->> 'par')::integer, v_completed,
    coalesce((p_game ->> 'players')::integer, 1), (p_game ->> 'rank')::integer, p_game ->> 'outcome',
    v_competitive, 'server', (p_game ->> 'started_at')::timestamptz, coalesce((p_game ->> 'finished_at')::timestamptz, now()),
    coalesce(p_game -> 'handicap' = 'true'::jsonb, false))
  on conflict (attempt_key) do nothing
  returning id into gid;
  if gid is null then
    return jsonb_build_object('duplicate', true);
  end if;

  for h in select * from jsonb_array_elements(coalesce(p_game -> 'holes', '[]'::jsonb)) loop
    insert into public.game_holes (game_id, hole_number, start_actor, target_actor, par, strokes, status, duration_ms)
    values (gid, (h ->> 'hole_number')::smallint, h ->> 'start_actor', h ->> 'target_actor', (h ->> 'par')::smallint,
      (h ->> 'strokes')::smallint, h ->> 'status', (h ->> 'duration_ms')::integer);
    d := (h ->> 'strokes')::integer - (h ->> 'par')::integer;
    if h ->> 'status' = 'completed' then
      update public.player_progress set
        holes = holes + 1, holes_completed = holes_completed + 1,
        strokes_completed = strokes_completed + (h ->> 'strokes')::integer,
        connections = connections + coalesce((h ->> 'connections')::integer, (h ->> 'strokes')::integer),
        aces = aces + (case when (h ->> 'strokes')::integer = 1 then 1 else 0 end),
        eagles = eagles + (case when (h ->> 'strokes')::integer > 1 and d <= -2 then 1 else 0 end),
        albatrosses = albatrosses + (case when (h ->> 'strokes')::integer > 1 and d <= -3 then 1 else 0 end),
        birdies = birdies + (case when (h ->> 'strokes')::integer > 1 and d = -1 then 1 else 0 end),
        pars = pars + (case when d = 0 then 1 else 0 end),
        bogeys = bogeys + (case when d = 1 then 1 else 0 end),
        worse = worse + (case when d > 1 then 1 else 0 end)
      where user_id = p_user;
      v_xp := v_xp + 10
        + case when (h ->> 'strokes')::integer = 1 then 50 when d <= -2 then 25 when d = -1 then 10 else 0 end;
      if d > 0 then bogey_free := false; end if;
    else
      update public.player_progress set holes = holes + 1 where user_id = p_user;
      all_done := false; bogey_free := false;
    end if;
  end loop;

  if golf and all_done and v_holes in (9, 18) then
    update public.player_progress set
      rounds = rounds + 1,
      under_par_rounds = under_par_rounds + (case when (p_game ->> 'strokes')::integer < (p_game ->> 'par')::integer then 1 else 0 end),
      bogey_free_rounds = bogey_free_rounds + (case when bogey_free then 1 else 0 end),
      official_courses = case when coalesce((p_game ->> 'official')::boolean, false) and not (p_game ->> 'course_code') = any (official_courses)
                              then official_courses || (p_game ->> 'course_code') else official_courses end
    where user_id = p_user;
    v_xp := v_xp + 40;
    if coalesce((p_game ->> 'official')::boolean, false) then
      bonus := public.award_xp(p_user, 60, 'official_course', p_game ->> 'course_code', gid); -- once per course
    end if;
  end if;

  if coalesce((p_game ->> 'players')::integer, 1) > 1 then
    update public.player_progress set multiplayer_games = multiplayer_games + 1,
      multiplayer_wins = multiplayer_wins + (case when p_game ->> 'outcome' = 'win' then 1 else 0 end)
    where user_id = p_user;
    if p_game ->> 'outcome' = 'win' then v_xp := v_xp + 30; end if;
  end if;

  -- The Daily counts once per day: the first recorded result.
  if v_mode = 'daily' and v_daily is not null then
    insert into public.daily_results (user_id, daily_number, game_id, strokes, par, completed, verification)
    values (p_user, v_daily, gid, (p_game ->> 'strokes')::integer, (p_game ->> 'par')::integer, v_completed, 'server')
    on conflict (user_id, daily_number) do nothing;
    daily_counted := found;
    if daily_counted then
      select * into pr from public.player_progress where user_id = p_user;
      update public.player_progress set
        daily_streak = case when pr.last_daily = v_daily - 1 then pr.daily_streak + 1
                            when pr.last_daily is not null and pr.last_daily >= v_daily then pr.daily_streak else 1 end,
        last_daily = greatest(coalesce(pr.last_daily, 0), v_daily)
      where user_id = p_user;
      update public.player_progress set best_streak = greatest(best_streak, daily_streak) where user_id = p_user;
      v_xp := v_xp + 15;
    end if;
  end if;

  perform public.award_xp(p_user, v_xp, 'game', gid::text, gid);

  -- Connection-database achievements stay provisional until connections are verified.
  if coalesce((p_game ->> 'record_set')::boolean, false) then
    insert into public.player_achievements (user_id, achievement, source, provisional) values (p_user, 'record_setter', 'server', true)
    on conflict do nothing;
    if found then new_ach := new_ach || 'record_setter'::text; end if;
  end if;
  if coalesce((p_game ->> 'new_connections')::integer, 0) > 0 then
    insert into public.player_achievements (user_id, achievement, source, provisional) values (p_user, 'trailblazer', 'server', true)
    on conflict do nothing;
    if found then new_ach := new_ach || 'trailblazer'::text; end if;
  end if;
  new_ach := new_ach || public.check_achievements(p_user, 'server');

  return jsonb_build_object('duplicate', false, 'game_id', gid, 'xp', v_xp + bonus, 'daily_counted', daily_counted, 'achievements', to_jsonb(new_ach));
end $$;

-- ---------- Handicap Winner honours on profiles; gross and net after a round ----------
create or replace function public.cl_public_progress(p_user uuid, p_stats boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select public.cl_pp_json(p_user) - 'pp' - 'floor' - 'next'
         || jsonb_build_object('hcp_wins', (select count(*) from public.tour_results x where x.user_id = p_user and x.net_position = 1))
         || case when p_stats then jsonb_build_object('handicap', public.cl_hcp_json(p_user, false) - 'history' - 'needed') else '{}'::jsonb end
$$;
create or replace function public.my_progress() returns jsonb language plpgsql security definer set search_path = '' as $$
declare u uuid := public.cl_me(); cfg jsonb := public.cl_pp_cfg(); pr public.player_progress; F jsonb := cfg -> 'poor_form';
begin
  perform public.cl_pp_settle(u);
  select * into pr from public.player_progress where user_id = u;
  return public.cl_pp_json(u) || jsonb_build_object(
    'week', jsonb_build_object('earned', (select coalesce(sum(amount), 0) from public.pp_events where user_id = u and week = public.cl_week()
                                            and amount > 0 and kind in ('participation', 'performance', 'winner')),
                               'cap', (cfg ->> 'weekly_cap')::integer, 'ends_at', public.cl_week_start(public.cl_week() + 1)),
    'xp', coalesce(pr.xp, 0), 'streak', coalesce(pr.daily_streak, 0), 'best_streak', coalesce(pr.best_streak, 0),
    'handicap', public.cl_hcp_json(u, true),
    'tour', jsonb_build_object(
      'points', (select coalesce(sum(x.points), 0) from public.tour_results x join public.tour_events e on e.code = x.code where x.user_id = u and e.year = extract(year from now())::integer),
      'wins', (select count(*) from public.tour_results x where x.user_id = u and x.position = 1),
      'majors', (select count(*) from public.tour_results x join public.tour_events e on e.code = x.code where x.user_id = u and x.position = 1 and e.major is not null),
      'seasons', (select count(*) from public.tour_season_winners w where w.user_id = u),
      'hcp_wins', (select count(*) from public.tour_results x where x.user_id = u and x.net_position = 1)),
    'form', (select count(*) = (F ->> 'rounds')::integer and bool_and(x.strokes - x.par >= x.hole_count * (F ->> 'per_hole')::integer)
             from (select strokes, par, hole_count from public.games where user_id = u and verification = 'server' and competitive and mode = 'course'
                   and hole_count > 1 and timer_seconds > 0 order by finished_at desc limit (F ->> 'rounds')::integer) x));
end $$;
create or replace function public.my_round_points(p_room text) returns jsonb language sql stable security definer set search_path = '' as $$
  with g as (select id, strokes, par, hole_count, hcp_index, playing_hcp, net_strokes from public.games where user_id = public.cl_me() and room_code = upper(p_room) and verification = 'server'
             order by finished_at desc limit 1)
  select public.cl_pp_json(public.cl_me()) || jsonb_build_object(
    'found', exists (select 1 from g),
    'score', (select jsonb_build_object('strokes', strokes, 'par', par, 'holes', hole_count, 'index', hcp_index, 'hcp', playing_hcp, 'net', net_strokes) from g),
    'items', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'reason', e.reason, 'ref', e.ref, 'requested', e.requested, 'amount', e.amount, 'note', e.note) order by e.id)
                       from public.pp_events e where e.game_id = (select id from g)), '[]'::jsonb),
    'net', (select coalesce(sum(e.amount), 0) from public.pp_events e where e.game_id = (select id from g)))
$$;


-- ---------- Access ----------
revoke all on function public.cl_hcp_calc(uuid, timestamptz), public.cl_hcp_at(uuid, timestamptz), public.cl_playing_hcp(numeric, integer),
  public.cl_games_hcp(), public.cl_net_rows(text, text, text), public.cl_tour_net(text), public.cl_on_tour_results_net(),
  public.cl_entry_json(uuid, boolean) from public, anon, authenticated;
revoke all on function public.room_net(text) from public, anon;
grant execute on function public.room_net(text) to authenticated;

notify pgrst, 'reload schema';
