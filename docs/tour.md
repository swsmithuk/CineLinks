# The 6° Tour

The Tour is a programme of limited-time championships that runs all year. Each championship is timed. Players earn Tour points, trophies and progress towards the four Majors. There are no cash prizes, entry fees, wagering or paid features.

Daily Challenge, Weekly Challenge and Official Courses are unchanged and separate.

## Categories

Colours identify the categories; they aren't part of the names. Mint green is kept for the permanent Official Courses.

| Category | Colour | Points multiplier | 2027 |
|---|---|---|---|
| Major | Champagne gold (one trophy per Major) | ×4 | 4 |
| Annual Championship | Silver | ×2 | 12 |
| Special Event | Muted bronze/copper | ×1 | 8 |

Points already awarded are never recalculated: a change of multiplier applies to championships that close afterwards.

Every championship has a page (`/tour/<id>`, for example `/tour/british-open-2027`), opened from the calendar, the Majors and History. Before it starts the page shows the description, dates, countdown, difficulty, clock and lengths, but no way to play. While live it has entry, the leaderboards and sharing; once completed, the winners, final standings and the player's own results.

**No rehearsal.** No hole repeats a start–target pairing that could be played before it: none from a permanent Official or Weekly course, none from an earlier championship, and the 9- and 18-hole courses of a championship share none. The build enforces this and a unit test checks it.

Every year gets a new edition of each championship, with new codes and new courses. Past editions, results and trophies are kept.

The festive bridge, *The Festive Opener* (21–31 December 2026), opens the Tour before the 2027 season.

## Rules

- **Timed.** Every hole is timed. The standard clock is 120 seconds a hole for every championship from 2027 (The Festive Opener 2026 was set to 90 seconds, an unsupported clock that left its early rounds untimed, and moved to 3 minutes while live, on request). A started championship otherwise keeps its clock. The clock, difficulty and par are shown before entry.
- **How the clock works.** The server holds the clock: a Durable Object alarm with a deadline. Reloading, closing the app or changing device doesn't stop it. A player can resume an unfinished round on any device signed in to the same account.
- **Timeouts.** When the clock runs out, the player's best saved route counts. Without one, the hole takes the incomplete penalty (11 strokes).
- **One ranked round per length.** For each length, the first round a signed-in player starts (9 or 18 holes, while the championship is live) is their only ranked round. To count, it must be:
  - the account's first entry (`tour_enter`, recorded when the round starts), and
  - this device's first round of the course.
- **Replays.** A restart, a second round and a replay after the championship are all unranked.
- **Unfinished rounds.** A round that isn't finished has no score and no position.
- **Guests** can play every championship, unranked, and are invited to create a free account.
- **Ranking.** Stroke play: the lowest total wins, and ties share a place. 9 and 18 holes are separate competitions with separate boards and standings.
- **No scouting.** Live championships are solo only, so there are no live rooms where others could see the holes. Courses are revealed hole by hole, and the calendar never contains actors.
- **Closing.** Results are final when the championship closes, with a 3-hour grace period for rounds still in progress. Times are UTC: a championship starts at 00:00 UTC on its first day and runs until the next one starts.

## Points

Points are configurable in `public.tour_config` (Supabase):

| Position | 1st | 2nd | 3rd | 4th | 5th | 6th–10th | 11th–25th | Other finishers |
|---|---|---|---|---|---|---|---|---|
| Points | 100 | 80 | 65 | 55 | 45 | 30 | 20 | 10 |

The points are multiplied by the category multiplier. Players who share a place get the full points for that place; the next player's place skips accordingly (rank 1, 1, 3).

Points are written once, when a championship is settled (`tour_settle`), so they can't be awarded twice. To change the table for championships that haven't been settled yet:

```sql
update public.tour_config set points = jsonb_set(points, '{other}', '5') where id = 1;
```

Annual standings (9 and 18 holes separately) show points, position, championships entered, wins, Majors won and season progress. They can be filtered to everyone, friends or a group.

## Trophies

All trophies are awarded on the server, in Supabase, and can't be claimed from the app:

- **Tour Debut:** finish a ranked round.
- **Championship Winner.**
- **The four Major trophies:** Academy Masters Champion, Hollywood Champion, British Open Champion and Legends Classic Champion.
- **Grand Slam:** all four Majors in one calendar year.
- **Career Grand Slam:** each of the four Majors, in any years.
- **Season Tour Champion:** top of the annual standings.
- **Group Tour Champion:** top of a group's annual standings, in groups of 3 or more.

