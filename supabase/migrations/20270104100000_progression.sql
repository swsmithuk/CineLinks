-- Player progression: Player Points (PP) and levels, the 6° Handicap, and their audit trail.
--
-- Four separate measures: lifetime XP (player_progress.xp, unchanged), PP (this file: earned and
-- lost, sets the level), the 6° Handicap (ability, from verified timed rounds) and Tour points
-- (tour_results, unchanged). Achievements, trophies and records stay permanent.
--
-- Everything is calculated here, on the server, from verified games. Every change to a player's PP
-- is one row in pp_events, unique per (player, reason, reference), so an award or deduction can
-- never be applied twice, whatever retries or devices are involved. All numbers live in
-- progression_config so they can be tuned without code changes.

-- ---------- Settings (one row; the rules are public through progression_rules()) ----------
create table if not exists public.progression_config (
  id boolean primary key default true check (id),
  settings jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.progression_config (settings) values (jsonb_build_object(
  'levels', '[
    {"n": 1, "name": "The Extra", "pp": 0}, {"n": 2, "name": "Rookie Player", "pp": 40},
    {"n": 3, "name": "Supporting Player", "pp": 120}, {"n": 4, "name": "Leading Player", "pp": 300},
    {"n": 5, "name": "Club Star", "pp": 650}, {"n": 6, "name": "Tour Professional", "pp": 1200},
    {"n": 7, "name": "Box Office Star", "pp": 2200}, {"n": 8, "name": "Tour Headliner", "pp": 4000},
    {"n": 9, "name": "Major Champion", "pp": 7000}, {"n": 10, "name": "Screen Legend", "pp": 15000}]'::jsonb,
  'participation', '{"daily": 15, "weekly": 45, "official9": 35, "official18": 60, "event": 60, "major": 100, "friend": 10}'::jsonb,
  'performance', '{"at_par": 5, "under_par": 10, "under_per_hole": 20, "ace": 5, "personal_best": 10, "tour_win": 30, "major_win": 75}'::jsonb,
  'loyalty', '{"streaks": {"7": 25, "30": 100, "100": 300, "365": 1000}, "all_majors": 150}'::jsonb,
  'weekly_cap', 350,
  'deductions', jsonb_build_object(
    'daily_full', 5, 'daily_mid', 3, 'daily_mid_pp', -5, 'daily_low_pp', -15,
    'missed_weekly', -10, 'inactive', '[-35, -50, -75]'::jsonb,
    'grace_days', 7, 'daily_epoch', '2026-12-01',
    -- Weekly deductions start with the first full week after this migration: never retrospective.
    'start_week', public.cl_week() + 1),
  'poor_form', '{"rounds": 3, "per_hole": 1, "pp": -5}'::jsonb,
  'handicap', '{"window": 20, "best": 8, "provisional_min": 5, "provisional_share": 0.4, "inactive_days": 30, "improvement": 1.0}'::jsonb,
  'notify', '{"demotion_margin": 25, "repeat_days": 7}'::jsonb))
on conflict (id) do nothing;
-- Read through progression_rules() only (no direct table access, like every other table).
alter table public.progression_config enable row level security;
revoke all on public.progression_config from anon, authenticated;

create or replace function public.cl_pp_cfg() returns jsonb language sql stable security definer set search_path = '' as $$
  select settings from public.progression_config
$$;
create or replace function public.cl_level_for(p_pp integer) returns integer language sql stable security definer set search_path = '' as $$
  select coalesce(max((l ->> 'n')::integer), 1) from jsonb_array_elements(public.cl_pp_cfg() -> 'levels') l where (l ->> 'pp')::integer <= greatest(p_pp, 0)
$$;
create or replace function public.cl_level_name(p_level integer) returns text language sql stable security definer set search_path = '' as $$
  select l ->> 'name' from jsonb_array_elements(public.cl_pp_cfg() -> 'levels') l where (l ->> 'n')::integer = p_level
$$;
create or replace function public.cl_level_floor(p_level integer) returns integer language sql stable security definer set search_path = '' as $$
  select (l ->> 'pp')::integer from jsonb_array_elements(public.cl_pp_cfg() -> 'levels') l where (l ->> 'n')::integer = p_level
$$;

