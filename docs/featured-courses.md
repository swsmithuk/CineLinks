# Featured courses, timed courses and sound

## Featured Course (live now)

`data/featured-seasons.json` is the calendar. The Worker resolves today's pick on every
`/api/meta` request (`featured()` in `src/official.ts`), so there is no scheduled job, nothing to
run and no cost. The first season whose dates include today (UTC, may wrap the new year) wins;
otherwise the fallback championships take turns by week. Official Courses shows the pick once,
above the list, and leaves it out of the list below. Edit the JSON and push to reschedule.

## Monthly editions, Untimed and Ranked (live now)

Every Official Course gets a fresh edition on the 1st of each month (00:00 UTC): the same name,
theme, icon, description and difficulty, with new pairings at 9 and 18 holes. Editions are built
ahead (to December 2030, like the Tour calendar) by `scripts/build-official-courses.ts` into
`data/official-editions.json`, and the Worker switches them on by date (`src/editions.ts`): no
scheduled job, no paid service, no AI.

- **Validation.** Holes come from the same generator as the permanent courses: chained, pars from
  the shortest route in the reference film list. A pairing is never taken from a permanent, weekly
  or Tour course (so no championship can be rehearsed; `build-tour.ts` also avoids every edition's
  pairings), and not from the previous 12 months of editions (6 or 3 for a theme too small for
  that); last month's actors are avoided.
- **Fallback.** A course that cannot be built is left out with a report line, and the Worker keeps
  that course's previous edition live; past the end of the built calendar the last edition stays
  live. To extend: `EDITIONS_UNTIL=2032-12 npx vite-node scripts/build-official-courses.ts`
  (existing editions are frozen and never rebuilt).
- **Codes.** `U`/`R` + two-letter course prefix + month (2 characters, December 2026 = `AA`) +
  `9`/`X` (18 holes), e.g. `RHWAB9`. Each is its own course and leaderboard.
- **Untimed** (`U…`, default): no clock; counts towards stats, XP and trophies (Grand tour counts
  any edition); never on a leaderboard.
- **Ranked** (`R…`): 180 seconds a hole (December 2026, already underway, keeps 120); the month's leaderboard ranks each player's best ranked
  round (replays can improve it). Only a round started during its month is ranked: the Worker
  decides when the round starts (`rankedNow`), so a round finished after the rollover still counts
  for its own month, and a new round on an old edition is practice.
- **Archive.** Past editions stay open (unfinished rounds finish on their own course), with their
  boards, winners and personal bests; the course page and Leaderboards list them by month.
- **Launch courses** (`HLLYW9`, the timed `QWKGAG`, …) keep their boards and results exactly as they
  were, listed as "Launch edition"; their pages play the live edition. The library keeps each
  Official Course under its permanent code, so favourites carry over every month.
- Database: `20261231100000_monthly_editions.sql` (`cl_monthly_ranked`, `cl_official_family`).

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

## Timing and leaderboard eligibility

