-- Weekly shortest-route reveals and Perfect Connections.
--
-- Reveals
--   * Each reveal of a hole's shortest verified route is recorded once per pairing (A→B and B→A
--     are the same pairing): revisiting a revealed route is free, in any game, on any device.
--   * The allowance is set by the Worker (src/engine/config.ts: 1 a week for guests, 5 for
--     registered players) and counted per week (cl_week: Monday 00:00 UTC, the Weekly
--     Challenge boundary). Unused reveals don't carry forward. Nothing before this migration
--     is counted: everyone starts the system with a full allowance.
--   * Registered players: counted against the account, across devices. Reveals made as a guest
--     on a device later linked to the account count too, so switching from guest to account
--     doesn't add reveals. Guests: counted against the device.
--   * cl_reveal takes a per-player lock, so repeated or simultaneous requests can never use more
--     than one reveal for the same pairing, or go past the allowance.
--   * Competitive protection (Daily, Weekly, Tour, official editions, courses) is checked by the
--     Worker before this is ever called: no allowance unlocks a protected route.
--
-- Perfect Connections
--   * A completed, fully verified route as short as the shortest verified route. Recorded by the
--     Worker from the game room itself (never from the device), once per pairing: only a
--     pairing's first eligible result counts, so replaying a hole (or one whose route was
--     revealed) can't farm them. Unverifiable results are never sent.
--   * Milestone achievements at 10, 50, 100, 500 and 1,000. Separate from golf scoring:
--     nothing here changes points, levels, handicaps or leaderboards.
--
-- Only the Worker (service role) writes; players read their own figures through functions.

create table if not exists public.solution_reveals (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles (id) on delete cascade,
  device_hash text check (device_hash ~ '^[0-9a-f]{64}$'),
  pair text not null check (length(pair) between 3 and 200),
  week integer not null,
  revealed_at timestamptz not null default now(),
  check (user_id is not null or device_hash is not null)
);
create unique index if not exists solution_reveals_user_pair on public.solution_reveals (user_id, pair) where user_id is not null;
create unique index if not exists solution_reveals_device_pair on public.solution_reveals (device_hash, pair) where user_id is null;
create index if not exists solution_reveals_user_week on public.solution_reveals (user_id, week);
create index if not exists solution_reveals_device_week on public.solution_reveals (device_hash, week);

create table if not exists public.perfect_holes (
  user_id uuid not null references public.profiles (id) on delete cascade,
  pair text not null check (length(pair) between 3 and 200),
  perfect boolean not null,
  seq bigint generated always as identity,
  recorded_at timestamptz not null default now(),
  primary key (user_id, pair)
);

alter table public.solution_reveals enable row level security;
alter table public.perfect_holes enable row level security;
revoke all on public.solution_reveals, public.perfect_holes from anon, authenticated;

-- The devices whose guest reveals count for a player (the account's linked devices, and this one).
create or replace function public.cl_reveal_devices(p_user uuid, p_device text) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct d), '{}') from (
    select device_hash as d from public.player_devices where p_user is not null and user_id = p_user
    union all select p_device where p_device is not null) x;
$$;

-- Rows that belong to a player: the account's own, plus guest reveals on its devices;
-- for a guest, everything revealed on the device.
create or replace function public.cl_reveal_rows(p_user uuid, p_device text)
returns setof public.solution_reveals
language sql stable security definer set search_path = '' as $$
  select r.* from public.solution_reveals r
  where (p_user is not null and (r.user_id = p_user or (r.user_id is null and r.device_hash = any (public.cl_reveal_devices(p_user, p_device)))))
     or (p_user is null and r.device_hash = p_device);
$$;

create or replace function public.cl_reveal_status(p_user uuid, p_device text, p_week integer) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'used', (select count(distinct pair) from public.cl_reveal_rows(p_user, p_device) where week = p_week),
    'pairs', coalesce((select jsonb_agg(pair) from (select distinct pair from public.cl_reveal_rows(p_user, p_device) limit 500) x), '[]'::jsonb));