-- ---------- State, ledger and handicap history ----------
create table if not exists public.pp_state (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  balance integer not null default 0 check (balance >= 0),
  level integer not null default 1,
  highest_level integer not null default 1,
  settled_week integer not null, -- last week whose deductions have been applied
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.pp_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  week integer not null,
  kind text not null check (kind in ('participation', 'performance', 'winner', 'loyalty', 'deduction')),
  reason text not null,
  ref text not null,
  game_id uuid references public.games (id) on delete set null,
  requested integer not null, -- what the rule gives
  amount integer not null,    -- what was applied (after the weekly cap or the zero floor)
  balance integer not null,   -- the balance after this change
  note text,
  created_at timestamptz not null default now(),
  unique (user_id, reason, ref)
);
create index if not exists pp_events_user on public.pp_events (user_id, created_at desc, id desc);
create index if not exists pp_events_week on public.pp_events (user_id, week);
-- One participation award per round, whatever it qualified for.
create unique index if not exists pp_events_one_participation on public.pp_events (game_id) where kind = 'participation';
create table if not exists public.handicap_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  game_id uuid references public.games (id) on delete set null,
  value numeric(4, 1) not null,
  rounds integer not null,
  provisional boolean not null,
  at timestamptz not null,
  unique (user_id, game_id)
);
create index if not exists handicap_history_user on public.handicap_history (user_id, at desc, id desc);

alter table public.pp_state enable row level security;
alter table public.pp_events enable row level security;
alter table public.handicap_history enable row level security;
drop policy if exists "own pp state" on public.pp_state;
create policy "own pp state" on public.pp_state for select using (user_id = auth.uid());
drop policy if exists "own pp events" on public.pp_events;
create policy "own pp events" on public.pp_events for select using (user_id = auth.uid());
drop policy if exists "own handicap history" on public.handicap_history;
create policy "own handicap history" on public.handicap_history for select using (user_id = auth.uid());
revoke all on public.pp_state, public.pp_events, public.handicap_history from anon, authenticated;
grant select on public.pp_state, public.pp_events, public.handicap_history to authenticated;

-- New in-app updates.
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('friend_request', 'friend_accepted', 'challenge', 'challenge_done', 'weekly_win', 'league_join',
                  'group_invite', 'group_challenge', 'group_done', 'group_removed',
                  'tour_new', 'tour_major', 'tour_win', 'tour_award', 'share_done', 'share_beat',
                  'pp_level', 'pp_warn', 'pp_bonus', 'hcp_best', 'hcp_drop'));

/** An update, unless the same one was sent recently (no repeats). */
create or replace function public.cl_pp_note(p_user uuid, p_kind text, p_ref text, p_days integer default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.notifications where user_id = p_user and kind = p_kind and ref = p_ref
             and created_at > now() - make_interval(days => coalesce(p_days, (public.cl_pp_cfg() -> 'notify' ->> 'repeat_days')::integer))) then
    return;
  end if;
  insert into public.notifications (user_id, kind, ref) values (p_user, p_kind, p_ref);
end $$;

/** A player's PP record, created on their first verified game; deductions only ever cover weeks after it. */
create or replace function public.cl_pp_ensure(p_user uuid) returns void language sql security definer set search_path = '' as $$
  insert into public.pp_state (user_id, settled_week)
  values (p_user, greatest(public.cl_week() - 1, (public.cl_pp_cfg() -> 'deductions' ->> 'start_week')::integer - 1))
  on conflict (user_id) do nothing
$$;

/**
 * Apply one PP change, once. Ordinary earnings (participation, performance, winners) stop at the
 * weekly cap; loyalty milestones are exempt; deductions never take the balance below zero. The
 * applied amount is returned (null when this change was already made).
 */
