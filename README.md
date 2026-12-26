# 6° to the pin (Six Degrees to the Pin)

*Connect the stars. Beat the par.* The addictive game for movie lovers where every connection counts as a stroke. Share: https://bit.ly/sixtothepin

(Internal identifiers, namely the repository, the Worker `cinelinks`, the account subdomain and the `cinelinks:` browser storage keys, keep their original names on purpose so that no data moves. Players never see them except in the web address.)

**Live:** https://sixtothepin.cinelinks.workers.dev (new address) · https://cinelinks.cinelinks.workers.dev (original; still works and moves players to the new address with their on-device progress)

**Brand assets.** `brand/logo-symbol.png` is the approved infinity film-strip symbol (`brand/logo-approved.png` is the earlier ticket logo, kept for reference); `python3 scripts/brand-assets.py` rebuilds every logo, icon, favicon, wordmark and preview image in `public/img` from it and the Outfit font.

**Addresses.** The app is the `cinelinks` Worker, which owns all Durable Object data. The `sixtothepin` Worker (`sixtothepin/`) only forwards every request to it through a service binding, so nothing was moved or copied. `MOVE_TO` and `MOVE_FROM` in `wrangler.jsonc` control the move (see `public/js/move.js`).

Movie trivia meets golf. Players link a starting actor to a target actor through films they appeared in; every link is a stroke, and the lowest total wins. 6° to the pin runs in a mobile browser: no app download or account is needed. It works for solo play or online multiplayer across separate devices.

It's "Classic mode": players type their own films and co-stars, and the group checks them. No AI and no movie database are used, and nothing in the app claims a link or a par has been verified.

## What's in it

