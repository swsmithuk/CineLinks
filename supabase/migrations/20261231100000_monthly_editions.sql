-- Monthly editions of the Official Courses (src/editions.ts). Each month every course gets new
-- Untimed (U…) and Ranked (R…) codes per length. Ranked boards rank each player's best ranked
-- round (the Worker marks a round ranked only on the edition live when it starts); Untimed rounds
-- count for stats, XP and trophies but no board. Every earlier course and result is unchanged.
-- Safe to run more than once.

-- Is this a monthly Ranked edition code? Pure.
create or replace function public.cl_monthly_ranked(p_code text)
returns boolean language sql immutable set search_path = '' as $$
  select upper(p_code) ~ '^R(HW|EN|AM|AU|CM|AC|GE|AW|SH|NN|HR|FS)[A-HJ-NP-Z2-9]{2}[9X]$'
$$;
grant execute on function public.cl_monthly_ranked(text) to anon, authenticated;

-- Which Official Course a code belongs to: the launch courses, or any monthly edition. Pure.
create or replace function public.cl_official_family(p_code text)
returns text language sql immutable set search_path = '' as $$
  select case
    when upper(p_code) ~ '^[UR](HW|EN|AM|AU|CM|AC|GE|AW|SH|NN|HR|FS)[A-HJ-NP-Z2-9]{2}[9X]$' then case substr(upper(p_code), 2, 2)
      when 'HW' then 'hollywood'
      when 'EN' then 'english'
      when 'AM' then 'american'
      when 'AU' then 'australian'
      when 'CM' then 'comedy'
      when 'AC' then 'action'
      when 'GE' then 'golden-era'
      when 'AW' then 'academy'
      when 'SH' then 'superhero'
      when 'NN' then 'nineties'
      when 'HR' then 'horror'
      when 'FS' then 'festive'
      end
    else (select f.family from (values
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
      ('YULETD', 'festive')) as f(code, family) where f.code = upper(p_code))
  end
$$;
grant execute on function public.cl_official_family(text) to anon, authenticated;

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
    if public.cl_monthly_ranked(p_key) then
      -- A monthly Ranked edition: each player's best ranked round (rounds started during its month).
      return query select distinct on (g.user_id) g.user_id, g.strokes, g.par, g.completed, g.finished_at
        from public.games g
        where g.course_code = upper(p_key) and g.mode = 'course' and g.competitive and g.verification = 'server' and g.finished_at >= since
        order by g.user_id, g.completed desc, g.strokes, g.finished_at;
    elsif public.cl_best_counts(p_key) then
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
revoke all on function public.cl_board_rows(text, text, text) from public, anon, authenticated;

-- Grand tour: one round on every Official Course, any edition (the launch list, as before, or a monthly one).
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
    case when (select count(distinct public.cl_official_family(c)) from unnest(pr.official_courses) c) >= 12 then 'grand_tour' end
  ] loop
    if k is not null then
      insert into public.player_achievements (user_id, achievement, source) values (p_user, k, p_source) on conflict do nothing;
      if found then earned := earned || k; end if;
    end if;
  end loop;
  return earned;
end $$;
revoke all on function public.check_achievements(uuid, text) from public, anon, authenticated;

notify pgrst, 'reload schema';