create or replace function public.cl_pp_add(p_user uuid, p_kind text, p_reason text, p_ref text, p_amount integer,
  p_game uuid default null, p_at timestamptz default now(), p_notify boolean default true, p_note text default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  cfg jsonb := public.cl_pp_cfg();
  st public.pp_state;
  v_week integer := public.cl_week(p_at);
  used integer;
  amt integer := p_amount;
  v_new integer;
  lv integer;
begin
  perform public.cl_pp_ensure(p_user);
  select * into st from public.pp_state where user_id = p_user for update; -- one change at a time per player
  if exists (select 1 from public.pp_events where user_id = p_user and reason = p_reason and ref = p_ref) then return null; end if;
  if amt > 0 and p_kind in ('participation', 'performance', 'winner') then
    select coalesce(sum(amount), 0) into used from public.pp_events
     where user_id = p_user and week = v_week and amount > 0 and kind in ('participation', 'performance', 'winner');
    amt := least(amt, greatest((cfg ->> 'weekly_cap')::integer - used, 0));
  elsif amt < 0 then
    amt := -least(-amt, st.balance);
  end if;
  v_new := st.balance + amt;
  lv := public.cl_level_for(v_new);
  insert into public.pp_events (user_id, week, kind, reason, ref, game_id, requested, amount, balance, note, created_at)
  values (p_user, v_week, p_kind, p_reason, p_ref, p_game, p_amount, amt, v_new,
          coalesce(p_note, case when amt <> p_amount then case when p_amount > 0 then 'Weekly limit reached' else 'PP cannot go below zero' end end), p_at);
  update public.pp_state set balance = v_new, level = lv, highest_level = greatest(highest_level, lv), updated_at = now() where user_id = p_user;
  if p_notify then
    if lv > st.level then
      perform public.cl_pp_note(p_user, 'pp_level', 'up:' || lv);
    elsif lv < st.level then
      perform public.cl_pp_note(p_user, 'pp_level', 'down:' || lv);
    elsif amt < 0 and lv > 1 and v_new - public.cl_level_floor(lv) <= (cfg -> 'notify' ->> 'demotion_margin')::integer then
      perform public.cl_pp_note(p_user, 'pp_warn', lv::text);
    end if;
    if p_kind = 'loyalty' and amt > 0 then perform public.cl_pp_note(p_user, 'pp_bonus', p_ref || ':' || amt, 3650); end if;
  end if;
  return amt;
end $$;

-- ---------- The 6° Handicap ----------
-- Eligible rounds: verified, timed, competitive multi-hole course rounds (9 or 18 holes), only the
-- first eligible result per course version and length (memorised replays never count). Scores
-- include penalty strokes for unfinished holes; 9-hole rounds count double (18-hole equivalent).
create or replace function public.cl_hcp_rounds(p_user uuid, p_until timestamptz default now())
returns table (game_id uuid, at timestamptz, diff numeric) language sql stable security definer set search_path = '' as $$
  select f.id, f.finished_at, (f.strokes - f.par) * 18.0 / f.hole_count from (
    select distinct on (coalesce(g.course_version, g.course_code)) g.id, g.finished_at, g.strokes, g.par, g.hole_count
    from public.games g
    where g.user_id = p_user and g.verification = 'server' and g.mode = 'course' and g.competitive and g.timer_seconds > 0
      and g.hole_count in (9, 18) and g.course_code is not null and g.finished_at <= p_until
    order by coalesce(g.course_version, g.course_code), g.finished_at, g.id) f
  order by f.finished_at desc
  limit (select (settings -> 'handicap' ->> 'window')::integer from public.progression_config)
$$;

/** Best 8 of the latest 20 (provisional from 5 rounds: the best 40%), one decimal; null before 5 rounds. */
create or replace function public.cl_hcp_calc(p_user uuid, p_until timestamptz default now(), out value numeric, out rounds integer, out provisional boolean)
language plpgsql stable security definer set search_path = '' as $$
declare h jsonb := public.cl_pp_cfg() -> 'handicap'; k integer;
begin
  select count(*) into rounds from public.cl_hcp_rounds(p_user, p_until);
  if rounds < (h ->> 'provisional_min')::integer then value := null; provisional := true; return; end if;
  provisional := rounds < (h ->> 'window')::integer;
  k := case when provisional then greatest(1, round(rounds * (h ->> 'provisional_share')::numeric)::integer) else (h ->> 'best')::integer end;
  select round(avg(x.diff), 1) into value from (select r.diff from public.cl_hcp_rounds(p_user, p_until) r order by r.diff limit k) x;
end $$;

/** After an eligible round: record the new handicap and tell the player about a career best or a big improvement. */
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
  insert into public.handicap_history (user_id, game_id, value, rounds, provisional, at)
  values (p_user, p_game, c.value, c.rounds, c.provisional, v_at) on conflict (user_id, game_id) do nothing;
  if not found or not p_notify then return; end if;
  if best is not null and c.value < best then
    perform public.cl_pp_note(p_user, 'hcp_best', c.value::text, 1);
  elsif prev is not null and prev - c.value >= (h ->> 'improvement')::numeric then
    perform public.cl_pp_note(p_user, 'hcp_drop', prev::text || ':' || c.value::text, 1);
  end if;
end $$;

/** A player's latest handicap for cards and boards (null until established). */
create or replace function public.cl_hcp_latest(p_user uuid) returns numeric language sql stable security definer set search_path = '' as $$
  select value from public.handicap_history where user_id = p_user order by at desc, id desc limit 1
$$;
create or replace function public.cl_level_of(p_user uuid) returns integer language sql stable security definer set search_path = '' as $$
  select coalesce((select level from public.pp_state where user_id = p_user), 1)
$$;

/** Handicap summary: value, provisional, rounds, inactive, last round, career best, trend and history. */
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
    'value', c.value, 'provisional', c.provisional, 'rounds', c.rounds, 'needed', (h ->> 'provisional_min')::integer,
    'inactive', last_at is null or last_at < now() - make_interval(days => (h ->> 'inactive_days')::integer), 'last_round', last_at,
    'best', (select min(x.value) from public.handicap_history x where x.user_id = p_user),
    'trend', case when c.value is not null and old is not null then round(c.value - old, 1) end,
    'history', case when p_history then coalesce((select jsonb_agg(jsonb_build_object('at', y.at, 'value', y.value, 'provisional', y.provisional) order by y.at)
      from (select * from public.handicap_history x where x.user_id = p_user order by x.at desc, x.id desc limit 30) y), '[]'::jsonb) end);
