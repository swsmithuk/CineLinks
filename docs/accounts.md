# Player accounts (Supabase)

Accounts are optional. Guests play exactly as before; nothing needs an account,
and shared links work for everyone. Accounts stay **off** until the Worker
secret below is set.

## Which system holds what

| Data | Authoritative store | Notes |
| --- | --- | --- |
| Game rooms, live play, multiplayer, timers | Cloudflare `GameRoom` Durable Objects | Expire after about 6 hours |
| Courses, course attempts and leaderboards | Cloudflare `CourseBook` / `CourseDirectory` | Shared links, Explore |
| Connection database, records | Cloudflare `ConnectionAtlas` | Device-hash records |
| Actor photos and app files | Cloudflare static assets | |
| Guest progress (stats, Daily, trophies, My Courses) | The device (localStorage) | Unchanged for guests |
| Accounts, profiles, verified history, XP, trophies, streaks, saved courses | Supabase (Postgres) | Signed-in players |

Results reach Supabase only through the Worker. It reads each result from the
game room (player id and token) and never from the browser. Each result has a
unique attempt key, so recording it twice changes nothing. XP and trophies are
worked out in the database (`record_game`), once per game.

Guest progress can be brought into an account once per device (`import_local`).
The database recomputes it from bounded counters and caps it at 10,000 XP.
Imported results are labelled `imported` and never appear on leaderboards.

Every table has row-level security. Players can read only their own rows, and
can change only their profile fields (username, display name, avatar, country,
privacy) and their saved courses. XP, results and trophies can be written only
with the secret key, which only the Worker holds. Public profiles never include
e-mail.

## Setup (once)

1. **Run the migration.** In Supabase, open **SQL Editor → New query**. Paste
   the whole of each file in `supabase/migrations/` in date order and click
   **Run**, one file at a time. Each can safely be run again.
   `20261223100000_clubhouse.sql` adds the Clubhouse; it also includes the
   change in `20261222200000`, so that one can be skipped.
2. **Confirm RLS.** Open **Table Editor**. Every table in `public` should show
   *RLS enabled*. Also look at **Advisors → Security Advisor**.
3. **Auth URLs.** Open **Authentication → URL Configuration**:
   - Site URL: `https://sixtothepin.cinelinks.workers.dev`
   - Redirect URLs: `https://sixtothepin.cinelinks.workers.dev/**` and (kept for the old address) `https://cinelinks.cinelinks.workers.dev/**`
4. **E-mail sign-in** is on by default. Supabase's built-in mailer sends only a
   few e-mails an hour, so add your own SMTP (**Authentication → Emails → SMTP
   Settings**) before launch. Many SMTP providers have a free tier.
5. **Google** (optional; the button appears only when `AUTH_PROVIDERS` in
   `wrangler.jsonc` includes `google`; it is empty for now, so only e-mail shows):
   - In Google Cloud Console, open **APIs & Services → Credentials → Create
     credentials → OAuth client ID → Web application**.
   - Authorised redirect URI: `https://mppbzjuodljovejdkbmx.supabase.co/auth/v1/callback`
   - In Supabase, open **Authentication → Sign In / Providers → Google**, paste
     the client ID and secret, and enable it.
   - Then set `"AUTH_PROVIDERS": "google"` in `wrangler.jsonc`.
6. **Apple** (later): enable it in Supabase with an Apple Services ID, then add
   `apple` to `AUTH_PROVIDERS`.
7. **Turn accounts on** by giving the Worker the secret key. In Supabase, open
   **Project Settings → API Keys → Secret keys** and create or copy a secret
   key (`sb_secret_…`). In Cloudflare, open **Workers & Pages → cinelinks →
   Settings → Variables and Secrets → Add**. Choose type **Secret**, name it
   `SUPABASE_SECRET_KEY`, paste the key, and deploy. Never put this key in
   code, GitHub or chat.

Use the runtime **Variables and Secrets** section near the top of Settings, not
the one inside **Builds** (build-time only). `GET /api/meta` shows
`accounts.missing` (names only) if a setting isn't reaching the Worker.

To turn accounts off again, delete that secret. Guest play is unaffected.

## Tests

- `scripts/test-db.sh`: the migration on a local PostgreSQL. It runs the RLS and
  privilege checks with two players and an anonymous visitor, plus scoring,
  de-duplication, import caps and leaderboards (43 checks).
