# CineLinks

**Live:** https://cinelinks.cinelinks.workers.dev

Movie trivia meets golf. Players link a starting actor to a target actor through films they appeared in; every link is a stroke, and the lowest total wins. CineLinks runs in a mobile browser: no app download or account is needed. It works for solo play or online multiplayer across separate devices.

It's "Classic mode": players type their own films and co-stars, and the group checks them. No AI and no movie database are used, and nothing in the app claims a link or a par has been verified.

## What's in it

- **Home:** a How to play card, the Daily Challenge card, and a 2×2 grid of modes (Quick Play, Golf Mode, Play with Friends, Join a Game). Solo play never asks for a name. Join a Game takes a 5-character room code or a 6-character course code.
- **Continue a game:** shown on Home with a count when games are in progress. The list (most recent first) shows mode, solo or players and room code, progress, score and when it was last played, with Continue and Delete (solo, after a confirmation) or Leave (multiplayer: only forgets this device's seat; the game carries on for the others).
- **Navigation:** every screen has a Home button in the same place. Leaving mid-hole asks first, keeps the progress, and explains that a timer keeps running and that a multiplayer game carries on.
- **Look:** warm charcoal with a hint of green, green buttons for every main action, and champagne gold kept for the brand, targets, par, trophies and achievements. Scrollbars are hidden everywhere (scrolling still works by touch, wheel and keyboard). Icons are [Lucide](https://lucide.dev) line icons (ISC licence), inlined as SVG so no third-party request is made.
- **Onboarding:** a six-slide swipeable carousel. Each demo is built from the real game components (progress bar, numbered route rows, Add actor / Hit target, scorecard) and animates the actual flow. It is shown once to first-time players and is always available from "How to play".
- **Quick Play:** one tap starts a random challenge with sensible defaults (medium, untimed). After each result: next challenge, or finish.
- **Golf Mode:** solo 9 holes (par 50) or 18 holes (par 100) with difficulty and an optional timer. Each hole starts at the last hole's target.
- **Play with Friends** offers two experiences:
  - **Live Round:** everyone plays the same hole at the same time (Quick Play, 9 or 18 holes). Timed rounds share one server timer and close when everyone has submitted or time runs out. Untimed rounds wait until every player has submitted, given up or been removed or skipped by the host (the host's "End hole"). Routes and scores are revealed together, and the host moves on after everyone has looked.
  - **Course Challenge:** see below.
- **Live Round details:**
  - Joining: room code (tap to copy), invite link, share sheet, QR code.
  - Lobby: players appear live; the host's settings are shown to everyone.
  - Quick Play rooms: the host rolls random actors or types custom ones (🎲 for either) and picks a par.
- **Course Challenge (play at different times):**
  - A course is a saved, fixed list of holes (actors, pars, order, timer). Generate a random 9 or 18-hole course (every actor chosen when it's created, usual par mix, each hole starting at the last target), or build a custom one: name, description, 9/18 holes, starting actor, a target and par per hole, timer, dice per actor, "Randomise the rest", a live total par, a preview, and checks that no hole starts and ends with the same actor. Drafts are kept on the device until published.
  - Published courses never change. The creator can "Edit as new version", which publishes a new course and leaves the original and its results alone, and can archive a course (no new rounds; results kept).
  - Each course has a 6-character code and a link (shared with the device's share sheet). The invitation shows the name, creator, holes, par, settings and number of finished rounds, never the actors.
  - Each attempt is played in its own solo room; every closed hole is reported to the course, so attempts can be resumed (for 30 days) from the course page or Continue a game.
  - Leaderboard: rank, name, strokes, to-par and date; equal strokes share a rank; creator and leader marked; rounds still in progress shown with holes completed. A device's first attempt is the ranked one; later attempts are listed as practice.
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
- **Settings:** sound on/off and reduced animations (also follows the system setting).
- **Difficulty:** Easy, Medium or Hard sets the percentage mix of familiarity tiers and eras (`DIFFICULTY_MIX`) for every actor the game picks.
- **Reliability:** abandoned rooms are deleted after 6 hours without activity.
- **Security:** see [Security](#security).

### Honesty about pars and links

Par is an estimate from the actors' familiarity tiers and the fixed course make-up. It is not a computed shortest path. Links are checked by the players, not by the app, which is why results say "Routes are checked by the players" and offer "Challenge a link".

## How it works

```
Phone / browser ──HTTPS──▶ Worker (src/index.ts) ──▶ web app (public/, bundled in)
       │                        │
       └──────WebSocket─────────┴──▶ GameRoom Durable Object (src/room.ts)
                                       one per room code; owns all game state
                                       └─ game engine (src/engine/*): pure rules
```

- **Worker:** serves the single-page app and a small JSON API (`/api/...`). It creates rooms and passes WebSocket connections to the right room.
  - The files in `public/` are bundled into the Worker at build time (`scripts/embed-static.mjs`) rather than uploaded as Workers Static Assets.
  - This was needed so the app could be deployed from a cloud session whose network proxy rewrites the asset-upload credentials. For a 120 KB app it makes no practical difference.
  - To move to Static Assets later, replace `"build"` in `wrangler.jsonc` with an `"assets"` block (`directory: "./public"`, `not_found_handling: "single-page-application"`, `run_worker_first: ["/api/*"]`), and call `env.ASSETS.fetch(req)` in place of `serveStatic`.
- **GameRoom Durable Object:** one instance per room. It holds the authoritative game state in Durable Object storage, keeps every player's WebSocket, runs the hole timer with an alarm, and sends each player a view filtered for them. It uses the WebSocket Hibernation API, so a quiet room uses no memory or compute while connections stay open.
- **Game engine (`src/engine/`):** the rules as plain TypeScript functions with no Cloudflare code, so every rule is unit-tested.
- **Limiter Durable Object:** basic per-IP rate limiting for creating rooms, joining and connecting.
- **Front end (`public/`):** plain HTML, CSS and JavaScript, with no framework and no build step. It renders whatever state the server sends.

**Why no D1 database yet:** Phase 1 has no accounts, saved history or rankings. Each room's state lives in its own Durable Object, which is simpler and stays within the free plan. Add D1 in Phase 3 for player profiles, personal bests and leaderboards that outlive a game.

**Cost:** everything here, including SQLite-backed Durable Objects, is in the Workers free plan. The free plan allows 100,000 requests a day, and WebSocket messages count 20 to 1 against Durable Object requests. No paid services are enabled.

## Project layout

| Path | What it is |
|---|---|
| `data/actors.csv` | The actor list: `name,tier,era`. Edit it in any spreadsheet app. |
| `src/engine/config.ts` | **Game rules:** penalties, link limit, timer options, course pars, tier weights per par, difficulty. |
| `src/engine/course.ts` | Random course generation (controlled randomisation). |
| `src/engine/route.ts` | Route checking and scoring. |
| `src/engine/game.ts` | The game state machine: lobby → playing → reveal → finished. |
| `src/room.ts` | GameRoom Durable Object: storage, WebSockets, timer, cleanup. Course attempt rooms report each hole to their course. |
| `src/engine/courses.ts` | Course Challenge rules: generated and custom courses, checks, leaderboard. |
| `src/coursebook.ts` | CourseBook Durable Object: one per course, holding the fixed definition and every attempt, separate from game rooms. |
| `src/index.ts` | Worker: API routes. |
| `src/static.ts`, `scripts/embed-static.mjs` | Serve the web app from files bundled into the Worker (rebuilt automatically on `dev` and `deploy`). |
| `public/app.js` | Router: which screen each URL shows. |
| `public/js/core.js` | Shared helpers: storage, settings, sound, score names, modals, header, icons, avatars, route rows, celebrations, and the `actorImage()` hook. |
| `public/js/icons.js` | The Lucide icons used (ISC licence), as inline SVG. |
| `public/js/scorecard.js` | The portrait scorecard and the golf score marks. |
| `public/js/conn.js` | Room connection: WebSocket, reconnect, session. |
| `public/js/builder.js` | The route builder. |
| `public/js/room.js` | In-room screens: lobby, play, waiting, results, scorecard, final, daily result. |
| `public/js/courses.js` | Play with Friends choice, Course Challenge, My courses, generate and custom builder, course page and leaderboard. |
| `public/js/home.js` | Home, Continue a game, Golf Mode setup, Play with Friends, join screens, Daily Challenge, stats. |
| `public/js/onboarding.js` | The six-slide carousel. |
| `public/js/stats.js` | Local stats, daily streaks, share text, badges. |
| `public/styles.css`, `public/index.html` | Look and page shell. |
| `test/engine.test.ts` | Unit tests for the rules. |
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
  3. Modes with different flow (Match Play, Speed Golf) belong as new phases or scoring functions in `game.ts`, where they can be unit-tested.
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

## Roadmap

- **Movie database (later):** a licensed movie and cast database (for example TMDB, which needs an API key kept server-side and attribution, or a commercial licence). The app is built so it stays optional:
  - **Headshots:** `actorImage(name)` in `public/js/core.js` returns `null` today, so every actor gets a monogram avatar. Return a licensed image URL there (and add its host to the CSP `img-src`) and pictures appear everywhere, falling back to monograms.
  - **Verified links:** routes are stored as `{movie, actor}` steps, so a server-side check can mark each step valid, unknown or wrong, alongside player challenges.
  - **Verified pars:** a shortest route by bidirectional BFS could be shown after a hole, kept separate from par until it's trusted.
  - **Film autocomplete:** the actor autocomplete uses a `<datalist>`, and the same pattern would work for movies.
- **More modes:** match play, themed and custom courses, profiles and rankings (with D1).

See `docs/PLAN.md` for the decisions made while building Phase 1.