end $$;

-- ---------- Awards for a verified game ----------
create or replace function public.cl_pp_game(p_game uuid, p_notify boolean default true) returns void
language plpgsql security definer set search_path = '' as $$
declare
  g public.games;
  cfg jsonb := public.cl_pp_cfg();
  P jsonb := cfg -> 'participation';
  X jsonb := cfg -> 'performance';
  F jsonb := cfg -> 'poor_form';
  t public.tour_events;
  why text; v_ref text; pts integer;
  poor boolean;
  d integer; aces integer; prior integer; streak integer; m text;
begin
  select * into g from public.games where id = p_game;
  if g.id is null or g.verification <> 'server' then return; end if;
  perform public.cl_pp_ensure(g.user_id);

  -- Participation: at most one, for the round's competition (first eligible round only).
  if g.mode = 'daily' and g.daily_number is not null and g.competitive then
    why := 'daily'; v_ref := 'daily:' || g.daily_number;
  elsif g.mode = 'course' and g.competitive and g.course_code is not null then
    select * into t from public.tour_events where code = upper(g.course_code);
    if t.code is not null then
      why := case when t.major is not null then 'major' else 'event' end; v_ref := 'tour:' || t.code;
    elsif upper(g.course_code) like 'WEEK%' then
      why := 'weekly'; v_ref := 'weekly:' || upper(g.course_code);
    elsif g.official and g.timer_seconds > 0 then
      -- Official competitive rounds: once per course version and length.
      why := case when g.hole_count = 18 then 'official18' else 'official9' end; v_ref := 'course:' || coalesce(g.course_version, g.course_code);
    end if;
  end if;
  if why is null and (
       exists (select 1 from public.challenges c where c.to_game = g.id and c.from_user <> g.user_id)
    or exists (select 1 from public.group_challenge_entries e join public.group_challenges c on c.id = e.challenge_id where e.game_id = g.id and c.from_user <> g.user_id)
    or exists (select 1 from public.share_entries s where s.game_id = g.id and s.sender <> g.user_id)) then
    why := 'friend'; v_ref := 'friend:' || g.id; -- a challenge from someone else (never self-created)
  end if;
  if why is not null and exists (select 1 from public.pp_events where user_id = g.user_id and reason = why and ref = v_ref) then why := null; end if;

  if why is not null then
    -- Sustained poor form: after three verified multi-hole competitive rounds at least a stroke a hole over par,
    -- another such round costs PP instead of earning participation, until a better round.
    if g.hole_count > 1 and g.strokes - g.par >= g.hole_count * (F ->> 'per_hole')::integer then
      select count(*) = (F ->> 'rounds')::integer and bool_and(x.strokes - x.par >= x.hole_count * (F ->> 'per_hole')::integer) into poor
      from (select strokes, par, hole_count from public.games
            where user_id = g.user_id and id <> g.id and verification = 'server' and competitive and mode = 'course' and hole_count > 1
              and timer_seconds > 0 and finished_at <= g.finished_at
            order by finished_at desc limit (F ->> 'rounds')::integer) x;
      if poor then
        perform public.cl_pp_add(g.user_id, 'deduction', 'poor_form', 'poor:' || g.id, (F ->> 'pp')::integer, g.id, g.finished_at, p_notify,
          'Your recent rounds averaged a stroke a hole over par: a better round brings participation points back');
        return;
      end if;
    end if;
    pts := (P ->> why)::integer;
    perform public.cl_pp_add(g.user_id, 'participation', why, v_ref, pts, g.id, g.finished_at, p_notify);
    -- Performance: only the best par bonus applies (the stroke-a-hole tier needs more than one hole).
    d := g.strokes - g.par;
    if g.completed then
      if g.hole_count > 1 and d <= -g.hole_count then
        perform public.cl_pp_add(g.user_id, 'performance', 'under_per_hole', 'par:' || g.id, (X ->> 'under_per_hole')::integer, g.id, g.finished_at, p_notify);
      elsif d < 0 then
        perform public.cl_pp_add(g.user_id, 'performance', 'under_par', 'par:' || g.id, (X ->> 'under_par')::integer, g.id, g.finished_at, p_notify);
      elsif d = 0 then
        perform public.cl_pp_add(g.user_id, 'performance', 'at_par', 'par:' || g.id, (X ->> 'at_par')::integer, g.id, g.finished_at, p_notify);
      end if;
    end if;
    select count(*) into aces from public.game_holes where game_id = g.id and strokes = 1 and status = 'completed';
    if aces > 0 then
      perform public.cl_pp_add(g.user_id, 'performance', 'ace', 'ace:' || g.id, aces * (X ->> 'ace')::integer, g.id, g.finished_at, p_notify);
    end if;
    -- Daily streak milestones: once per milestone per player, ever.
    if why = 'daily' then
      with r as (select daily_number, daily_number - row_number() over (order by daily_number) as grp
                 from public.daily_results where user_id = g.user_id and daily_number <= g.daily_number)
      select count(*) into streak from r where grp = (select grp from r where daily_number = g.daily_number);
      for m in select k from jsonb_object_keys(cfg -> 'loyalty' -> 'streaks') k order by k::integer loop
        if streak >= m::integer then
          perform public.cl_pp_add(g.user_id, 'loyalty', 'streak', 'streak:' || m, (cfg -> 'loyalty' -> 'streaks' ->> m)::integer, g.id, g.finished_at, p_notify);
        end if;
      end loop;
    end if;
  end if;

  -- A genuine personal best on an official, Weekly or Tour course (timed), beating every earlier round there.
  if g.mode = 'course' and g.completed and g.hole_count > 1 and g.timer_seconds > 0 and g.official then
    select min(strokes) into prior from public.games
     where user_id = g.user_id and id <> g.id and verification = 'server' and course_code = g.course_code and completed and finished_at <= g.finished_at;
    if prior is not null and g.strokes < prior then
      perform public.cl_pp_add(g.user_id, 'performance', 'personal_best', 'pb:' || upper(g.course_code) || ':' || g.strokes, (X ->> 'personal_best')::integer,
        g.id, g.finished_at, p_notify);
    end if;
  end if;
