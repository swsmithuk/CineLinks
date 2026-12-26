# Player progression and the 6° Handicap

Migration: `supabase/migrations/20270104100000_progression.sql`. Tests: `supabase/tests/progression.sql`, e2e suite `progression`.

## Four measures

| Measure | What it is | Can it fall? |
|---|---|---|
| Lifetime XP | `player_progress.xp`, unchanged | Never |
| Player Points (PP) | Sets the level (1–10). Earned by playing, playing well and loyalty; reduced by missed weeks and sustained poor form | Yes (never below 0) |
| 6° Handicap | Ability, from verified timed rounds | Moves with form |
| Tour points | The 6° Tour season (`tour_results`), unchanged | Per season |

Achievements, trophies, records and the **highest level reached** are permanent.

Level badges are coloured by tier: mint green (levels 1–2), bronze (3–4), silver (5–7) and champagne gold (8–10), with laurels from level 5, a star from 8 and a crown at 10 (`public/js/progress.js`).

## Where everything lives

- **Settings:** one row in `progression_config.settings` (jsonb): levels, participation, performance, loyalty, weekly cap, deductions, poor form, handicap and notification settings. Change the numbers there; the app reads them through `progression_rules()` (the How it works page is built from it).
- **Ledger:** `pp_events`. Every change is one row (kind, reason, reference, what the rule gives, what was applied, balance after, note). It is unique per (player, reason, reference), and a game has at most one participation row. Retries, a second device or running the backfill again never add a duplicate.
- **State:** `pp_state` holds the balance, level, highest level and the last week whose deductions were applied.
- **Handicap:** `handicap_history`, one row per eligible round once established.
- RLS: players read only their own rows. Nothing is writable by players. All calculation happens in security-definer functions that run from database triggers or the hourly Worker job.

## When points are calculated

- **A verified game is inserted** (`record_game`): the deferred trigger `cl_games_progress` runs at commit, once the holes and challenge links exist. It calls `cl_pp_game` (participation, poor form, par bonus, aces, personal best, streak milestones) and `cl_hcp_update`.
- **A Tour result is final** (`tour_results` insert by `tour_settle`): winner bonus (+30, or +75 for a Major instead) and all four Majors in a season (+150).
- **Hourly** (Worker `scheduled` → `pp_tick`), and lazily when a player opens their progress: `cl_pp_settle` applies deductions for each completed Monday–Sunday UTC week. It is idempotent.

## Rules worth knowing

- Participation is once per competition: Daily `daily:N`, Weekly `weekly:CODE`, Tour `tour:CODE`. Official courses count once per course version (which also fixes the length), and only when timed. A friend's challenge (+10) counts only when no other participation applies and the challenge came from someone else.
- Practice, untimed, player-made courses, reopened Dailies and repeats earn XP only.
- Par bonus: one only. At par +5, under par +10, and +20 for averaging at least a stroke a hole under on rounds of more than one hole (a one-hole Daily can't reach that tier). Par bonuses and aces apply only to rounds that earned participation.
- Personal best (+10): a timed official, Weekly or Tour course round beating every earlier finished round on that course. Each new best score is rewarded once.
- The weekly cap (350) covers participation, performance and winner bonuses. Loyalty is exempt. A capped award is recorded with the reduced amount and the note "Weekly limit reached".
- Deductions start with the first full week after the migration. Nothing is retrospective. New accounts have 7 days' grace. A week with no verified game replaces the Daily and Weekly deductions with −35, −50, then −75 for consecutive empty weeks.
- Poor form: after the three latest verified timed multi-hole competitive rounds each averaged at least a stroke a hole over par, another such round costs 5 PP instead of earning participation. A better round restores participation.

## The 6° Handicap

Eligible rounds:
- verified (`verification = 'server'`), competitive, timed course rounds of 9 or 18 holes;
- the first result per course version only;
- penalty and timeout strokes included.

The differential is (strokes − par) × 18 / holes. The handicap is the average of the best 8 of the latest 20, to one decimal place. From 5 rounds it is provisional and uses the best 40%. It is marked inactive after 30 days without an eligible round and keeps its value. A value better than scratch displays with a plus sign (+1.3), as in golf.

Ready for handicap-adjusted competitions later: `cl_hcp_calc(user, at)` gives the handicap as it stood at any moment. Net scores are not implemented.

## Gross and net scoring

Migration `20270105100000_handicap_scoring.sql` (settings in `progression_config.settings -> 'handicap'`):

- **Maximum handicap 28.0** (`max`), for provisional and established handicaps alike. `handicap_history.raw` keeps the uncapped calculation; the value shown and used is `least(raw, max)`. Handicaps improve through scratch (0.0) to plus (shown as +n).
- **Playing handicap**: the full handicap for 18 holes (at most `max_playing_18` = 28), `nine_share` (half) for 9 holes (at most `max_playing_9` = 14), rounded half away from zero: 12.4 gives 12 over 18 and 6 over 9; −2.6 (a plus 2.6) gives +3. **Net = gross − playing handicap.**
- **Locked at the start**: a BEFORE INSERT trigger on `games` stores `hcp_index`, `hcp_provisional`, `playing_hcp` and `net_strokes` from the latest handicap before the round's `started_at`. Gross `strokes` is never changed.
- **Net eligibility**: an established (20-round, not provisional; `net_allow_provisional` can relax this) and active handicap at the start, a verified 9- or 18-hole course, Tour or Live Golf round. Daily and Weekly Challenges are gross only, and Practice is unaffected.
- **Boards**: `leaderboard(..., p_net => true)` for official course and Tour boards only (Gross is the default). Rows carry `gross` and `hcp`; ties on net go to the faster verified active time.
- **Tour**: gross decides positions, the Champion and Tour points. When a championship is decided, `cl_tour_net` stores each entrant's playing handicap, net and `net_position`; net position 1 is the **Handicap Winner** (a `tour_hcp_win` notification and the permanent `tour_handicap_winner` honour, counted as `hcp_wins` on profiles). `tour_history` lists `hcp_winners`.
- **Friends, groups and leagues**: group and friend challenges carry `hcp` in their payload, and Live Golf rooms a `handicap` setting chosen in the lobby (stroke play only; handicap match play is a later refinement). Results show net, gross and the playing handicap, with `room_net(p_room)` for a room's players.
- **No backfill**: rounds and championships decided before the migration keep no net score, and no result was changed.

## Notifications

`pp_level` (promotion or demotion), `pp_warn` (within 25 PP of a level floor after a deduction), `pp_bonus` (streak and all-Majors bonuses), `hcp_best` (new career best) and `hcp_drop` (an improvement of 1.0 or more). `cl_pp_note` suppresses repeats of the same update within a week.

## Backfill

The migration replays every verified game in order without notifications, adds the Tour winner and Majors bonuses for settled results, and rebuilds handicap history. Weekly caps apply by each game's own week. It applies no deductions.