- `npx vitest run`: result records and import cleaning.
- End-to-end against a local stand-in for Supabase (real PostgREST plus a small
  auth mock):

  ```
  PGRST_BIN=/path/to/postgrest test/supabase-local.sh
  npx wrangler dev --port 8788 --var SUPABASE_URL:http://127.0.0.1:54321 \
    --var SUPABASE_PUBLISHABLE_KEY:sb_publishable_test --var SUPABASE_SECRET_KEY:sb_secret_test
  BASE=http://127.0.0.1:8788 ACCOUNTS=1 ONLY=accounts,clubhouse node test/e2e.mjs
  ```

  Add `--var AUTH_PROVIDERS:google` to test the (pretend) Google button. Restart
  `supabase-local.sh` before each run: it starts from an empty database.
- `supabase/tests/social.sql` (run by `scripts/test-db.sh`): friends, blocks,
  reports, privacy, challenges and head to head with three players and a visitor.

## Clubhouse

`/clubhouse` (signed in) holds updates, challenges, friend requests, My Friends,
player search and an invite link. Guests see what an account adds. `/u/<username>`
is a player's public profile.

- **Everything goes through database functions** that act only as the signed-in
  player (`auth.uid()`), so no one can send a request, accept, challenge or read
  as someone else. Tables are readable only by the people in each row.
- **Privacy** (My Profile → Edit): *Let players find me* (search) and *Who can
  see my stats* (everyone / friends / only me). E-mail addresses are never in any
  social result.
- **Blocking** removes any friendship and cancels challenges. Neither player can
  then find, view, request or challenge the other.