The Grand Slam and Career Grand Slam are tracked separately for 9 and 18 holes. A four-Major progress display appears in the Tour (History tab), in My Profile, and on public profiles (public profiles only).

## Social

- Invite friends, and share a result without spoilers: score only, never routes or actors.
- Leaderboards and standings for everyone, friends or a group.
- **Notifications** (all in the in-app inbox; nothing is emailed):
  - a new championship, sent once per edition to players who have entered the Tour in the last 120 days;
  - a Major starting soon, 3 days before, to players active in the last 30 days;
  - winning a championship;
  - a new trophy.
- Players with private profiles don't appear on boards.

## How it works

| Piece | Where |
|---|---|
| Calendar, championships, themes, replacements (the editable source) | `data/tour-calendar.json` |
| Generator and validator | `scripts/build-tour.ts` (`npm run tour:build`) |
| Generated editions and frozen courses | `data/tour.json` |
| Per-theme actor audit | `docs/tour-audit.md` |
| Actor and film facts (CC0, imported once) | `data/tour-metadata.json` (`scripts/tour-metadata.mjs`) |
| Worker: live championship, calendar API, ranked entry, solo-only rule, schedule | `src/tour.ts`, `src/index.ts` |
| Database: entries, results, points, standings, trophies, notifications | `supabase/migrations/20261229100000_tour.sql` |
| Screens | `public/js/tour.js` |

- **Which championship is live** is worked out from the calendar on every request, so there can never be a gap. If the generated editions ever ran out, the latest one would still be offered as an unranked replay. The editions are generated four seasons ahead (2027–2030), and a unit test fails a year before they run out.
- **Scheduling** uses the Worker's hourly Cron Trigger (`17 * * * *`, free). It copies the calendar to Supabase (`tour_sync`, which never changes a championship that has started) and runs `tour_tick`:
  - settles closed championships and seasons;
  - awards trophies;
  - sends the notifications.
- **Recovery.** Every step is idempotent, and settlement also runs whenever standings or history are read. A missed or failed schedule simply catches up later. Nothing needs publishing by hand.
- **Frozen once started.** The build never changes an edition that has started: its courses are kept exactly as published.

### Course generation and validation

Each edition has a 9-hole and an 18-hole course, built from the theme's eligible actors. The rules:

- The **first and last actor of every hole** match the theme. The intermediate links are unrestricted.
- **Holes chain:** each hole starts at the previous hole's target.
- **Par:**
  - Every hole has a proved route within par, at most 5 links.
  - Par is between 4 and 7.
  - Par is set from the shortest known route: shortest + 2, or + 3 on easy courses.
- **No actor** appears twice on a course.
- **Variety:** actors used in the two previous editions are avoided where possible.

Eligibility uses only verified data: the game's film casts, curated actor lists and Wikidata (CC0). No film credits, awards, birthdays or nationalities are invented.

## Replacing a Special Event

Special Events are prepopulated with a validated fallback. To replace one, for example with a topical event:

1. Edit `data/tour-calendar.json` and add an entry to `"replacements"`:

   ```json
   {
     "slot": "2027-06-01",
     "name": "The Summer Spectacular",
     "abbr": "SSP",
     "description": "Blockbusters of the summer.",
     "theme": "blockbuster",
     "difficulty": "medium",
     "timer": 120,
     "from": "2027-06-01",
     "to": "2027-06-10"
   }
   ```

   - `slot` is the start date of a Special Event slot that hasn't started.
   - `abbr` is three new letters or digits, without I, O, 0 or 1.
   - `theme` names one of the themes in the file (or give your own `"rule"`, with a `"label"`, instead).
   - Actor eligibility follows the theme's rule.
   - `timer` is 30, 60, 90 or 120 (the standard is 120).
   - `detail` is optional: the longer description shown on the championship page.
   - `from` and `to` (the last day, inclusive) are optional. They must start on the slot's first day or end on its last day, and the fallback keeps the rest of the slot.

2. Run `npm run tour:build`. It validates the replacement. If the replacement can't produce valid courses, or breaks a rule, it is ignored with a warning and the validated fallback stays.
3. Commit and push. Workers Builds deploys it, and the hourly schedule copies it to Supabase.

To add a new year, add it to `"years"` and run `npm run tour:build`. Editions that already exist are kept.

## Costs

Everything runs on what the game already uses, on free tiers:

- the Worker's Cron Trigger (24 runs a day);
- a handful of Supabase queries an hour;
- Tour courses stored like official courses.

There are no new services, paid AI or dependencies.
