-- Replayable courses rank each player's best round.
--
-- Root cause of the "Dad Rules" inconsistency: player-made courses ranked each player's FIRST
-- attempt (per device in the course store, per account here). An unfinished first attempt held
-- the ranked place, so finished replays were "practice": the course card showed Finished 0 and no
-- record while "Your best" (which looks at every finished round) had a score, and one person on
-- several devices appeared several times. The course store now groups rounds by signed-in account
-- and ranks the best finished round; this makes the database's course boards (used by group
-- challenges and course leaderboards) follow the same rule.
--
-- Rules after this migration (unchanged for competitions):
--   * Daily, Weekly Challenge (WEEK…) and Tour championships: first eligible attempt.
--   * Monthly Competitive editions (R…): best Competitive round of the month (cl_monthly_ranked).
--   * Casual editions (U…): no board.
--   * Every other course (official launch courses and player-made courses): best verified round,
--     one row per player. Every round stays in public.games (round history); nothing is deleted.
create or replace function public.cl_best_counts(p_code text)
returns boolean language sql stable security definer set search_path = '' as $$
  select upper(p_code) ~ '^[A-Z0-9]{6}$'
     and upper(p_code) !~ '^WEEK'
     and upper(p_code) !~ '^U(HW|EN|AM|AU|CM|AC|GE|AW|SH|NN|HR|FS)[A-HJ-NP-Z2-9]{2}[9X]$'
     and not public.cl_monthly_ranked(p_code)
     and not exists (select 1 from public.tour_events t where t.code = upper(p_code))
$$;
grant execute on function public.cl_best_counts(text) to anon, authenticated;

notify pgrst, 'reload schema';
