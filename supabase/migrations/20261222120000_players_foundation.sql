-- 6° to the pin: permanent players (Phase 2A).
-- Run once in Supabase: Dashboard > SQL Editor > New query > paste > Run.
-- Safe to re-run: every object is created only if missing or replaced.
--
-- Sources of truth:
--   Cloudflare (unchanged): live games, courses, leaderboards per course,
--     connection database, actor data, photos. Game results are decided there.
--   Supabase (this file): who a player is, and their permanent record. Results
--     arrive only from the Cloudflare Worker (service role), read from the
--     game room itself, so players can't write scores, XP or achievements.
--   Device (localStorage): guest play; imported once into an account.
--
-- Security model:
--   * RLS on every table. Players read their own rows; the only rows they may
--     write are their profile (chosen columns) and saved courses.
--   * Results, XP, streaks and achievements are written only by the
--     security-definer functions below, executable by service_role only.
--   * Public data goes out only through public_profiles and the leaderboard
--     functions, which never include e-mail addresses or routes.

-- ---------- Profiles ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text unique check (username ~ '^[a-z0-9_]{3,20}$'),
  display_name text check (char_length(display_name) between 1 and 30),
  avatar text not null default 'clapperboard' check (avatar ~ '^[a-z0-9-]{1,24}$'),
  country text check (country ~ '^[A-Z]{2}$'),
  is_public boolean not null default true,
  show_country boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Progress and counters: written only by the functions below.
create table if not exists public.player_progress (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  xp integer not null default 0 check (xp >= 0),
  imported_xp integer not null default 0 check (imported_xp >= 0),
  daily_streak integer not null default 0,
  best_streak integer not null default 0,
  last_daily integer,
  holes integer not null default 0,
  holes_completed integer not null default 0,
  strokes_completed integer not null default 0,
  aces integer not null default 0,
  eagles integer not null default 0, -- eagle or better (not aces)
  albatrosses integer not null default 0, -- three or more under (not aces)
  birdies integer not null default 0,
  pars integer not null default 0,
  bogeys integer not null default 0,
  worse integer not null default 0,
  rounds integer not null default 0,
  under_par_rounds integer not null default 0,
  bogey_free_rounds integer not null default 0,
  connections integer not null default 0,
  multiplayer_games integer not null default 0,
  multiplayer_wins integer not null default 0,
  official_courses text[] not null default '{}',
  updated_at timestamptz not null default now()
);

-- ---------- Results ----------
-- One row per finished game for one player. attempt_key makes recording idempotent.
create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  attempt_key text not null unique check (char_length(attempt_key) <= 160),
  mode text not null check (mode in ('quick', 'daily', 'golf', 'duel', 'live_golf', 'match', 'course')),
  room_code text,
  round integer,
  course_code text,
  course_version text, -- published courses never change; the version pins the exact holes
  official boolean not null default false,
  daily_number integer,
  challenge_key text, -- "start|target|par" for one-challenge games: equal keys are comparable
  difficulty text,
  category text,
  timer_seconds integer not null default 0,
  hole_count integer not null check (hole_count between 1 and 18),
  strokes integer not null,
  par integer not null,
  completed boolean not null,
  players integer not null default 1,
  rank integer,
  outcome text check (outcome in ('win', 'loss', 'halved', 'tie')),
  competitive boolean not null default true, -- false: practice (e.g. a course played again)
  verification text not null check (verification in ('server', 'imported')),
  started_at timestamptz,
  finished_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists games_user_recent on public.games (user_id, finished_at desc);
create index if not exists games_daily on public.games (daily_number, strokes) where daily_number is not null;
create index if not exists games_course on public.games (course_code, strokes) where course_code is not null;
create index if not exists games_challenge on public.games (challenge_key) where challenge_key is not null;

-- Hole by hole. Routes are never stored here: no one's solution can leak.
create table if not exists public.game_holes (
  game_id uuid not null references public.games (id) on delete cascade,
  hole_number smallint not null check (hole_number between 1 and 18),
  start_actor text not null,
  target_actor text not null,
  par smallint not null,
  strokes smallint not null,
  status text not null check (status in ('completed', 'gave-up', 'incomplete', 'rejected')),
  duration_ms integer,
  primary key (game_id, hole_number)
);