- **Standard competitive timing:** 3 minutes (180 seconds) **per hole**. The clock resets every hole; unused time never carries over. A timed round takes at most 27 minutes for 9 holes and 54 for 18.
- **Official Courses:** Competitive (3 minutes a hole, leaderboard eligible: the `R…` edition codes) or Casual (untimed, `U…` codes, no leaderboard entry; still counts for stats, XP and achievements). The December 2026 edition keeps the 2 minutes it opened with; January 2027 onwards use 3 minutes.
- **Daily Challenge:** 3 minutes from Daily of 25 December 2026; earlier Dailies keep their untimed rules.
- **Weekly Challenge:** 3 minutes a hole from week 2 (28 December 2026); week 1 keeps its untimed rules.
- **The 6° Tour:** every championship is 3 minutes a hole, the Festive Opener 2026 included (set to 90 seconds at launch, which is not a supported clock, so its rounds before 25 December 2026 were untimed; moved to 3 minutes while live, on request).
- **Timing standard (audited December 2026):** every competitive round is 3 minutes a hole (`RULES.standardTimer`): all Tour events (Majors, Annual Championships, Special Events), Weekly Challenges from week 2 and the Ranked monthly editions from January 2027. The Daily Challenge keeps 5 minutes (`RULES.dailyTimer`). That is Max 27 mins for 9 holes and Max 54 mins for 18; each hole has its own clock and unused time never carries over. The launch "Against the Clock" courses (2 minutes a hole, one at 60 seconds) keep their leaderboards as history, and new rounds on them are unranked (`legacyTimed` in `src/official.ts`). Competitions already underway when the standard was set keep the rules they opened with: the December 2026 edition (2 minutes); the Festive Opener 2026 was set to 90 seconds (unsupported, so untimed in practice) and moved to 3 minutes on 25 December 2026. Casual rounds stay untimed, and Practice and custom games keep their own timer choices.
- **Practice (Quick Play):** untimed, 1, 2, 3 or 5 minutes a hole, 3 by default. Golf Mode, live rounds, duels and custom courses keep their configurable timers.
- **Enforcement:** the clock comes from the course or the server (never the browser): Daily rooms are created with the server's timer, course rooms with the stored course's timer, and only a Competitive round of the live edition can rank (`rankedNow`). Deadlines are server timestamps, so a returning player sees the true time left.
- **Countdown:** mint green, gold below 60 seconds, muted red below 15 seconds.

## Daily leaderboards and shared challenge links

