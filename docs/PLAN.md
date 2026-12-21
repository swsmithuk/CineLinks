# Phase 1 plan and decisions

## Cloudflare services checked

- **Durable Objects (SQLite-backed):** available on the free plan, and the API token can manage them.
- **Workers scripts and static assets:** available.
- **D1, KV, Queues and Workers Observability:** reachable, but only observability is used (for logs).
- **Not used:** AI, Pages and R2.

## Architecture

The simplest reliable multiplayer setup on Cloudflare is one Worker plus one Durable Object per game room:

- The room's Durable Object is the only authority for that game. All players connect to it over WebSockets, so there are no race conditions between devices.
- Durable Object storage keeps the room's state, so a refresh or reconnect picks up where it left off.
- A single Durable Object alarm runs both the hole timer and idle cleanup.
- Hibernating WebSockets mean idle rooms cost nothing.
- D1 is not needed until there's data that outlives a game: accounts, history, rankings.

## Ambiguities in the brief and how they were resolved

| Question | Decision (changeable) |
|---|---|
| When is a route "complete"? | When its last co-star matches the target. Case, accents and punctuation are ignored, so "Penelope Cruz" matches "Penélope Cruz". |
| Can players join after the game starts? | No, only in the lobby. Existing players can always reconnect. "Play another round" returns to the lobby, so new players can join between rounds. |
| What does "give up" score? | The incomplete penalty (11). If a saved route exists, the app offers to submit that instead. |
| Quick Play sessions | One challenge at a time, set by the host: random, or custom start and target names. Custom names don't have to be in the actor list (it is a challenge between friends); names that are in it are matched to their proper spelling. Actors already used in the session are not rolled again. |
| Disputes | Any player can dispute another's completed route after the reveal. The host can uphold it, reject it (penalty) or set the strokes by hand, before moving on. |
| Host disconnects | The game keeps going. After 30 seconds any player can take over as host. The host can also hand over the role, or remove a player. |
| Disconnected player | Once everyone still connected has finished, a player who has been disconnected for a minute is skipped automatically (best saved route or penalty), driven by the room's alarm. The host can also end the hole at once and remove them. Solo games never auto-close. |
| Difficulty setting | Easy, Medium or Hard. Each has a fixed percentage mix of familiarity tiers and eras (`DIFFICULTY_MIX`) used for every actor the game picks: targets, the opening actor, random challenges and the dice. Par nudges the tier odds within that mix. In Quick Play, a random challenge's par follows it: easy = 4–5, medium = 5–6, hard = 6–7. A custom challenge uses the par the host picks. Course pars always follow the brief's fixed make-up. |
| Par vs. real difficulty | Par is an estimate based on tier and era, as the brief says. No shortest-path calculation is done in Phase 1. |
| Solo play | Uses the same server engine as a one-player room, so there's one code path to maintain and test. The lobby is skipped. |
| Names of scores | 1 stroke = Hole in one; −4 Condor; −3 Albatross; −2 Eagle; −1 Birdie; 0 Par; +1 Bogey; +2 Double bogey; +3 Triple; +4 Quadruple; anything else is "N under/over par". |
| Daily Challenge | Number = days since 1 Dec 2026 (UTC). The pair and par are seeded from that number on the server, so everyone gets the same challenge without storing anything. It's played as a solo room. The first finished attempt on a device is the one recorded; a fresh device could play again, which is acceptable without accounts. |
| Quick Play from home | Solo, no name, medium, untimed. "Play with Friends" covers everything else. |
| Validation wording | The builder never asks "is this correct?" or implies checking. After a movie it offers two equal buttons, Add actor and Hit target, and results say routes are checked by the players. |
| Course identity | There are no accounts. Each device makes a private random key; the server stores only its SHA-256 hash. The device that published a course is its creator (it can archive it and see its holes); a device's first attempt on a course is its ranked one. Clearing the browser's storage starts a new identity. |
| Course storage | One CourseBook Durable Object per course holds the definition and attempts. Attempts are played in ordinary solo GameRooms that carry a copy of the holes and report each closed hole, so rooms and attempts keep independent state while referring to the same course. |
| Course secrecy | The course API never sends holes, scorecards or routes to a device that hasn't finished the course (the creator can see their own holes). The current hole is revealed only as it is played, as in any round. |
| Untimed live rounds | Wait for every active player. The earlier one-minute auto-skip now applies to timed rounds only; in untimed rounds the host ends the hole or removes the player. |
| Leaving a game | Home never ends a game. Progress stays on the device and the server, and the game appears under Continue a game. Leaving a multiplayer game from that list only forgets this device's seat. Lists drop games whose room has gone (checked against the server). |
| Onboarding | Shown automatically on the first visit only (stored on the device); "How to play" opens it any time. |
| Room lifetime | Deleted after 6 hours without any activity. |
| Connection database storage | One SQLite-backed Durable Object (ConnectionAtlas) instead of D1: same SQL, serialised writes for idempotency, an in-memory graph cache, no new service. See README. |
| What counts as a route | Only completed routes that were submitted (or saved and auto-submitted when the hole closed). Give-ups, incomplete holes and unsubmitted drafts are recorded only as outcomes, with no route. A route the host rejects stops counting. |
| Connection vs credit | Records and search use credits (actor in movie), so connections from different games combine. Connections (actor–movie–actor) are also kept, with the original text, for provenance and the "new connection discovered" achievement. |
| Corroboration | Two or more different devices submitting the same credit make it "corroborated". It is never shown as verified. A device counts once per credit. |
| Disputes in the database | A host's rejection adds one dispute per challenger to each credit in the route. A credit is "disputed" once disputes reach half its contributors, so one player can't sink a well-supported credit. |
| Records and timing | Community records are kept separately for timed and untimed rounds; personal bests count any round. The results screen shows the record for the kind of round played. |
| First route | The first route for a pairing earns "First route recorded" rather than "New community record". A later route that beats it is a new record. |
| Where records show | After a hole closes: hole results, daily results, and a per-hole list of shortest known routes on the final screen. In Course Challenge, shortest known routes only unlock after the whole course is finished. |
| Sharing a golf round | Only random solo 9/18-hole golf rounds (not daily, Quick Play or course rounds). The course gets the round's exact holes and settings, and the round is imported as its first ranked result. Sharing twice returns the same course. |
| Drafts | Kept on the device, saved on every change, restored automatically when the builder opens, deleted on publish. Empty drafts are not kept. |
| Home order | Logo, Continue a game, Daily Challenge, the four modes, My Courses, How to play. A new player (who hasn't reached the last tutorial slide or finished a challenge) sees How to play above the modes. |

## Connection database: what happens later

- **Phase 4 (not built):** a movie database (for example TMDB, licensed and attributed, key kept server-side) to verify identities and shared appearances, import cast lists, add headshots and metadata, and calibrate pars from the outcomes table.
- **Manual maintenance today:** set an `ADMIN_TOKEN` secret to enable the review, alias and insights endpoints.

## Dataset

There are about 1,500 actors, each with a familiarity tier (A–D) and an era. Tiers are editorial judgments made for this prototype and should be reviewed after playtesting. Tier D in particular includes character actors and minor roles that may be too obscure.

## Testing done

- **Unit tests (52):** connection database: normalisation, aliases and years, recording and splitting routes, reverse direction, duplicate submissions, refusing routes that miss the target, personal bests and records (timed separately), the daily limit, shortest known routes combining games and shared films, no known route, disputed and rejected credits excluded and records recalculated, one disputer can't sink a corroborated credit, player summaries, outcomes; what rooms send (completed routes only, once each, own records only, key hashes never in views, host rejections passed on). Earlier rules: course make-up and par totals, the hole chain, no repeated actors, tier weighting, difficulty mixes, route checking, every score name, host-only actions, hidden information, player statuses, best saved route, submission locking, timer auto-submit, disputes, removal, host claim, the away-player auto-close (and when it must not happen), daily numbering and determinism, and the full 9-hole flow.
- **Browser test (`test/e2e.mjs`):** independent devices on phone-sized screens, plus a small screen and a desktop.
  - **Onboarding:** Next, swipe, Back, dots, Let's Play, not shown again, reopened from How to play.
  - **Quick Play:** instant start with no name; the Add actor / Hit target bar (order and equal widths), the actor step (focus, tick disabled until typed, Escape, Enter); add, undo, remove, edit and shorten links; finishing by button and by typing the target; never auto-submitting; undoing a target connection; a hole in one and a 4-stroke route; stats and badges; calm mode.
  - **Progress bar:** segments match max(par, strokes), with red over-par segments and a +N tag, on every route built.
  - **Continue a game:** the Home guard mid-hole (Stay keeps you there; timer note), three games listed most recent first, resuming with the half-built route, deleting a solo game after confirming, and leaving a multiplayer game while the room carries on.
  - **Golf:** solo 9 and 18 holes with chained starts, the scorecard opened mid-hole without losing the route, the Front 9 / Back 9 tabs, and the totals checked.
  - **Multiplayer:** joining by link and by code; statuses; hidden routes; reconnecting mid-route; give up; best route highlighted; a challenge and rejection; a late joiner; a disconnected player skipped automatically; removal; final totals; the finished-game join screen; play again.
  - **Quick Play with friends:** custom and random challenges, then ending the session.
  - **Join screens:** not found, solo room, rejoin on the same device.
  - **Course Challenge:** Play with Friends choice; custom builder (dice, chained starts, duplicate check, par changes, randomise the rest, total par, preview, publish); invitation by code with no actors shown; a player leaving after two holes and resuming from the course page; hole-by-hole progress seen by the creator; leaderboard ranks, creator and leader tags; scorecard comparison and routes after finishing; a practice second attempt; archiving; My courses filters and local removal; a generated 18-hole course whose holes the public API never returns.
  - **Daily:** same pair as the API, share text format, countdown, one attempt, streak.
  - **Layout:** 375×420 with the keyboard focused (target, strokes, par, the input and Submit all visible, no sideways scrolling), and desktop.
  - **Slow checks:** a timed solo round where the saved route is auto-submitted, and host handover.