-- The Daily: one counted result per player per day (the first).
create table if not exists public.daily_results (
  user_id uuid not null references public.profiles (id) on delete cascade,
  daily_number integer not null check (daily_number > 0),
  game_id uuid references public.games (id) on delete set null,
  strokes integer not null,
  par integer not null,
  completed boolean not null,
  verification text not null check (verification in ('server', 'imported')),
  created_at timestamptz not null default now(),
  primary key (user_id, daily_number)
);
create index if not exists daily_board on public.daily_results (daily_number, completed desc, strokes) where verification = 'server';

-- XP ledger: every award once (unique reason + ref), so retries never add XP twice.
create table if not exists public.xp_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  amount integer not null check (amount >= 0),
  reason text not null,
  ref text not null,
  game_id uuid references public.games (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, reason, ref)
);

create table if not exists public.player_achievements (
  user_id uuid not null references public.profiles (id) on delete cascade,
  achievement text not null check (achievement ~ '^[a-z0-9_]{2,40}$'),
  earned_at timestamptz not null default now(),
  source text not null check (source in ('server', 'imported')),
  provisional boolean not null default false, -- depends on connections not yet verified
  primary key (user_id, achievement)
);

-- My Courses, across devices. Personal and non-competitive: players manage it.
create table if not exists public.saved_courses (
  user_id uuid not null references public.profiles (id) on delete cascade,
  course_code text not null check (course_code ~ '^[A-HJ-NP-Z2-9]{6}$'),
  name text not null check (char_length(name) between 1 and 60),
  role text not null default 'invited' check (role in ('created', 'invited')),
  saved_at timestamptz not null default now(),
  primary key (user_id, course_code)
);

-- Devices linked to an account: the hash of each device's player key, as the
-- Worker computes it. Joins community contributions (by device) to the player.
create table if not exists public.player_devices (
  user_id uuid not null references public.profiles (id) on delete cascade,
  device_hash text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  linked_at timestamptz not null default now(),
  primary key (user_id, device_hash)
);

-- One import of device-local progress per device per account.
create table if not exists public.local_imports (
  user_id uuid not null references public.profiles (id) on delete cascade,
  device_hash text not null check (device_hash ~ '^[0-9a-f]{64}$'),
  imported_at timestamptz not null default now(),
  xp_awarded integer not null,
  summary jsonb not null,
  primary key (user_id, device_hash)
);

-- ---------- Row Level Security ----------
alter table public.profiles enable row level security;
alter table public.player_progress enable row level security;
alter table public.games enable row level security;
alter table public.game_holes enable row level security;
alter table public.daily_results enable row level security;
alter table public.xp_events enable row level security;
alter table public.player_achievements enable row level security;
alter table public.saved_courses enable row level security;
alter table public.player_devices enable row level security;
alter table public.local_imports enable row level security;

-- Start from nothing, then grant exactly what each role needs.
revoke all on public.profiles, public.player_progress, public.games, public.game_holes, public.daily_results,
  public.xp_events, public.player_achievements, public.saved_courses, public.player_devices, public.local_imports
  from anon, authenticated;

grant select on public.profiles, public.player_progress, public.games, public.game_holes, public.daily_results,
  public.xp_events, public.player_achievements, public.saved_courses, public.player_devices, public.local_imports
  to authenticated;
-- A player edits only these profile fields (never id or created_at).
grant update (username, display_name, avatar, country, is_public, show_country) on public.profiles to authenticated;
grant insert, update, delete on public.saved_courses to authenticated;

drop policy if exists "own profile" on public.profiles;
create policy "own profile" on public.profiles for select to authenticated using (id = (select auth.uid()));
drop policy if exists "edit own profile" on public.profiles;
create policy "edit own profile" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