- **Every Daily** (today's and any earlier one, from past results or `/leaderboards?board=daily&day=N`) shows its board with Everyone, Friends and Groups (for members of a group). After playing: score, to par, the best score, your rank and how many are ranked. Only verified first attempts rank, as before.
- **The same scope control** (Everyone / Friends / Groups) is used on the Leaderboards page for Daily, Weekly and Official Courses; the Tour's board already offered groups.
- **Shared links** carry the sender's opaque share token (`inv=`), never an id, username or e-mail. A signed-in recipient who opens one is recorded (`claim_share`); their first verified result is attached when the Worker records it, also if they played before opening the link. The sender sees scores (never routes) on that Daily's page and in the Clubhouse, for recipients whose "Who can see my stats" setting allows it; others are only counted. Notifications: `share_done`, or `share_beat` when the recipient beat the sender's score.
- **Why shared Daily results weren't visible before:** the link (`/daily/24?via=share`) said nothing about who shared it, and one-to-one challenges only covered Quick Play, courses and rooms, so nothing tied a recipient's Daily back to the sender.
- Migration: `supabase/migrations/20270101100000_shared_challenges.sql`. Guests can still play shared links; their results can't be attributed until they sign in.

## Course records and round results

- **Replayable courses** (player-made and Official courses): each player's best finished round ranks, one entry per player per course code (each length and clock is its own code, so its own board). A signed-in account is one player across its devices: rounds started signed in carry the account, and a device seen signed in on a course counts as that account for its earlier rounds too. Every round is kept; the others are listed under "Other rounds".
- **Competitions** keep first-eligible-attempt ranking: Daily, Weekly Challenge (WEEK…) and the 6° Tour. Monthly Competitive editions rank the best Competitive round of their month; Casual editions have no board.
- **Course cards**: Finished = every finished round on the course; Record = the best ranked round; Your best = your account's best finished round.
- **The "Dad Rules" case** (fixed): the course ranked each device's first attempt. An unfinished first attempt held that device's ranked place, so later finished rounds were practice: Finished 0 and no record on the card, while Your best (any finished round) had a score, and a player on two devices appeared twice. Migration `20270102100000_course_best_rounds.sql` applies the same best-round rule to the database's course boards.
- **Your round** (end of a round): a segmented bar with counts and percentages for hole in one (champagne gold), under par excluding holes in one (mint), par (silver/cream) and over par (muted red); unfinished, conceded and timed-out holes are a separate striped "Not completed" band, never counted as connections. Below it: strokes per completed hole, and the best hole against par (ties: fewer strokes, then the earlier hole).
- **Result colours** are one set (`--res-*` in styles.css, `resClass()` in core.js) across scorecards, the profile, round history, Daily history and leaderboards.

## Timing and actor reveals

- **Daily Challenge**: 5 minutes (300 s) from Daily #26 (26 December 2026). Daily #25 keeps the 3 minutes it was played under, so one Daily never mixes two clocks. Before Play the Daily page shows the ticket cards with initials and dashes. `/api/daily` sends only `initials` for today to a player who hasn't started, never names or photo files; a finished (past) Daily is practice and is sent in full. Once a player has started the names come back on any device: started means a Daily room recorded for this device, the account or any device linked to it (`player_devices`); the account's `daily_results` row (verified, or imported from a device it was played on), returned with the score; or a Daily room whose code this device holds and that the room confirms this device played in (for rounds opened before per-player rooms were recorded). It all comes from server records, so a started or finished Daily never goes back to initials after a refresh, signing in again or another device. Today's response is per player and never cached (`private, no-store`). Play creates the room, which reveals both actors and starts the clock together.
- **One Daily room per player**: the first room a device (and account, when signed in) opens for today's Daily is kept in a per-Daily registry (a CourseBook instance `daily-slots:N`, `/slot`). Opening it again (Play, a refresh, a new tab, another signed-in device) returns the same room on the same clock. Once that room is over or gone, a new room is practice: it records no `daily_number`, so it never reaches Daily results or leaderboards.
- **Timed course rounds** (Weekly, Competitive Official editions, Tour, any timed course): 3 minutes a hole. Hole 1 is held (`holdFirst`/`held` in the room) until the player presses Play: no clock, and only the initials are sent. Play (`begin`) reveals both actors and sets the deadline once; refreshing or reopening never restarts it. Each later hole, its target included, stays on the server until Next hole, which reveals it and starts its clock.
- **Unchanged**: Practice timers (0–5 min) and untimed rounds have no hold. Rooms created before this change, and historical results, keep their rules.

## Ranking and maximum playing time

- **Ranking (every competitive board)**: lowest score, then the fastest verified active playing time; identical score and time share a place. This applies to Daily, Weekly, Official Course boards (Supabase and the CourseBook), Tour events, settlement positions and points, Tour season standings and champions, weekly league points, group challenges and records, shared-challenge results, and multiplayer rooms (room leaderboard, best route, win/tie outcome).
- **Active playing time** is measured by the game room: per hole, from the actors being revealed (or the player's own start in turn-based duels) to that player's result, capped at the hole's limit. Time between holes, on the scorecard or reveal, and before Play is never counted. Each hole's time is stored in `game_holes.duration_ms` and on CourseBook attempts (`ms`); `cl_game_secs` totals it in whole seconds.
- **No fabricated times**: games recorded before this have no time; they keep it that way and rank after a timed result with the same score. Settled results (weekly winners, Tour results, season winners) are never recalculated. Tour results store `active_seconds` at settlement.
- **Speed leaderboards**: none exist yet. If one is added, it ranks by fastest qualifying time with the lowest score as the tiebreak.
- **Maximum playing time** (`maxTime` in `core.js`) = per-hole limit × holes, from the round's actual settings: Daily "Max 5 mins", a 3-minute 9-hole round "Max 27 mins", 18 holes "Max 54 mins", untimed "No time limit". Shown with a clock on course, Weekly, Official and Tour cards, course pages, Play buttons, the held first hole, lobbies and the Daily page.
- **Weekly Challenge clock**: Weekly courses run 3 minutes a hole from Week 2 (`WEEKLY_TIMED_FROM`); Week 1 keeps the untimed rules it opened with.