$$;

create or replace function public.cl_reveal(p_user uuid, p_device text, p_pair text, p_limit integer, p_week integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare used integer;
begin
  if p_user is null and p_device is null then raise exception 'No player' using errcode = '22023'; end if;
  if p_limit < 0 or p_limit > 1000 then raise exception 'Bad allowance' using errcode = '22023'; end if;
  -- One reveal at a time per player: simultaneous requests wait here, then see each other's.
  perform pg_advisory_xact_lock(hashtextextended('cl_reveal:' || coalesce(p_user::text, p_device), 0));
  select count(distinct pair) into used from public.cl_reveal_rows(p_user, p_device) where week = p_week;
  if exists (select 1 from public.cl_reveal_rows(p_user, p_device) where pair = p_pair) then
    return jsonb_build_object('ok', true, 'free', true, 'used', used);
  end if;
  if used >= p_limit then return jsonb_build_object('ok', false, 'free', false, 'used', used); end if;
  insert into public.solution_reveals (user_id, device_hash, pair, week) values (p_user, p_device, p_pair, p_week) on conflict do nothing;
  return jsonb_build_object('ok', true, 'free', false, 'used', used + 1);
end $$;

-- Perfect Connections from one recorded game (holes in play order; first result per pairing counts).
create or replace function public.cl_record_perfect(p_user uuid, p_holes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare h jsonb; total integer; m integer; earned text[] := '{}';
begin
  if jsonb_typeof(p_holes) <> 'array' or jsonb_array_length(p_holes) > 18 then raise exception 'Bad holes' using errcode = '22023'; end if;
  for h in select value from jsonb_array_elements(p_holes) order by (value ->> 'n')::integer loop
    if (h ->> 'pair') is not null and length(h ->> 'pair') between 3 and 200 and jsonb_typeof(h -> 'perfect') = 'boolean' then
      insert into public.perfect_holes (user_id, pair, perfect) values (p_user, h ->> 'pair', (h ->> 'perfect')::boolean) on conflict do nothing;
    end if;
  end loop;
  select count(*) into total from public.perfect_holes where user_id = p_user and perfect;
  foreach m in array array[10, 50, 100, 500, 1000] loop
    if total >= m then
      insert into public.player_achievements (user_id, achievement, source) values (p_user, 'perfect_' || m, 'server') on conflict do nothing;
      if found then earned := earned || ('perfect_' || m); end if;
    end if;
  end loop;
  return jsonb_build_object('total', total, 'achievements', to_jsonb(earned));
end $$;

-- The signed-in player's Perfect Connection figures.
create or replace function public.my_perfect_stats() returns jsonb
language sql stable security definer set search_path = '' as $$
  with h as (select perfect, seq from public.perfect_holes where user_id = auth.uid()),
  runs as (
    select perfect, count(*) as n from (
      select perfect, row_number() over (order by seq) - row_number() over (partition by perfect order by seq) as grp from h) x
    group by perfect, grp)
  select jsonb_build_object(
    'total', (select count(*) from h where perfect),
    'eligible', (select count(*) from h),
    'best_streak', coalesce((select max(n) from runs where perfect), 0),
    'streak', (select count(*) from h where perfect and seq > coalesce((select max(seq) from h where not perfect), 0)));
$$;

revoke all on function public.cl_reveal_devices(uuid, text), public.cl_reveal_rows(uuid, text), public.cl_reveal_status(uuid, text, integer),
  public.cl_reveal(uuid, text, text, integer, integer), public.cl_record_perfect(uuid, jsonb), public.my_perfect_stats() from public, anon, authenticated;
grant execute on function public.my_perfect_stats() to authenticated;
grant execute on function public.cl_reveal_devices(uuid, text), public.cl_reveal_rows(uuid, text), public.cl_reveal_status(uuid, text, integer),
  public.cl_reveal(uuid, text, text, integer, integer), public.cl_record_perfect(uuid, jsonb) to service_role;