end $$;

-- Runs when the game's transaction commits, so its holes and challenge links are already saved.
create or replace function public.cl_on_game_progress() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform public.cl_pp_game(new.id, true);
    perform public.cl_hcp_update(new.user_id, new.id, true);
  exception when others then
    -- Never lose a game result over progression: the backfill loop can award it later.
    raise warning 'progression for game % failed: %', new.id, sqlerrm;
  end;
  return null;
end $$;
drop trigger if exists cl_games_progress on public.games;
create constraint trigger cl_games_progress after insert on public.games deferrable initially deferred
  for each row execute function public.cl_on_game_progress();

-- ---------- Tour: winners (once results are final) and all four Majors in a season ----------
create or replace function public.cl_pp_tour_result(p_user uuid, p_code text, p_position integer, p_notify boolean default true) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.tour_events; cfg jsonb := public.cl_pp_cfg(); n integer;
begin
  select * into e from public.tour_events where code = p_code;
  if e.code is null then return; end if;
  if p_position = 1 then -- a Major win replaces the ordinary winner bonus
    perform public.cl_pp_add(p_user, 'winner', case when e.major is not null then 'major_win' else 'tour_win' end, 'tourwin:' || e.code,
      (cfg -> 'performance' ->> case when e.major is not null then 'major_win' else 'tour_win' end)::integer, null, now(), p_notify);
  end if;
  if e.major is not null then
    select count(distinct t.major) into n from public.tour_results x join public.tour_events t on t.code = x.code
     where x.user_id = p_user and t.year = e.year and t.major is not null;
    if n >= 4 then
      perform public.cl_pp_add(p_user, 'loyalty', 'all_majors', 'majors:' || e.year, (cfg -> 'loyalty' ->> 'all_majors')::integer, null, now(), p_notify);
    end if;
  end if;
