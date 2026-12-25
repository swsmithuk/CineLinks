# The Daily Screen Test

A daily bonus mini-game: a 5 × 5 sliding puzzle of a mystery actor's photo (24 tiles and a gap).
Slide the tiles back into place to reveal the star (named on completion). No time limit; elapsed time
and moves are shown. The Daily Challenge page opens with a compact **Daily bonus** card above the actor
cards: an optional warm-up showing status and PP, never required before the main challenge. It opens
the puzzle on its own screen (`/daily/bonus`; old `/screen-test` links too), sized to the viewport with
no sticky buttons, a "Skip to the Daily Challenge" link and, once solved, "Back to the Daily Challenge",
where the card then shows it solved with the PP earned. The empty square is solid brand mint until the
puzzle is solved, when the missing piece of the photo returns. The Home Daily card shows Challenge and
Bonus separately; after the main challenge the player is invited to the bonus if it isn't done. Only
the main challenge counts for the Daily streak. The mystery star is chosen independently of the Daily.

The Daily bonus is a list (`DAILY_BONUS` in `public/js/home.js`): each mini-game gives an `href` for its
screen and a `status()` (`{ solved, moves, earned, points }`) for its card, the Home indicator and the
invitations, so more daily mini-games can be added there.

## Daily puzzle

- `src/engine/screentest.ts`: #1 is 25 December 2026; days turn at UTC midnight (like the Daily).
- **Photo:** dealt from the pool in shuffled cycles (`stPhotoIndex`): no actor repeats until every
  photo has been used, and a new cycle never opens with the actor who closed the last one. Its own
  random stream, independent of the Daily and Weekly Challenges.
- **Board:** the solved photo shuffled by 400 legal slides (no immediate undos), then the gap walked
  home to the bottom right, so every puzzle is solvable; at least 20 tiles end out of place.
- **Choices:** the actor and three others of the same gender where known, shuffled per day.

## Photos

`scripts/screen-test-photos.mjs` makes 480×480 versions of the licensed Wikimedia Commons photos
already in the actor library (`assets/img/actors/credits.json`), for well-known actors (tiers A and
B). Same Commons file, fetched at 960px, centred on the face by `scripts/face-crop.py` (strict: one
prominent face) and kept only when the face crop is at least 360px in the source, so the puzzle stays
sharp. 669 photos (about 14 MB, 20 KB each): 22 months without a repeat.

Files are `assets/img/st/<random id>.webp`, so a photo's address never names the actor.
`data/screen-test.json` (bundled into the Worker, never served) maps ids to actors, gender and
attribution. Before the answer, the page credits the photographer and licence; with the answer, the
full attribution and source link. `schedule.size` fixes the pool used for dealing: append new photos
with a new schedule segment rather than changing it, so published days never change.

## Server checks and rewards

- `GET /api/screen-test`: today's number, photo address, scrambled board, four names and credit.
- `POST /api/screen-test/solve {number, moves, ms}`: the Worker replays the moves (U/D/L/R, the
  direction each tile slides) from the day's scramble and accepts only a solved board, for today
  or yesterday (a round that ran past midnight). Signed in: `cl_st_complete` records the result
  and awards **+10 PP** once.
- `POST /api/screen-test/guess {number, moves, choice | reveal}`: also needs the solved moves; the
  Worker checks the name, which never leaves it otherwise. Signed in: `cl_st_guess` awards **+5 PP**
  only when the first answer is right (a wrong first guess or "Show me who it is" means no bonus).
- Points go through the progression ledger (`cl_pp_add`, kinds participation and performance), so
  they are unique per player and puzzle and within the weekly cap. No deductions for missed days;
  nothing touches handicaps, Tour points or the Daily streak.
- Active time is measured on the device (paused when the page is hidden), kept within plausible
  bounds by the Worker. It feeds personal bests only: there is no leaderboard.

## Progress, record and streaks

Migration `20270106100000_screen_test.sql`: table `screen_tests` (no direct access; RLS on, no
privileges). Signed-in progress saves as the move string through `st_save` (two seconds after the
last move, and when the page is hidden); any device replays it from the scramble. `st_me` returns
today's row and the record: solved, best time, fewest moves, named first time, current streak (to
today or yesterday) and best streak, shown on the puzzle page and the profile. Guests keep progress
on the device and earn no points.

## Controls

Drag (mouse, touch and pen through pointer events; the board has `touch-action: none` so dragging
never scrolls the page), tap a tile next to the gap, or use the arrow keys on the focused board.
A drag past a third of a tile snaps it into the gap; a shorter one springs back. Solving closes the
gaps, returns the missing tile and sweeps a champagne light across the photo (reduced-motion aware).

## Difficulty: Easy, Standard and Expert

Three grid sizes of the same daily actor: **Easy** (3 × 3), **Standard** (4 × 4, the default) and
**Expert** (5 × 5). A selector above the puzzle shows each grid and what it's worth; the choice is
remembered, and a player can drop to Easy without losing progress elsewhere. Each size has its own
scramble (legal slides only: Easy 100 slides with at least 6 of 8 picture tiles out of place, Standard
200 with at least 12 of 15, Expert 400 with at least 20 of 24; the Standard and Expert streams are
unchanged), its own saved progress (device and account), and its own time, moves and personal bests.
The star is named beneath the photo on completion, at any size.

Player Points: Easy +5, Standard +10 or Expert +20, for the **first difficulty completed each day
only** (explained beneath the selector). The other sizes stay playable for fun and personal records,
labelled "Play for fun", and award nothing more. There is no naming question (retired with
`20270109100000_screen_test_first_reward.sql`; points earned before, including upgrade and naming
awards, are kept). On completion: a short success cue (respecting the sound setting), the missing
square glides in and the grid lines melt away, gold sparks, then the star's full name beneath the
photo with the time, moves and PP earned. The Worker returns the name only with a verified solved
round. Earlier ledger reasons: `screen_test` (first solve), `screen_test_up4` (rising to Standard), `screen_test_up`
(rising to Expert), `screen_test_id` (naming). Migrations `20270107100000_screen_test_sizes.sql` (the
`size` column; earlier rows are Expert) and `20270108100000_screen_test_easy.sql` (Easy).
`POST /api/screen-test/solve` takes `size` (3, 4 or 5; 5 when absent, for older pages) and `GET`
returns `boards` for every size.
