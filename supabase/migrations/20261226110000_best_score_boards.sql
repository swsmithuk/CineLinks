-- Official Championship leaderboards rank each player's BEST verified round
-- (one entry per player per course code: 9 and 18 holes have separate codes).
-- Daily and Weekly boards keep the first eligible attempt; player-made courses
-- keep their first competitive round. Safe to run more than once.

create or replace function public.cl_best_counts(p_code text)
returns boolean language sql immutable set search_path = '' as $$
  select upper(p_code) in ('AMERC9', 'AMERCA', 'AUSSY9', 'AUSSYS', 'AWARD9', 'AWARDS', 'BRTSHN', 'CAPEDS', 'CLASSC', 'CREEPS', 'DECADE', 'ENGLSH', 'FESTVE', 'GAGREL', 'GLDERA', 'HLLYW9', 'HLLYWD', 'LAUGHS', 'SCARES', 'STUNT9', 'STUNTS', 'SUPERH', 'VHSTPE', 'YULETD')
$$;
-- Pure: says only whether a code is an Official Championship course.
grant execute on function public.cl_best_counts(text) to anon, authenticated;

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
      -- Official Championship courses: each player's best verified round (in the period),
      -- one row per player per course code (each length and version has its own code).
      return query select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at
        from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.verification = 'server' and g.finished_at >= since
        order by g.user_id, g.completed desc, g.strokes, g.finished_at;
    else
      -- Player-made courses: the first competitive round per player.
      return query select r.user_id, r.strokes, r.par, r.completed, r.finished_at from (
        select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at
        from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.competitive and g.verification = 'server'
        order by g.user_id, g.finished_at) r
        where r.finished_at >= since;
    end if;
  elsif p_board = 'xp' then
    if p_period = 'all' then
      return query select pp.user_id, pp.xp, 0, true, pp.updated_at from public.player_progress pp where pp.xp > 0;
    else
      return query select e.user_id, sum(e.amount)::integer, 0, true, max(e.created_at)
        from public.xp_events e where e.created_at >= since group by e.user_id having sum(e.amount) > 0;
    end if;
  end if;
end $$;
revoke all on function public.cl_board_rows(text, text, text) from public, anon, authenticated;