end $$;
create or replace function public.cl_on_tour_result() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  begin
    perform public.cl_pp_tour_result(new.user_id, new.code, new.position, true);
  exception when others then
    raise warning 'progression for % / % failed: %', new.code, new.user_id, sqlerrm; -- never block settlement
  end;
  return null;
end $$;
drop trigger if exists cl_tour_results_progress on public.tour_results;
create trigger cl_tour_results_progress after insert on public.tour_results for each row execute function public.cl_on_tour_result();

-- ---------- Weekly deductions (completed weeks only, Monday to Monday UTC) ----------
create or replace function public.cl_pp_settle(p_user uuid default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  D jsonb := public.cl_pp_cfg() -> 'deductions';
  first_week integer := (D ->> 'start_week')::integer;
  cur integer := public.cl_week();
  r record; w integer; n integer; dailies integer; dn integer; changes integer := 0;
  played boolean;
begin
  for r in select s.user_id, s.settled_week, p.created_at from public.pp_state s join public.profiles p on p.id = s.user_id
           where s.settled_week < cur - 1 and (p_user is null or s.user_id = p_user) loop
    perform 1 from public.pp_state where user_id = r.user_id for update;
    for w in (r.settled_week + 1) .. (cur - 1) loop
      -- New players' first seven days are free of deductions.
      continue when w < first_week or public.cl_week_start(w) < r.created_at + make_interval(days => (D ->> 'grace_days')::integer);
      played := exists (select 1 from public.games where user_id = r.user_id and verification = 'server'
                        and finished_at >= public.cl_week_start(w) and finished_at < public.cl_week_start(w + 1));
      if not played then
        -- Inactivity replaces the missed-challenge deductions and grows with consecutive empty weeks.
        n := 1;
        while n < jsonb_array_length(D -> 'inactive') and w - n >= first_week and not exists (
          select 1 from public.games where user_id = r.user_id and verification = 'server'
            and finished_at >= public.cl_week_start(w - n) and finished_at < public.cl_week_start(w - n + 1)) loop
          n := n + 1;
        end loop;
        perform public.cl_pp_add(r.user_id, 'deduction', 'inactive', 'inactive:' || w, (D -> 'inactive' ->> (n - 1))::integer, null,
          public.cl_week_start(w + 1) - interval '1 second', true, case when n > 1 then n || ' weeks without a round' end);
      else
        dn := (public.cl_week_start(w) at time zone 'UTC')::date - (D ->> 'daily_epoch')::date + 1;
        select count(*) into dailies from public.daily_results where user_id = r.user_id and daily_number between dn and dn + 6;
        if dailies < (D ->> 'daily_mid')::integer then
          perform public.cl_pp_add(r.user_id, 'deduction', 'daily_low', 'dailies:' || w, (D ->> 'daily_low_pp')::integer, null,
            public.cl_week_start(w + 1) - interval '1 second', true, dailies || ' of 7 Daily Challenges');
        elsif dailies < (D ->> 'daily_full')::integer then
          perform public.cl_pp_add(r.user_id, 'deduction', 'daily_mid', 'dailies:' || w, (D ->> 'daily_mid_pp')::integer, null,
            public.cl_week_start(w + 1) - interval '1 second', true, dailies || ' of 7 Daily Challenges');
        end if;
        if not exists (select 1 from public.games where user_id = r.user_id and verification = 'server' and upper(course_code) = public.cl_week_code(w)) then
          perform public.cl_pp_add(r.user_id, 'deduction', 'missed_weekly', 'weekly:' || w, (D ->> 'missed_weekly')::integer, null,
            public.cl_week_start(w + 1) - interval '1 second', true);
        end if;
      end if;
      changes := changes + 1;
    end loop;
    update public.pp_state set settled_week = cur - 1 where user_id = r.user_id;
  end loop;
  return changes;
end $$;

/** Hourly (the Worker's scheduled job): apply last week's deductions for everyone. */
create or replace function public.pp_tick() returns integer language sql security definer set search_path = '' as $$
  select public.cl_pp_settle(null)
$$;

-- ---------- What players read ----------
create or replace function public.progression_rules() returns jsonb language sql stable security definer set search_path = '' as $$
  select (settings - 'deductions') || jsonb_build_object('deductions', (settings -> 'deductions') - 'start_week' - 'daily_epoch') from public.progression_config
$$;

create or replace function public.cl_pp_json(p_user uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('pp', coalesce(s.balance, 0), 'level', lv, 'name', public.cl_level_name(lv), 'floor', public.cl_level_floor(lv),
    'next', case when public.cl_level_floor(lv + 1) is not null then jsonb_build_object('level', lv + 1, 'name', public.cl_level_name(lv + 1), 'pp', public.cl_level_floor(lv + 1)) end,
    'highest', coalesce(s.highest_level, 1), 'highest_name', public.cl_level_name(coalesce(s.highest_level, 1)))
  from (select public.cl_level_of(p_user) as lv) l left join public.pp_state s on s.user_id = p_user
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
      'seasons', (select count(*) from public.tour_season_winners w where w.user_id = u)),
    'form', (select count(*) = (F ->> 'rounds')::integer and bool_and(x.strokes - x.par >= x.hole_count * (F ->> 'per_hole')::integer)
             from (select strokes, par, hole_count from public.games where user_id = u and verification = 'server' and competitive and mode = 'course'
                   and hole_count > 1 and timer_seconds > 0 order by finished_at desc limit (F ->> 'rounds')::integer) x));