- **Reports** go to the `reports` table, which no player can read. Review them in
  Supabase **Table Editor → reports** (only the project's owners can).
- **Challenges** reuse existing games: a live Quick Duel, golf or match-play room
  (the friend is invited when the host's lobby opens), a course, or a Quick Play
  pairing from a result. The result links to the game record when the friend finishes.
- **Head to head** counts only verified game records: shared rooms (matched by
  the room and round) and completed challenges. Each game counts once.
- **Limits:** 30 friend requests an hour, 50 challenges and 10 reports a day.
- **Deleting an account** deletes its friendships, blocks, challenges and
  notifications with it (foreign keys cascade). Reports about others are kept for
  moderation without the reporter's identity.

## Competition (migration 20261224100000_competition.sql)

Run it in the Supabase SQL Editor after the Clubhouse migration. It adds no
paid features and stores nothing new about players except league membership.

- **Leaderboards** (`leaderboard()`): Daily, Weekly, each official course, and
  XP. Scopes: everyone, friends, or a league. Only `verification = 'server'`
  games count (the Worker records them; players cannot write scores).
  Daily and Weekly use each player's first finished round; a course board uses
  each player's first round on that course. Later rounds are practice: they
  show as personal bests on the course page but never move a ranking. Ties
  share a place. Blocked players are left out; private players are counted
  but not named.
- **Weekly Challenge**: course `WEEKxx` for week *n* (week 1 starts Monday
  21 December 2026, 00:00 UTC), opened only when its week starts. Weeks are
  settled when anyone next loads the standings (`cl_settle_weeks()`); everyone
  tied for the best completed score earns the Weekly Champion trophy.
- **Groups** (private leagues grew into these; same `leagues` and
  `league_members` rows, so every league, member and `/l/CODE` link carried
  over; `/g/CODE` and `/groups/:id` are the new names, `/leagues/:id` still
  works). Up to 50 members, 20 groups a player, 10 created. A name and an icon;
  owner, admins (`league_members.role`) and members. Members invite friends
  (`group_invites`) or share the link; admins remove members, optionally
  banning them (`group_bans`), cancel invitations and replace the link
  (`reset_group_link`: the old code stops working). The owner chooses admins;
  an owner who leaves hands over to an admin, or the longest-standing member.
  Dashboard: the existing Daily and Weekly boards scoped to the group
  (`leaderboard(…, 'league:<id>')`, so results appear without separate
  attempts), weekly points (one for each member who finished at or below you),
  group challenges (`group_challenges` / `group_challenge_entries`: a
  practice pair, a course or a live room, the same payload checks as friend
  challenges; each member's first verified result after the challenge fills
  their entry, and the last one completes it and notifies everyone), shared
  results (`group_shares`: the server attaches the player's own verified game;
  score only, never a route), records and an activity feed that follows each
  player's stats privacy and leaves out players you blocked. Everything is
  readable by members only (RLS) and written only through the functions, which
  check membership and admin rights. `report_group` files a private report. No
  messaging or chat.
- **Activity**: friends' trophies, weekly wins, course records and finished
  challenges from the last 30 days. Never routes; players whose stats are
  private don't appear.
- **Seasons and majors** are not built. A season can later be a date range
  over the same `games` rows, and a major a special official course plus a
  weekly-style board.

### Official courses

`data/official-courses.json` is built by `scripts/build-official-courses.ts`.
It holds 12 championships, each with a 9-hole and an 18-hole course, plus 53
Weekly Challenges. Every hole has a route proved by the reference casts in
`data/film-casts.txt`. Par is the shortest proved route plus two strokes (three
on easy courses), from 4 to 7. The eight original codes keep their holes,
records and links. A published course never changes: new holes mean a new
code.

## Refinements (migrations 20261226100000, 20261226110000, 20261226120000)

- **My Courses library** (`saved_courses`, new columns `favourite`, `plays`, `last_played_at`, `from_username`, role `played`).
  - Courses join the library when the player creates one, opens one from a friend (a link, a code, a Clubhouse challenge or a private course), or plays one.
  - Viewing an official or public course doesn't add it.
  - Registered players' libraries sync on sign-in and whenever My Courses opens; guests' stay on the device.
  - Removing a course deletes only the library row.
- **Official Championship leaderboards** rank each player's **best** verified round, one entry per player per course code (`cl_best_counts`, and the course branch of `cl_board_rows`). The course page's own board, in its Durable Object, uses the same rule.
  - Weekly and Daily boards still count the first eligible round.
  - Player-made courses still count the first competitive round.
- **Games in progress** (`active_games`): a registered player's unfinished games, with the seat credentials for each room.
  - Private to the owner (RLS); at most 30 per player.
  - Removed when a game finishes or is abandoned.
  - The game state itself stays on the game server, so a resumed game can't produce a second result.
  - Unfinished connections are autosaved to the room (`progress`, never scored or shown to others).
- **Sign-in links**: confirmation and password-reset links are handled on any page, so they still work if Supabase sends them to the Site URL rather than `/auth/callback`.

## The 6° Tour (migration 20261229100000_tour.sql)

Run it in the Supabase SQL Editor after the earlier migrations. It keeps all existing data. It adds:

- the tables `tour_config`, `tour_events`, `tour_entries`, `tour_results`, `tour_settled`, `tour_seasons`, `tour_season_winners` and `tour_notified`. RLS is on for all of them; players can read only their own entries and results, and only the server writes;
- the `'tour'` board in `leaderboard`;
- `tour_standings`, `tour_me`, `tour_majors` and `tour_history`;
- the server-only functions `tour_sync`, `tour_enter`, `tour_settle` and `tour_tick`;
- four notification kinds;
- Tour data in `export_my_data`.

Rules, points, trophies and scheduling: [docs/tour.md](tour.md).

## Designed, not yet created

These tables come with the features that need them:

- `seasons`
- `handicaps` (derived from verified 9/18-hole rounds)
- `entitlements` (premium)

Leaderboard functions already exist for Daily and courses (`daily_leaderboard`,
`course_leaderboard`). They use verified results and public profiles only,
handle ties and are paginated. The UI for them is the next batch.

## First practice hole

A player's first-ever practice hole draws from a curated pool of 12 household-name pairs (`src/engine/beginner.ts`), each sharing a well-known film (one stroke) with several two-stroke routes, checked against `data/film-casts.txt` in `test/engine.test.ts`. It is untimed at par 5 and never the How to Play example (Tom Hanks to Brad Pitt). The engine uses the pool only for the opening hole of a solo practice: never duels, the Daily, courses, competitive games or the 6° Handicap.

Completion is remembered locally (`fp:done`) and, for signed-in players, on the account (`profiles.first_practice_at`, via `first_practice()` and `mark_first_practice()`, migration `20270111100000_first_practice.sql`). An account with earlier games counts as done. An unfinished first hole resumes from the practice screen while its room is open (six hours).