- **Home:** the Daily and Weekly Challenge cards, The 6° Tour card, then a two-column grid of eight cards (Practice, Solo Round, Play with Friends, Join a Game, Official Courses, My Courses, Clubhouse, Leaderboards). Solo play never asks for a name. Join a Game takes a 5-character room code or a 6-character course code.
- **Continue a game:** shown on Home with a count when games are in progress. The list (most recent first) shows mode, solo or players and room code, progress, score and when it was last played, with Continue and Delete (solo, after a confirmation) or Leave (multiplayer: only forgets this device's seat; the game carries on for the others).
- **Navigation:** every screen has a Home button in the same place. Leaving mid-hole asks first, keeps the progress, and explains that a timer keeps running and that a multiplayer game carries on.
- **Look:** warm charcoal with a hint of green, green buttons for every main action, and champagne gold kept for the brand, targets, par, trophies and achievements. Scrollbars are hidden everywhere (scrolling still works by touch, wheel and keyboard). Icons are [Lucide](https://lucide.dev) line icons (ISC licence), inlined as SVG so no third-party request is made.
- **Onboarding:** a six-slide swipeable carousel. Each demo is built from the real game components (progress bar, numbered route rows, Add actor / Hit target, scorecard) and animates the actual flow. It is shown once to first-time players and is always available from "How to play".
- **Practice** (formerly Quick Play; still `/quick` and mode `quick`, so links and stored games are unchanged): a short setup screen (difficulty, actor category, optional timer; new players start on Medium, All actors, untimed) that remembers the last choices. After each result: next challenge, or finish.
- **Actor categories:** All actors, American, British, Australian, Classic cinema, Modern Hollywood, 1980s and 1990s, Oscar winners, Action stars, Comedy legends and Superhero cinema. A category only chooses the random starting and target actors (anyone can be used in between), is offered in Practice, Solo Round, Play with Friends, room lobbies and automatic course generation, and is listed only when it has at least 40 actors (Australian currently has fewer, so it is hidden). An actor can be in several. Eras come from `data/actors.csv`; nationality (citizenship) and Oscar wins from a one-time Wikidata import (`scripts/wikidata-actors.mjs` → `data/actor-wikidata.json`); action, comedy and superhero from curated lists in `data/curated-categories.json`. `scripts/build-categories.mjs` combines them into `data/actor-categories.json`, which ships with the Worker. Nothing is looked up at runtime.
- **Actor photos:** start and target cards show a licensed photo of the actor, with a credit line and a [credits page](/credits); any actor without one, and any photo that fails to load, shows initials. Photos are optional and never needed to play. They are 160×160 WebP files (about 5 KB each) in `assets/img/actors/`, served as free Workers static assets (outside the Worker bundle), with photographer, licence, source and Wikidata ID in `assets/img/actors/credits.json`. See [Actor photos](#actor-photos).
- **Solo Round** (formerly Golf Mode; still `/golf` and mode `golf`): solo 9 holes (par 50) or 18 holes (par 100) with difficulty and an optional timer. Each hole starts at the last hole's target.
- **Play with Friends** offers three experiences:
  - **Quick Duel:** one challenge, the same pairing for everyone, played one of three ways:
    - **Pass & Play:** 2 to 6 named players take turns on one phone. Each turn starts on a hand-over screen; the pairing is shown only when that player starts, their clock starts then, and their route and score stay hidden from the next player.
    - **Same time:** a live room (code, link, QR), with the host rolling or typing the challenge.
    - **Shared link:** for 2 to 6 players who play whenever they like within a week. Each joins by link and gets the same pairing and the same timer, starting when they tap Start.
    - In every style routes and scores are revealed only once every player has finished. The creator can reveal early (anyone who hasn't played gets the penalty). A rematch draws a new pairing.
  - **Live Golf:** everyone plays the same hole at the same time, over 9 or 18 holes, scored as stroke play or two-player **match play**. Timed rounds share one server timer and close when everyone has submitted or time runs out. Untimed rounds wait until every player has submitted, given up or been removed or skipped by the host (the host's "End hole"). Routes and scores are revealed together, and the host moves on after everyone has looked.
  - **Course Challenge:** see below.
- **Match play:** two players, 9 or 18 holes.
  - The fewer strokes wins a hole (1 point); equal strokes halve it (½ each). Strokes are those of stroke play, so an incomplete hole counts as the 11-stroke penalty: any completed route beats it, and two incomplete holes are halved.
  - Players see the standing ("Ann 2 up", "All square", "dormie 2"), points, holes won, lost and halved, holes to play and a hole-by-hole strip.
  - The match is decided as soon as the lead is bigger than the holes left ("Ann wins 5 & 4"). The remaining holes are still played, for the scorecard and records, but can't change the result. All square after the last hole is a halved match (a draw).
  - Stroke counts are kept for every hole, the scorecard and community records. The lobby only starts a match with exactly two players.
- **Live Round details:**
  - Joining: room code (tap to copy), invite link, share sheet, QR code.
  - Lobby: players appear live; the host's settings are shown to everyone.
  - Quick Play rooms: the host rolls random actors or types custom ones (🎲 for either) and picks a par.
- **Course Challenge (play at different times):**
  - A course is a saved, fixed list of holes (actors, pars, order, timer). Generate a random 9 or 18-hole course (every actor chosen when it's created, usual par mix, each hole starting at the last target), or build a custom one: name, description, 9/18 holes, starting actor, a target and par per hole, timer, dice per actor, "Randomise the rest", a live total par, a preview, and checks that no hole starts and ends with the same actor. Drafts are kept on the device until published.
  - Published courses never change. The creator can "Edit as new version", which publishes a new course and leaves the original and its results alone, and can archive a course (no new rounds; results kept).
  - Each course has a 6-character code and a link (shared with the device's share sheet). The invitation shows the name, creator, holes, par, settings and number of finished rounds, never the actors.
  - Each attempt is played in its own solo room; every closed hole is reported to the course, so attempts can be resumed (for 30 days) from the course page or Continue a game.
  - Leaderboard: rank, name, strokes, to-par and date; equal strokes share a rank; creator and leader marked; rounds still in progress shown with holes completed. Each player's best finished round is the ranked one (one entry per player; a signed-in account is one player on every device it uses, older rounds on a device included once it has been seen signed in); their other rounds are kept and listed apart. Competitions keep their own rule: Daily, Weekly Challenge and 6° Tour rank the first eligible attempt.
  - Only after finishing the course can a player compare everyone's scorecards and see everyone's routes, hole by hole.
  - **My courses** lists courses created on or opened from this device, filtered by created, in progress and completed. Removing one only removes it from the list.
- **Daily Challenge:** the same start, target and par for everyone each UTC day, worked out on the server from the date.
  - One attempt counts. Shows a streak, best streak and a countdown to the next one.
  - The share text is a 🟩⬜ grid with strokes, par, score name and to-par, plus a link. It never includes the route.
- **Route builder:** starts with one empty connection and offers the next automatically.
  - Type a movie. Two equal buttons appear: **Add actor** (left) and **Hit target** (right).
  - Add actor swaps the bar for an actor box with a tick (enabled once something is typed; Enter also confirms; ‹ or Escape goes back). The link then collapses into a numbered row and the next movie box takes focus.
  - Hit target completes the route ("Route complete") and enables Submit; it never submits by itself. Typing the target's name as the actor completes it too.
  - Rows show a clapperboard for the movie and a person (or flag, for the target) for the actor. Tap a row to edit it; the faint ✕ removes it; Undo steps back one move (including un-hitting the target); Clear starts again.
  - Editing a link's actor to the target shortens the route.
  - A sticky progress bar shows strokes, a film strip with one frame per stroke (par frames to start, lit green as strokes are added, extra frames in a muted warning colour past par, with a +N tag), par and the timer. The target's name joins it only when the actor cards scroll out of view. The Submit bar stays reachable, even on small screens with the keyboard open.
  - The best saved route is kept: Submit reads "Submit saved · N strokes" while you try a new one.
  - A completed route is saved on the server (and a half-built one on the device), so a refresh loses nothing.
- **Golf scoring and results:**
  - Score names: Hole in one, Condor (−4), Albatross (−3), Eagle, Birdie, Par, Bogey, Double, Triple and Quadruple bogey.
  - The results screen shows the score name, strokes, to-par, round total and position, plus the route and a prominent Next button.
  - Gold or mint celebrations for good scores, with optional sound.
  - A portrait paper scorecard, used mid-hole (scorecard button), after each hole, on the final screen and in the tutorial:
    - a row per hole; columns for hole, par and each player (hole and par stay fixed while player columns scroll sideways);
    - circles for birdies and better, boxes for bogeys (shapes, not only colour), the current hole highlighted;
    - each player has a Score column and a +/− column (difference from par per hole), both totalled at the bottom, with Out and In subtotals and Front 9 / Back 9 tabs for 18 holes.
- **Multiplayer play:** live statuses (Thinking, Submitted, Gave up, Disconnected) and an "n of m submitted" bar. Routes stay hidden until the hole closes.
  - The reveal highlights the best route (ties included). Routes expand, and any player can "Challenge a link". The host upholds, rejects or corrects; the host advances.
- **Nobody blocks the game:**
  - In timed rounds, a disconnected player is skipped automatically once everyone still connected has finished and a minute has passed (best saved route, or the penalty). Untimed rounds wait for them.
  - The host can also end a hole at once.
  - Reconnecting puts you back in your seat.
  - If the host is away for 30 seconds, anyone can take over.
- **Clear join screens:** waiting room (join form), game in progress, finished, full, solo game, room not found or expired, offline, and an automatic rejoin on the same device. Each only offers actions that work.
- **Local stats and badges:** challenges, rounds, best 9/18, average, daily streaks, multiplayer wins, and badges for first link, hole in one, albatross and more. Kept on the device only.
- **Referrals and group milestones:** every player has a referral link (Profile and Clubhouse), added automatically to the links they share. A friend who signs up with it and verifies their email earns the referrer +25 PP (four a week) and themselves +10 PP; self-referrals, aliases, existing and re-created accounts are refused. Group creators earn +25, +25 and +50 PP when a group reaches 3, 5 and 10 active members (verified accounts that have played since joining), once each, ever. See [docs/referrals.md](docs/referrals.md).
- **The Daily Screen Test** (the Daily bonus, on the Daily Challenge page; the Home Daily card shows Challenge and Bonus separately; only the main challenge counts for the streak)**:** a daily sliding puzzle of a mystery actor's photo, Easy 3 × 3, Standard 4 × 4 or Expert 5 × 5 (the same for everyone, always solvable). Drag, tap or arrow keys; no time limit. Easy +5, Standard +10 or Expert +20 Player Points for the first size completed each day (the others are for fun), checked by the server and awarded once; the star is named on completion. Progress follows the account across devices; times, moves, bests and streaks on the profile. See [docs/screen-test.md](docs/screen-test.md).
- **Player progression (accounts):** Player Points set a level from 1 (The Extra) to 10 (Screen Legend), earned by playing, playing well and loyalty and reduced by missed weeks; the 6° Handicap (best 8 of the latest 20 verified timed rounds); an itemised breakdown after each round, a points history at `/points` and "How progression works". Gross and Net boards for official courses and The 6° Tour (maximum handicap 28.0, locked at the start of each round; a Handicap Winner beside each Tour Champion), and handicaps as an option for games with friends, groups and leagues. All calculated in Supabase from verified games, with thresholds in one settings row. See [docs/progression.md](docs/progression.md).
- **Settings:** sound on/off and reduced animations (also follows the system setting).
- **Difficulty:** Easy, Medium or Hard sets the percentage mix of familiarity tiers and eras (`DIFFICULTY_MIX`) for every actor the game picks.
- **My Courses:** **Create a Course** (Automatic or Custom) and **Find a Course** (Explore public courses, or a code or link), with filters All, Created, From Friends and Drafts. Each course card shows its icon (chosen from a set of 20), name, holes, par, visibility, finished rounds, course record and your best, with Play or Resume, Leaderboard and Share; rename, icon, duplicate, new version, visibility, archive and remove sit in a ⋯ menu. Drafts are marked as drafts and resume in the builder. Removing a course from the list is local only; archiving stops new rounds but keeps every result.
- **One course builder:** Automatic generates every hole (holes, difficulty, actor category) and opens it in the same editor as Custom, where any actor or par can be changed before publishing.
- **Course drafts:** the custom builder saves every change on the device, restores an unfinished draft automatically, has Save as Draft, a balanced default par mix (mostly par 6, others 4 to 7), Shuffle pars and a running course par.
- **Share a golf round as a course:** after a random solo 9- or 18-hole round, "Share this course" publishes exactly those actors, pars and settings, with the round as the first leaderboard score.
- **Community connection database:** every completed route (all modes) is recorded and broken into actor–movie credits, so 6° to the pin learns as people play. See [Connection database](#connection-database).
- **Records:** after each hole, your personal best for the pairing and the community record (kept separately for timed rounds), and the shortest verified route card (see [Connection checks](#connection-checks-and-shortest-verified-routes)). Achievements: new community record, record matched, new personal best, first route recorded and new connections discovered, shown one at a time and marked provisional until verified.
- **Reliability:** abandoned rooms are deleted after 6 hours without activity.
- **Security:** see [Security](#security).

### Connection database

Players' routes build a growing database of who was in what, without AI and without an external movie database.

- **What is stored:** for each completed submitted route, a stable id (room, round, hole, player, so retries and reconnections never count twice), start and target actors, the ordered movies and actors as typed, strokes, par, time, game mode, timed or not, a reference to the game, course or daily challenge, and a pseudonymous player id (a hash of the device's private key). Give-ups and unfinished drafts are not routes; every finished hole is also kept as an outcome (completed, gave up, incomplete) for completion and give-up rates.
- **Structure:** actors, movies, credits (actor in movie), connections (actor–movie–actor as submitted, either direction, with original text, first and last dates and how many players submitted it), routes, outcomes, per-player votes and disputes, and alias tables for maintenance.
- **Normalisation:** case, accents, punctuation and spacing are ignored; "The Matrix" = "Matrix" = "Matrix, The"; "Rocky II" = "Rocky 2" = "Rocky Part II"; a year in brackets ("Heat (1995)") separates same-titled films, and a title with no year only joins a film when exactly one of that title is known. Curated actor names and a short list of unambiguous aliases ("The Rock") give the canonical spelling. Nothing ambiguous is merged automatically; aliases can be added later.
- **Reliability:** each credit is *unverified* (one player), *corroborated* (two or more different players), *disputed* (challenges reach half its contributors), *verified* or *rejected* (by manual review, or a movie database later). A route is only as reliable as its weakest credit. Disputed and rejected credits are left out of records and of the shortest-route search, and records are worked out afresh each time, so they correct themselves when a credit is rejected. When a host rejects a route in a game, the database is told. Corroboration is never called verification.
- **Records:** personal best (your fewest strokes for the pairing) and community record (fewest strokes by anyone, kept separately for timed and untimed rounds). A→B and B→A are the same pairing. Missing records show "No record yet", never zero.
- **Shortest routes:** worked out from the bundled film records only (below), never from players' typed credits, so made-up or placeholder names can't appear in one.
- **Fair play:** benchmarks and routes are only shown after a hole closes (in live rounds, after everyone has finished). Other players' routes are never revealed by the database.
- **Spam limits:** a player counts once per credit however often they submit it, and one device can add at most 400 routes a day.
- **If it's down:** rooms wait at most 2.5 seconds for it, carry on without records, and resend later.

### Connection checks and shortest verified routes

Every connection is checked against the bundled film records (`data/film-casts.txt`: about 1,000 films with their principal cast, and birth years from `data/actor-born.json`). No AI, no external service.

- **Matching:** a film is matched by its title, ignoring case, accents, punctuation, "&", apostrophes, Roman part numbers and a leading "The"; a year in brackets picks between films of the same title. Rows that add cast to the same film are merged.
- **Three results, shown on each link as you play:** a mint tick (*verified*: both actors are listed in that film), a muted-red cross (*not possible*: the same actor on both sides, or an actor born after the film's release) and a champagne-gold warning (*can't be verified*: the film or actor isn't in the records, several films share the title and no year was given, or the actor isn't in the listed main cast). The records list main casts only, so a missing name is never called wrong. Each cross or warning says why, and offers "Did you mean …?" when a close name is in the records.
- **Server enforcement:** the room server refuses a saved or submitted route with an impossible connection ("Connection 2 isn't possible: … Fix it and try again"), and an auto-submitted draft with one counts as no route. Every result stores each connection's check and `verified` (true only when every connection is verified), so an unverified route is never presented as verified. Competitive rules are otherwise unchanged.
- **Shortest known route:** a bidirectional breadth-first search over the film records only (cached), so every connection in it is verified. After each hole, a card shows par, your strokes and the best possible strokes. The route itself is shown only when the player reveals it (below). With no route in the records it says so rather than inventing one.
- **Solutions stay protected** (`src/protect.ts`), whatever a player's allowance or any future plan: never while a hole is open; today's Daily until the next Daily; the Weekly Challenge, The 6° Tour and the monthly official editions until the week, championship or edition closes; permanent official courses and player-made courses (their leaderboards never close) always. A pairing in any of those is protected in every mode, so typing it as a Quick Play pair doesn't get round it. In rooms with friends, only once the hole has closed for everyone; on a course, only once the round is finished.
- **Fuzzy search:** the movie and actor boxes suggest from the game's own lists as you type: exact matches first, then prefixes, word starts and close spellings under a gold "Did you mean?" header, with release years on films. A suggestion is used only when tapped, and a close spelling is never accepted as a connection on its own: the server still checks the exact film. Film titles and years (never casts) come with `/api/meta`; `POST /api/check-route` checks a route's connections (rate limited, nothing stored).

### Weekly reveals and Perfect Connections

- **Reveals:** 1 a week for guests, 5 for registered players, set in one place (`REVEALS` in `src/engine/config.ts`, ready for higher tiers later; no plans or payments exist). They reset at the Weekly Challenge boundary (Monday 00:00 UTC, worked out on the server and shown in the player's own time zone with a live countdown). Unused reveals don't carry forward.
- **Flow:** "Reveal shortest route" (eye icon), the allowance as film-strip frames ("3 of 5 weekly reveals remaining"), the next reset, then a confirmation ("This will use 1 of your remaining 3 weekly reveals"). The server checks protection first, then finds the route (none known: nothing used), then uses the allowance and returns the route. A revealed pairing (either way round) stays free to view in any game, on any device. Protected routes show a lock and when they become eligible; nothing is used. With none left: "Weekly reveal limit reached" with the reset time, and for guests a quiet invitation to create a free account.
- **Counting:** registered players on the server (`solution_reveals`, across devices); guests against the device on the server, or in the browser when accounts are off. A per-player database lock means repeated or simultaneous requests never use more than one reveal per pairing or go past the allowance. A guest's reveals this week count towards the account once the device is linked, so signing up adds nothing extra. The system started without retrospective deductions.
- **Perfect Connections:** a completed, fully verified route as short as the shortest known route earns "Perfect Connection!" (a champagne-gold badge), separate from golf scoring. Career figures (total, percentage of eligible holes, longest streak) are on the profile; trophies at 10, 50, 100, 500 and 1,000. Each pairing counts once, on its first eligible result (so replays, including after a reveal, can't farm them), and unverifiable results are left out. For accounts, the server records them from the game room (`perfect_holes`); guests keep them on the device.
- **Endpoints:** `GET /api/reveals` (allowance, used, reset time, server clock) and `POST /api/reveal` (room, player, token, hole). The room's WebSocket only says whether a hole's route may be revealed, never the route.

### Honesty about pars and links

Par is an estimate from the actors' familiarity tiers and the fixed course make-up. It is not a computed shortest path. Links are checked by the players, not by the app, which is why results say "Routes are checked by the players" and offer "Challenge a link".

### Actor photos

`scripts/photo-coverage.mjs` finds, checks and stores a photo for every actor without an approved one. It is run by hand, is resumable, skips actors that already have a photo, uses only free Wikimedia pages (no API keys) and adds nothing at runtime.

```
NODE_USE_ENV_PROXY=1 node scripts/photo-coverage.mjs           # source missing photos
node scripts/photo-coverage.mjs --report                       # coverage report only
NODE_USE_ENV_PROXY=1 node scripts/photo-coverage.mjs --retry   # also retry earlier failures
```

- **Coverage:** every actor in play has a photo (1,468). The 77 actors for whom no freely licensed photo exists were removed from `data/actors.csv` and are listed in `data/retired-actors.json`. Players can still use them in between, as any actor; they are just never a start or target, and aren't suggested. Daily Challenges up to #22 were picked with them in the list, so `dailyPool()` puts them back for those numbers only and past challenges stay the same.
- **Adding actors:** add them to `data/actors.csv` only once they have a photo, then run the script; an actor without one shows initials until then.
- **Candidates, in order:** a manual choice in `data/photo-overrides.json` (used alone when set), every image on the actor's Wikidata item, photos in the actor's own Commons category, then a Commons search for their full name.
- **A photo is used only if:** its licence is CC BY, CC BY-SA, CC0 or public domain (never non-free, non-commercial, no-derivatives, GFDL-only or tagged for deletion); it isn't credited to a stock agency; a CC file names its author; it is tied to the actor (their Wikidata image; a file in their Commons category that names them in full and isn't a group photo, poster, signature, grave, star, statue and so on; or a search result whose Commons "depicts" is their Wikidata item); no other actor uses it; and it is at least 160 px on its short side.
- **Storage:** Commons' standard 330 px thumbnail (960 px for panoramas), cropped square around the face to 160×160 WebP by `scripts/face-crop.py`. It uses local OpenCV face detection only (no AI service): `pip install opencv-python-headless==4.10.0.84`. Any photo the actor isn't named in, or whose title mentions a plaque, star or tribute, must show exactly one clear face.
- **Report:** total actors, photos, coverage, sources and the remaining gaps with reasons, in `data/photo-report.json`. Failures are remembered in `data/photo-attempts.json` so reruns skip them.
- **Exceptions:** resolve a gap or a wrong photo in `data/photo-overrides.json`, then run the script again with `--retry --only "Name"`. Use `{"file": "File:…"}` for a chosen Commons file (still checked for licence, author and size), adding `"qid"` for an actor missing from Wikidata and `"crop": "top"` or `"center"` when face detection picks the wrong spot. Use `{"skip": "reason"}` to keep initials. Remove a wrong photo's entry from `credits.json` first.
- **Review:** every photo was checked by eye on contact sheets. Re-check new ones the same way.

## How it works

```
Phone / browser ──HTTPS──▶ Worker (src/index.ts) ──▶ web app (public/, bundled in)
       │                        │
       └──────WebSocket─────────┴──▶ GameRoom Durable Object (src/room.ts)
                                       one per room code; owns all game state
                                       ├─ game engine (src/engine/*): pure rules
                                       ├─▶ CourseBook Durable Object: one per published course
                                       └─▶ ConnectionAtlas Durable Object: the connection database
```

- **Worker:** serves the single-page app and a small JSON API (`/api/...`). It creates rooms and passes WebSocket connections to the right room.
  - The files in `public/` are bundled into the Worker at build time (`scripts/embed-static.mjs`) rather than uploaded as Workers Static Assets.
  - Actor photos are the exception: at 7.6 MB they are served as Workers Static Assets from `assets/` (free, outside the Worker bundle), so `wrangler.jsonc` has both `"build"` and `"assets"`.
  - To move to Static Assets later, replace `"build"` in `wrangler.jsonc` with an `"assets"` block (`directory: "./public"`, `not_found_handling: "single-page-application"`, `run_worker_first: ["/api/*"]`), and call `env.ASSETS.fetch(req)` in place of `serveStatic`.
- **GameRoom Durable Object:** one instance per room. It holds the authoritative game state in Durable Object storage, keeps every player's WebSocket, runs the hole timer with an alarm, and sends each player a view filtered for them. It uses the WebSocket Hibernation API, so a quiet room uses no memory or compute while connections stay open.
- **Game engine (`src/engine/`):** the rules as plain TypeScript functions with no Cloudflare code, so every rule is unit-tested.
- **Limiter Durable Object:** basic per-IP rate limiting for creating rooms, joining and connecting.
- **Front end (`public/`):** plain HTML, CSS and JavaScript, with no framework and no build step. It renders whatever state the server sends.

- **ConnectionAtlas Durable Object (`src/atlas.ts`):** the connection database, in one SQLite-backed Durable Object.

**Why a Durable Object rather than D1 for the connection database:** both are SQLite on the free plan. One Durable Object gives the same SQL, indexes and transactions, plus two things D1 doesn't: writes are serialised (so a retried submission can never be counted twice) and the actor–movie graph stays cached in memory between requests, so shortest-route searches don't re-read the database. Rooms already talk to Durable Objects, so there is no new service or credential. The trade-off is throughput: one object handles on the order of hundreds of requests a second, far beyond current play. The store (`src/engine/atlas.ts`) only needs a SQLite connection, so moving it to D1 later is a contained change if that ever becomes the bottleneck. No specialist graph database is needed at this size.

**Cost:** everything here, including SQLite-backed Durable Objects, is in the Workers free plan. The free plan allows 100,000 requests a day, and WebSocket messages count 20 to 1 against Durable Object requests. No paid services are enabled.

## Project layout

| Path | What it is |
|---|---|
| `data/actors.csv` | The actor list: `name,tier,era`. Edit it in any spreadsheet app. |
| `src/engine/config.ts` | **Game rules:** penalties, link limit, timer options, course pars, tier weights per par, difficulty. |
| `src/engine/course.ts` | Random course generation (controlled randomisation). |
| `src/engine/route.ts` | Route checking and scoring. |
| `src/engine/game.ts` | The game state machine: lobby → playing → reveal → finished; Quick Duel turns. |
| `src/engine/match.ts` | Match play scoring: points, up/down, dormie, decided and halved matches. |
| `src/engine/categories.ts` | Actor categories and the 40-actor minimum. |
| `data/actor-categories.json`, `scripts/` | Category data; the Wikidata, category and photo coverage scripts. |
| `data/photo-*.json` | Photo overrides, remembered attempts and the coverage report. |
| `assets/img/actors/` | Actor photos and `credits.json`, served as static assets. |
| `src/room.ts` | GameRoom Durable Object: storage, WebSockets, timer, cleanup. Course attempt rooms report each hole to their course. |
| `src/engine/courses.ts` | Course Challenge rules: generated and custom courses, checks, leaderboard. |
| `src/coursebook.ts` | CourseBook Durable Object: one per course, holding the fixed definition and every attempt, separate from game rooms. |
| `src/engine/atlas.ts` | The connection database: schema, normalised identities, recording routes, credit statuses, records, disputes, review, aliases, player summaries, insights. |
| `src/engine/normalize.ts` | Actor and movie keys, aliases, the bidirectional pair key. |
| `src/engine/graph.ts` | The actor–movie graph and bidirectional breadth-first search. |
| `src/engine/contrib.ts` | What a room sends to the database when a hole closes, and what it keeps of the answer. |
| `src/atlas.ts` | ConnectionAtlas Durable Object around the store. |
| `src/index.ts` | Worker: API routes. |
| `src/static.ts`, `scripts/embed-static.mjs` | Serve the web app from files bundled into the Worker (rebuilt automatically on `dev` and `deploy`). |
| `public/app.js` | Router: which screen each URL shows. |
| `public/js/core.js` | Shared helpers: storage, settings, sound, score names, modals, header, icons, avatars, route rows, celebrations, and actor photos with their credits. |
| `public/js/icons.js` | The Lucide icons used (ISC licence), as inline SVG. |
| `public/js/scorecard.js` | The portrait scorecard and the golf score marks. |
| `public/js/conn.js` | Room connection: WebSocket, reconnect, session. |
| `public/js/builder.js` | The route builder. |
| `public/js/room.js` | In-room screens: lobby, play, waiting, results, scorecard, final, daily result. |
| `public/js/courses.js` | Play with Friends choice, Course Challenge, My courses, generate and custom builder, course page and leaderboard. |
| `public/js/home.js` | Home, Continue a game, Solo Round setup, Play with Friends, join screens, Daily Challenge, stats. |
| `public/js/onboarding.js` | The six-slide carousel. |
| `public/js/stats.js` | Local stats, daily streaks, share text, badges. |
| `public/styles.css`, `public/index.html` | Look and page shell. |
| `test/engine.test.ts` | Unit tests for the rules. |
| `test/atlas.test.ts`, `test/contrib.test.ts` | Unit tests for the connection database (against an in-memory SQLite) and for what rooms send it. |
| `test/duel.test.ts`, `test/match.test.ts` | Unit tests for Quick Duel turns and match play. |
| `test/e2e.mjs` | Browser test: several independent players play full games. |
| `wrangler.jsonc` | Cloudflare configuration. |

## Running it locally

Requires Node.js 20 or later.

```bash
npm install
npm run dev          # http://localhost:8787 (open several browser windows to play multiplayer)
npm test             # rule tests
npm run typecheck
npm run test:e2e     # with `npm run dev` running; uses Playwright
```

`BASE=https://your-site npm run test:e2e` runs the same browser test against the deployed site. `QUICK=1` skips the slow checks (18 holes, the 30-second timer, the one-minute away-player skip and the host handover). `ONLY=daily,layouts` runs chosen suites. `SHOTS=dir` saves screenshots.

## Deploying

Cloudflare Workers Builds deploys automatically on every push to `claude/cinelinks-mvp` (connected in the dashboard: Worker, Settings, Builds; deploy command `npx wrangler deploy`). This is the normal route: Static Assets uploads need a short-lived upload token, which a credential-injecting proxy (as in cloud coding sessions) overwrites.

To deploy by hand from a machine without such a proxy:

```bash
npx wrangler login     # or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID
npm run deploy
```

This publishes to `https://cinelinks.<your-subdomain>.workers.dev`; this account's subdomain is `cinelinks`. To use your own domain, add a custom domain in `wrangler.jsonc` (`"routes": [{ "pattern": "play.example.com", "custom_domain": true }]`). The domain must be on the Cloudflare account.

The API token needs these account permissions: Workers Scripts Edit (which covers Durable Objects), plus Account Settings Read.

## Making changes

- **Tune the rules:** edit `src/engine/config.ts`, for example `incompletePenalty`, `maxConnections`, `timerOptions`, `DIFFICULTY_MIX` (the percentage of each tier and era per difficulty) or `PAR_TIER_NUDGE`. Then run `npm test` and `npm run deploy`.
- **Edit the actors:** change `data/actors.csv`.
  - Tier A = household names, B = widely recognised, C = known to film fans, D = character actors and deep cuts.
  - Era is `classic`, `eighties-nineties` or `modern`.
  - Duplicate or malformed rows are skipped, and the unit test fails if any exist.
- **Add a game mode:**
  1. Add the mode to `Mode` and `COURSE_PARS` in `config.ts`, and to `sanitizeSettings` in `game.ts`.
  2. Add a button label in `MODE_LABEL` in `public/js/core.js`.
  3. Modes with different flow (like match play in `match.ts`) belong as scoring functions or phases in the engine, where they can be unit-tested.
- **Refresh categories or photos:** `NODE_USE_ENV_PROXY=1 node scripts/wikidata-actors.mjs` (resumes; new actors only), then `node scripts/build-categories.mjs`. New actors get photos with `scripts/photo-coverage.mjs` (see [Actor photos](#actor-photos)).
- **Change the look:** colours and fonts are CSS variables at the top of `public/styles.css`.
  - The palette comes from the logo: black, mint `#70CC98`, metallic gold `#E3BD6B` (a gradient from `#F5DC9C` to `#B88A3C`) and white.
  - The font is Outfit (SIL Open Font License), self-hosted in `public/fonts/`.
  - The images in `public/img/` were made from the original logo: a transparent full logo, the symbol alone, app icons and a social sharing image.
- **Change the state players see:** `viewFor()` in `game.ts` is the only place state is filtered per player. Anything secret must stay out of it until its reveal.

## Security

- **Guest seats:** each player gets a random ID and a secret token, stored only on their device. Without the token, a WebSocket can't connect to that seat.
- **Server-only rules:** every rule is enforced on the server. Host-only actions, submission locking, route limits, input lengths and message sizes are all checked there.
- **Rate limiting:** per connection (a token bucket for messages) and per IP (for creating rooms, joining and connecting).
- **Browser hardening:** a strict Content Security Policy with no inline scripts or styles and no third-party requests.
- **No secrets:** the app has no API keys. Deploy credentials live in Wrangler's environment, never in this repository.
- **Pseudonymous players:** the device's private key is sent only as a header and stored only as a SHA-256 hash. Other players never receive it. No names, emails or IP addresses go into the connection database.
- **Maintenance API:** `/api/admin/insights` (figures for par calibration: hardest pairs, completion and give-up rates, timed against untimed averages, most-used films and intermediaries, best-connected actors), `/api/admin/review` (mark a credit verified, rejected or neither) and `/api/admin/alias` (point a misspelling at an actor or movie). It is switched off unless you set a secret with `npx wrangler secret put ADMIN_TOKEN`, and then needs `Authorization: Bearer <token>`.

## Roadmap

- **Movie database (later):** a licensed movie and cast database (for example TMDB, which needs an API key kept server-side and attribution, or a commercial licence). The app is built so it stays optional:
  - **Headshots:** photos come from Wikimedia Commons (see [Actor photos](#actor-photos)); `actorPhoto(name)` in `public/js/core.js` is the single place to change if they ever come from elsewhere.
  - **Verified links:** a movie database can set credits to *verified* or *rejected* through the same review path the maintenance API uses; records and shortest routes then update by themselves. Imported cast lists can be added as credits.
  - **Evidence-based pars:** the outcomes table already holds completion rates, give-up rates and average strokes per pairing (timed and untimed). Pars stay as they are (mostly 6, others 4 to 7) until there is enough data, and never change for rounds, courses or daily challenges already played.
  - **Film autocomplete:** the actor autocomplete uses a `<datalist>`, and the same pattern would work for movies.
- **More modes:** themed courses, match play for courses, profiles and rankings (with D1).

See `docs/PLAN.md` for the decisions made while building Phase 1.

## Player accounts

Optional accounts (Supabase) keep progress across devices, and guests play as
before. Setup, data ownership, security and tests: [docs/accounts.md](docs/accounts.md).

## The 6° Tour

A year-round programme of timed, limited-time championships. There are three categories (Majors, Annual Championships and Special Events), each with its own page, annual Tour points, the four Majors and the Grand Slam. Each player gets one ranked round per length, and replays are unranked. The calendar, courses and audit are generated by `npm run tour:build` from `data/tour-calendar.json`. An hourly Cron Trigger settles results, awards trophies and sends notifications. See [docs/tour.md](docs/tour.md), including how to replace a Special Event.

## Sharing, official courses and profile

- **Share sheet** (`public/js/share.js`): native share, copy link, copy text and save image. Result cards are drawn on the device (canvas) from local files only, with photo credits on the card. Shares never include routes.
- **Links**: `/q?s=&t=&p=&d=&tm=` replays a Quick Play challenge exactly (validated against the actor list; an included score is shown as the sender's own, unverified). `/daily/N` opens that day's Daily (past days are practice only; future days are refused, never redirected). Course links stay `/c/CODE`; invite links stay `/join/CODE`.
- **Link previews**: the Worker writes `og:title`/`og:description` per link, using only real actor names and official course data.
- **Official courses**: `data/official-courses.json`, generated once and frozen by `npx vite-node scripts/build-official-courses.ts`. Each is stored in its own CourseBook on first use, and listed in Explore apart from community courses. Their names follow golf-course conventions (Hollywood Hills, English Links…) so they read as permanent courses, unlike the Tour's limited-time championships; renaming one keeps its code, holes, results and records.
- **My Profile** (`/profile`, also `/stats`): nickname, avatar, XP rank, form, stats, records and trophies, all in localStorage as a versioned `profile` object, ready to move to an account later.
- **Counters**: `POST /api/event` counts link opens, starts and finishes from shared links and official course plays per day, with no ids or personal data (CourseDirectory SQLite, 90 days). Read with `GET /api/admin/events` (ADMIN_TOKEN).