end $$;

create or replace function public.my_points_history(p_limit integer default 50, p_before bigint default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'at', e.created_at, 'kind', e.kind, 'reason', e.reason, 'ref', e.ref,
    'requested', e.requested, 'amount', e.amount, 'balance', e.balance, 'note', e.note,
    'game', case when g.id is not null then jsonb_build_object('mode', g.mode, 'daily', g.daily_number, 'course', g.course_code, 'holes', g.hole_count) end)
    order by e.created_at desc, e.id desc), '[]'::jsonb)
  from (select * from public.pp_events where user_id = public.cl_me() and (p_before is null or id < p_before)
        order by created_at desc, id desc limit least(greatest(p_limit, 1), 100)) e
  left join public.games g on g.id = e.game_id
$$;

/** The PP a just-finished round earned (the player's latest game in that room), with the level progress. */
create or replace function public.my_round_points(p_room text) returns jsonb language sql stable security definer set search_path = '' as $$
  with g as (select id from public.games where user_id = public.cl_me() and room_code = upper(p_room) and verification = 'server'
             order by finished_at desc limit 1)
  select public.cl_pp_json(public.cl_me()) || jsonb_build_object(
    'found', exists (select 1 from g),
    'items', coalesce((select jsonb_agg(jsonb_build_object('kind', e.kind, 'reason', e.reason, 'ref', e.ref, 'requested', e.requested, 'amount', e.amount, 'note', e.note) order by e.id)
                       from public.pp_events e where e.game_id = (select id from g)), '[]'::jsonb),
    'net', (select coalesce(sum(e.amount), 0) from public.pp_events e where e.game_id = (select id from g)))
$$;

/** Level and (if their stats are visible to the viewer) handicap, for public profiles. */
create or replace function public.cl_public_progress(p_user uuid, p_stats boolean) returns jsonb language sql stable security definer set search_path = '' as $$
  select public.cl_pp_json(p_user) - 'pp' - 'floor' - 'next'
         || case when p_stats then jsonb_build_object('handicap', public.cl_hcp_json(p_user, false) - 'history' - 'needed') else '{}'::jsonb end
$$;

