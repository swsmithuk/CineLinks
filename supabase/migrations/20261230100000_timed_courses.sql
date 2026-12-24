-- Official Courses: every permanent course, untimed and timed, ranks each player's BEST verified round.
-- Adds the timed versions (each length its own code, so timed and untimed results never mix) to the list
-- the leaderboards use. No results are changed. Safe to run more than once.

create or replace function public.cl_best_counts(p_code text)
returns boolean language sql immutable set search_path = '' as $$
  select upper(p_code) in ('ACDMC9', 'ACDMCX', 'ACTNCX', 'AMERC9', 'AMERCA', 'AMRCC9', 'AMRCCX', 'AUSSY9', 'AUSSYS', 'AUSYC9', 'AUSYCX', 'AWARD9', 'AWARDS', 'BRTSHN', 'CAPEDS', 'CLASSC', 'CMDYCX', 'CREEPS', 'DECADE', 'ENGLC9', 'ENGLCX', 'ENGLSH', 'FESTVE', 'FSTVC9', 'FSTVCX', 'GAGREL', 'GLDERA', 'GLDNC9', 'GLDNCX', 'HLLYW9', 'HLLYWD', 'HLWDC9', 'HLWDCX', 'HRRRC9', 'HRRRCX', 'LAUGHS', 'NNTSC9', 'NNTSCX', 'QWKGAG', 'SCARES', 'SPRHC9', 'SPRHCX', 'STNTRS', 'STUNT9', 'STUNTS', 'SUPERH', 'VHSTPE', 'YULETD')
$$;
grant execute on function public.cl_best_counts(text) to anon, authenticated;

notify pgrst, 'reload schema';
