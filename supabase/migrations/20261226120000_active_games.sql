-- Continue a game on any device: a registered player's unfinished games.
-- Each row holds the room code and the player's seat credentials for that room,
-- so another of the player's own devices can rejoin. Rows are private to their
-- owner (row-level security), removed when the game finishes or the player
-- abandons it, and never affect results: the game itself lives on the server.
create table if not exists public.active_games (
  user_id uuid not null references public.profiles (id) on delete cascade,
  room_code text not null check (room_code ~ '^[A-Z0-9]{5}$'),
  player_id text not null check (char_length(player_id) between 1 and 64),
  token text not null check (char_length(token) between 1 and 128),
  name text not null default '' check (char_length(name) <= 40),
  game jsonb not null default '{}'::jsonb check (pg_column_size(game) < 4096),
  updated_at timestamptz not null default now(),
  primary key (user_id, room_code)
);
alter table public.active_games enable row level security;
revoke all on public.active_games from public, anon, authenticated;
grant select, insert, update, delete on public.active_games to authenticated;
drop policy if exists "own active games" on public.active_games;
create policy "own active games" on public.active_games for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
-- A player keeps at most 30 games in progress; the oldest go first.
create or replace function public.cl_trim_active_games() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.active_games where user_id = new.user_id and room_code in (
    select room_code from public.active_games where user_id = new.user_id order by updated_at desc offset 30);
  return null;
end $$;
revoke all on function public.cl_trim_active_games() from public, anon, authenticated;
drop trigger if exists trim_active_games on public.active_games;
create trigger trim_active_games after insert on public.active_games for each row execute function public.cl_trim_active_games();