do $$
declare t text;
begin
  foreach t in array array['player_progress', 'games', 'daily_results', 'xp_events', 'player_achievements', 'player_devices', 'local_imports'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for select to authenticated using (user_id = (select auth.uid()))', t);
  end loop;
end $$;

drop policy if exists "own rows" on public.game_holes;
create policy "own rows" on public.game_holes for select to authenticated
  using (exists (select 1 from public.games g where g.id = game_id and g.user_id = (select auth.uid())));

drop policy if exists "own courses" on public.saved_courses;
create policy "own courses" on public.saved_courses for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------- Public profile (explicitly chosen fields only; never e-mail) ----------
create or replace view public.public_profiles with (security_invoker = false) as
  select p.id, p.username, p.display_name, p.avatar,
         case when p.show_country then p.country end as country,
         p.created_at as member_since,
         coalesce(pr.xp, 0) as xp
  from public.profiles p
  left join public.player_progress pr on pr.user_id = p.id
  where p.is_public and p.username is not null;
revoke all on public.public_profiles from anon, authenticated;
grant select on public.public_profiles to anon, authenticated;

-- ---------- New accounts ----------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, nullif(left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 30), ''))
  on conflict (id) do nothing;
  insert into public.player_progress (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

create or replace function public.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_updated_at();

-- ---------- XP and achievements (same rules as the app) ----------
create or replace function public.award_xp(p_user uuid, p_amount integer, p_reason text, p_ref text, p_game uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if p_amount <= 0 then return 0; end if;
  insert into public.xp_events (user_id, amount, reason, ref, game_id) values (p_user, p_amount, p_reason, p_ref, p_game)
  on conflict (user_id, reason, ref) do nothing;
  get diagnostics n = row_count;
  if n = 0 then return 0; end if;
  update public.player_progress set xp = xp + p_amount, updated_at = now() where user_id = p_user;
  return p_amount;
end $$;

-- Grants every achievement the player's counters now meet. Returns the new ones.
create or replace function public.check_achievements(p_user uuid, p_source text default 'server')
returns text[] language plpgsql security definer set search_path = '' as $$
declare pr public.player_progress; earned text[] := '{}'; k text;
  official_total constant integer := 8;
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
    case when cardinality(pr.official_courses) >= official_total then 'grand_tour' end
  ] loop
    if k is not null then
      insert into public.player_achievements (user_id, achievement, source) values (p_user, k, p_source) on conflict do nothing;
      if found then earned := earned || k; end if;
    end if;
  end loop;
  return earned;
end $$;

-- ---------- Recording a game (called by the Worker only) ----------
-- p_game: the fields of public.games (minus id/user_id/verification), plus
--   holes: [{hole_number, start_actor, target_actor, par, strokes, status, duration_ms, connections}]
--   record_set (bool), new_connections (int): from the connection database, provisional.
-- Idempotent on attempt_key: a repeat returns duplicate = true and changes nothing.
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
    competitive, verification, started_at, finished_at)
  values (p_user, p_game ->> 'attempt_key', v_mode, p_game ->> 'room_code', (p_game ->> 'round')::integer,
    p_game ->> 'course_code', p_game ->> 'course_version', coalesce((p_game ->> 'official')::boolean, false), v_daily,
    p_game ->> 'challenge_key', p_game ->> 'difficulty', p_game ->> 'category', coalesce((p_game ->> 'timer_seconds')::integer, 0),
    v_holes, (p_game ->> 'strokes')::integer, (p_game ->> 'par')::integer, v_completed,
    coalesce((p_game ->> 'players')::integer, 1), (p_game ->> 'rank')::integer, p_game ->> 'outcome',
    v_competitive, 'server', (p_game ->> 'started_at')::timestamptz, coalesce((p_game ->> 'finished_at')::timestamptz, now()))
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

