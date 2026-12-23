# Featured courses, timed courses and sound

## Featured Course (live now)

`data/featured-seasons.json` is the calendar. The Worker resolves today's pick on every
`/api/meta` request (`featured()` in `src/official.ts`), so there is no scheduled job, nothing to
run and no cost. The first season whose dates include today (UTC, may wrap the new year) wins;
otherwise the fallback championships take turns by week. Official Courses shows the pick once,
above the list, and leaves it out of the list below. Edit the JSON and push to reschedule.

## Timed courses (live now)

A timer is never added to an existing course: that would change the conditions its records were
set under. A timed course is a new version with its own code and leaderboard
(`timed: { code, seconds }` on a championship in `scripts/build-official-courses.ts`). It reuses
the 9-hole course's holes with a fixed clock per hole, enforced by the server (the room's alarm
closes the hole), and the course page states the clock before starting. Current:

| Championship | Code | Clock |
|---|---|---|
| Comedy Masters: Against the Clock | QWKGAG | 60 seconds a hole |
| The Action Championship: Against the Clock | STNTRS | 2 minutes a hole |

## Recommended next step: generated topical courses (not built yet)

Keep everything deterministic and free:

1. **Themes as data.** Add upcoming topical themes (for example a director retrospective, an
   awards shortlist, a franchise anniversary) to the season file with a date range and an actor
   filter (tags already in `data/actor-categories.json`, or film tags in `data/film-casts.txt`).
2. **Build ahead, not at runtime.** A free scheduled GitHub Actions workflow (monthly) runs
   `scripts/build-official-courses.ts` for themes starting in the next 6 weeks. It generates holes
   only where the reference film list proves a route, sets par from the shortest known route,
   assigns a new code, and opens a pull request with the report. Nothing goes live without a
   reviewed merge, and published courses stay frozen.
3. **Switch on dates.** The season file decides when each course is featured; the Worker reads it
   per request (or a free Cloudflare Cron Trigger could pre-compute it daily if ever needed).

No AI service is involved: selection is by tags, film data and seeded randomness, and the
results are checked against the film graph, as for every current official course.

## Sound

Seven original cues in `public/sfx/` (about 70 KB in total), synthesised by
`scripts/sound-effects.py` (numpy + ffmpeg, no samples). They play through Web Audio after the
player's first touch (mobile rule), honour the Sound effects switch in Settings (saved on the
device), and result, round and Daily sounds are remembered per game so a reload or resumed game
never plays them twice.
