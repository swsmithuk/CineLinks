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
   - Site URL: `https://cinelinks.cinelinks.workers.dev`
   - Redirect URLs: add `https://cinelinks.cinelinks.workers.dev/auth/callback`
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

## Designed, not yet created

These tables come with the features that need them:

- `leagues`, `league_members`, `seasons`
- `handicaps` (derived from verified 9/18-hole rounds)
- `tournaments`, `entitlements` (premium)

Leaderboard functions already exist for Daily and courses (`daily_leaderboard`,
`course_leaderboard`). They use verified results and public profiles only,
handle ties and are paginated. The UI for them is the next batch.