revoke all on function public.cl_pp_cfg(), public.cl_level_for(integer), public.cl_level_name(integer), public.cl_level_floor(integer),
  public.cl_pp_note(uuid, text, text, integer), public.cl_pp_ensure(uuid),
  public.cl_pp_add(uuid, text, text, text, integer, uuid, timestamptz, boolean, text), public.cl_hcp_rounds(uuid, timestamptz),
  public.cl_hcp_calc(uuid, timestamptz), public.cl_hcp_update(uuid, uuid, boolean), public.cl_hcp_latest(uuid), public.cl_level_of(uuid),
  public.cl_hcp_json(uuid, boolean), public.cl_pp_game(uuid, boolean), public.cl_on_game_progress(), public.cl_pp_tour_result(uuid, text, integer, boolean),
  public.cl_on_tour_result(), public.cl_pp_settle(uuid), public.pp_tick(), public.cl_pp_json(uuid), public.cl_public_progress(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.pp_tick() to service_role;
revoke all on function public.my_progress(), public.my_points_history(integer, bigint), public.my_round_points(text) from public, anon;
grant execute on function public.my_progress(), public.my_points_history(integer, bigint), public.my_round_points(text) to authenticated;
grant execute on function public.progression_rules() to anon, authenticated;

-- ---------- Level and handicap on player cards, public profiles and leaderboards ----------
create or replace function public.cl_card(p uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', pr.id, 'username', pr.username, 'display_name', pr.display_name, 'avatar', pr.avatar,
    'xp', coalesce(pp.xp, 0), 'level', public.cl_level_of(pr.id),
    'hcp', case when public.cl_results_visible(auth.uid(), pr.id) then public.cl_hcp_latest(pr.id) end, 'finished', coalesce(pp.holes_completed, 0), 'rounds', coalesce(pp.rounds, 0))
  from public.profiles pr left join public.player_progress pp on pp.user_id = pr.id where pr.id = p
$$;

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
    'xp', coalesce(pp.xp, 0), 'progress', public.cl_public_progress(p.id, v_stats), 'relation', v_rel, 'stats_visible', v_stats,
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
  select coalesce(jsonb_agg(jsonb_build_object('rank', rk, 'username', username, 'display_name', display_name, 'avatar', avatar, 'level', public.cl_level_of(user_id),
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

-- The player's data export includes their points and handicap history.
create or replace function public.export_my_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare u uuid := public.cl_me();
begin
  return public.cl_export_core() || jsonb_build_object(
    'tour_entries', coalesce((select jsonb_agg(to_jsonb(e) - 'user_id') from public.tour_entries e where e.user_id = u), '[]'::jsonb),
    'tour_results', coalesce((select jsonb_agg(to_jsonb(x) - 'user_id') from public.tour_results x where x.user_id = u), '[]'::jsonb),
    'tour_season_titles', coalesce((select jsonb_agg(to_jsonb(w) - 'user_id') from public.tour_season_winners w where w.user_id = u), '[]'::jsonb),
    'player_points', (select to_jsonb(s) - 'user_id' from public.pp_state s where s.user_id = u),
    'player_points_history', coalesce((select jsonb_agg(to_jsonb(e) - 'user_id' order by e.id) from public.pp_events e where e.user_id = u), '[]'::jsonb),
    'handicap_history', coalesce((select jsonb_agg(to_jsonb(h) - 'user_id' order by h.at) from public.handicap_history h where h.user_id = u), '[]'::jsonb));
end $$;

-- ---------- Backfill from reliable records only ----------
-- Every verified game, oldest first, earns what it would have earned (weekly caps by its own week);
-- settled Tour results give their winner and Majors bonuses; handicap history is rebuilt round by
-- round. No notifications, and no deductions for any week before this migration.
do $$
declare g record;
begin
  for g in select id, user_id from public.games where verification = 'server' order by finished_at, created_at, id loop
    perform public.cl_pp_game(g.id, false);
    perform public.cl_hcp_update(g.user_id, g.id, false);
  end loop;
  for g in select x.user_id, x.code, x.position from public.tour_results x join public.tour_events e on e.code = x.code order by e.ends_at, x.position loop
    perform public.cl_pp_tour_result(g.user_id, g.code, g.position, false);
  end loop;
end $$;

notify pgrst, 'reload schema';
