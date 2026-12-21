# CineLinks

**Live:** https://cinelinks.cinelinks.workers.dev

Movie trivia meets golf. Players link a starting actor to a target actor through films they appeared in; every link is a stroke, and the lowest total wins. CineLinks runs in a mobile browser: no app download or account is needed. It works for solo play or online multiplayer across separate devices.

This is the **Phase 1 playable multiplayer prototype** from the development brief. It's "Classic mode": players type their own films and co-stars, and the group checks them. No AI and no movie database are used.

## What's in Phase 1

- **Game modes:** 9 holes (par 50) and 18 holes (par 100), or Quick Play, solo or multiplayer.
- **Quick Play:** one link challenge at a time. The host rolls two random actors, or types their own start and target actors (with a 🎲 button to roll either one, and a par of 4 to 7) to challenge friends. After each challenge's results the host sets the next one or ends the session; the final screen lists every challenge.
- **Continuous journey:** each hole's target is the next hole's start. Future targets stay on the server until their hole begins.
- **Route builder:** each hole opens with boxes laid out for par (a par 6 hole shows 6 links). Each link has an "Add movie" box and an "Add actor" box; the last link always leads to the target.
  - Every link has its own **✕ Delete** button, and **+ Add a link** adds more, up to 10.
  - If a player types the target's name into an earlier link, a **"You've reached … finish here"** button trims the unused links.
  - Actor boxes autocomplete from the dataset, but any name can be typed.
- **Golf scoring:** par 4 to 7 holes in a shuffled order, with golf terms from hole-in-one to double bogey and beyond. Incomplete holes get an 11-stroke penalty, and routes are capped at 10 links (both configurable).
- **Curated dataset:** about 1,500 actors in four familiarity tiers and three eras. Difficulty sets the mix: **Easy** draws well-known, mostly recent stars (tiers A–B, no classic era); **Medium** adds some older films and a few lesser-known names; **Hard** mixes in classic-era stars and deeper cuts but stays about three-quarters mainstream. Within that, par-4 holes lean towards household names and par-7 holes towards deeper cuts.
- **Multiplayer rooms:**
  - Joining: a 5-character room code, an invite link and a QR code. Guests just type a name.
  - Lobby: everyone sees who has joined, and the host picks the mode, timer and difficulty.
  - Playing: players see who has submitted, but routes stay hidden until the hole closes.
  - Reveal: all routes are shown, with disputes, host rulings and score corrections.
  - In golf mode, a paper-style golf scorecard after every hole (birdies circled, bogeys boxed, front/back nine with OUT/IN/TOT), a leaderboard, final results with stats, and "play another round".
  - Every link has a "🎯 Target is in this movie too" button once its movie is typed: it ends the route there (and is highlighted if the co-star typed is the target).
  - The stroke counter ticks up, with a small pop and a row of dots, as each link is filled in.
- **Shared timers** (30 s to 5 min, or untimed), enforced by the server. A completed route is saved on the server as soon as it's finished. When time runs out, the best saved route is submitted automatically.
- **Host controls:** start, settings, end a stuck hole, remove a player, hand over host. If the host disconnects for 30 seconds, any player can take over as host.
- **Reliability:**
  - Refreshing the page or losing signal reconnects you to the same seat with the same state. A half-built route is kept on the device.
  - Abandoned rooms are deleted after 6 hours without activity.
- **Security:** see [Security](#security).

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
| `src/room.ts` | GameRoom Durable Object: storage, WebSockets, timer, cleanup. |
| `src/index.ts` | Worker: API routes. |
| `src/static.ts`, `scripts/embed-static.mjs` | Serve the web app from files bundled into the Worker (rebuilt automatically on `dev` and `deploy`). |
| `public/` | The web app (`app.js`, `styles.css`, `index.html`). |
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

`BASE=https://your-site npm run test:e2e` runs the same browser test against the deployed site. `QUICK=1` skips the two slow checks (the 30-second timer and the host handover).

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
  2. Add a button label in `MODE_LABEL` in `public/app.js`.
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

- **Phase 2, movie intelligence:** a licensed movie and cast database (for example TMDB, which needs an API key and attribution, or a commercial licence), giving verified links, autocomplete for films, shortest-route calculation with bidirectional BFS, posters and photos.
  - The engine already keeps routes as `{movie, actor}` steps, so a verified mode can check each step without changing the game flow.
  - The answer to show after a hole would be the shortest route found by BFS, kept separate from par.
- **Phase 3:** daily challenge, match play, themed and custom courses, profiles and rankings (with D1).

See `docs/PLAN.md` for the decisions made while building Phase 1.