-- ---------- Importing device-local progress (called by the Worker only) ----------
-- Once per device per account. Imported results are marked 'imported' and never
-- count on leaderboards. XP is recomputed here from bounded counters (not taken
-- from the device) and imports add at most 10,000 XP to an account in total.
create or replace function public.import_local(p_user uuid, p_device text, p_summary jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s jsonb := coalesce(p_summary -> 'stats', '{}'::jsonb);
  dly jsonb := coalesce(p_summary -> 'daily', '{}'::jsonb);
  c integer; v_xp integer; room integer; n integer; k text; d jsonb; dn integer; added integer := 0;
  cap constant integer := 10000;
  allowed constant text[] := array['first_links', 'birdie', 'eagle_eye', 'albatross', 'hole_in_one', 'full_round', 'champion',
    'on_a_roll', 'regular', 'fortnight', 'monthly_regular', 'centurion', 'hundred_links', 'serial_winner', 'under_par', 'bogey_free',
    'record_setter', 'trailblazer', 'grand_tour'];
begin
  if exists (select 1 from public.local_imports where user_id = p_user and device_hash = p_device) then
    return jsonb_build_object('duplicate', true);
  end if;
  -- Bounded counters: anything outside these limits is treated as 0.
  c := least(greatest(coalesce((s ->> 'completed')::integer, 0), 0), 20000);
  v_xp := c * 10
    + least(greatest(coalesce((s ->> 'birdies')::integer, 0), 0), c) * 10
    + least(greatest(coalesce((s ->> 'eagles')::integer, 0), 0), c) * 25
    + least(greatest(coalesce((s ->> 'aces')::integer, 0), 0), c) * 50
    + least(greatest(coalesce((s ->> 'rounds')::integer, 0), 0), c / 9 + 1) * 40
    + least(greatest(coalesce((s ->> 'wins')::integer, 0), 0), 5000) * 30
    + least(greatest(coalesce((s ->> 'dailies')::integer, 0), 0), 3650) * 15;
  select imported_xp into n from public.player_progress where user_id = p_user;
  room := greatest(cap - coalesce(n, 0), 0);
  v_xp := least(v_xp, room);

  insert into public.local_imports (user_id, device_hash, xp_awarded, summary) values (p_user, p_device, v_xp, p_summary);
  if v_xp > 0 then
    insert into public.xp_events (user_id, amount, reason, ref) values (p_user, v_xp, 'import', p_device);
    update public.player_progress set xp = player_progress.xp + v_xp, imported_xp = imported_xp + v_xp,
      best_streak = greatest(best_streak, least(greatest(coalesce((dly ->> 'maxStreak')::integer, 0), 0), 3650)),
      updated_at = now()
    where user_id = p_user;
  end if;

  -- Daily history: kept as imported results (a recorded server result for the same day wins).
  for k, d in select * from jsonb_each(coalesce(dly -> 'results', '{}'::jsonb)) loop
    exit when added >= 400;
    if k ~ '^[0-9]{1,5}$' and jsonb_typeof(d) = 'object' then
      dn := k::integer;
      insert into public.daily_results (user_id, daily_number, strokes, par, completed, verification)
      values (p_user, dn, least(greatest(coalesce((d ->> 'strokes')::integer, 11), 1), 11), least(greatest(coalesce((d ->> 'par')::integer, 5), 3), 8),
        coalesce((d ->> 'completed')::boolean, false), 'imported')
      on conflict (user_id, daily_number) do nothing;
      added := added + 1;
    end if;
  end loop;

  -- Achievements earned on the device: kept, marked imported.
  for k in select jsonb_array_elements_text(coalesce(p_summary -> 'achievements', '[]'::jsonb)) loop
    if k = any (allowed) then
      insert into public.player_achievements (user_id, achievement, source, provisional)
      values (p_user, k, 'imported', k in ('record_setter', 'trailblazer')) on conflict do nothing;
    end if;
  end loop;
  return jsonb_build_object('duplicate', false, 'xp', v_xp);
end $$;

-- Only the Worker (service role) may record results or import progress.
revoke all on function public.record_game(uuid, jsonb), public.import_local(uuid, text, jsonb), public.award_xp(uuid, integer, text, text, uuid),
  public.check_achievements(uuid, text), public.handle_new_user() from public, anon, authenticated;
grant execute on function public.record_game(uuid, jsonb), public.import_local(uuid, text, jsonb) to service_role;

-- ---------- Leaderboards (validated results only, public profiles only) ----------
-- Ties share a rank; within a tie, the earlier finisher is listed first.
create or replace function public.daily_leaderboard(p_daily integer, p_limit integer default 50, p_offset integer default 0)
returns table (rank bigint, username text, display_name text, avatar text, strokes integer, par integer, completed boolean)
language sql stable security definer set search_path = '' as $$
  select rank() over (order by d.completed desc, d.strokes), p.username, p.display_name, p.avatar, d.strokes, d.par, d.completed
  from public.daily_results d join public.profiles p on p.id = d.user_id
  where d.daily_number = p_daily and d.verification = 'server' and p.is_public and p.username is not null
  order by d.completed desc, d.strokes, d.created_at
  limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0);
$$;

-- A course's best competitive rounds (first attempt per player, same version).
create or replace function public.course_leaderboard(p_course text, p_limit integer default 50, p_offset integer default 0)
returns table (rank bigint, username text, display_name text, avatar text, strokes integer, par integer, finished_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select rank() over (order by g.strokes), p.username, p.display_name, p.avatar, g.strokes, g.par, g.finished_at
  from public.games g join public.profiles p on p.id = g.user_id
  where g.course_code = p_course and g.competitive and g.completed and g.verification = 'server'
    and p.is_public and p.username is not null
  order by g.strokes, g.finished_at
  limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0);
$$;
grant execute on function public.daily_leaderboard(integer, integer, integer), public.course_leaderboard(text, integer, integer) to anon, authenticated;
