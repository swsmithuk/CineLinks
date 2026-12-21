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
| Disconnected player in an untimed game | The host can end the hole (missing players get their best saved route or the penalty) and remove them. |
| Difficulty setting | Easy, Medium or Hard. Each has a fixed percentage mix of familiarity tiers and eras (`DIFFICULTY_MIX`) used for every actor the game picks: targets, the opening actor, random challenges and the dice. Par nudges the tier odds within that mix. In Quick Play, a random challenge's par follows it: easy = 4–5, standard = 6, hard = 7. A custom challenge uses the par the host picks. Course pars always follow the brief's fixed make-up. |
| Par vs. real difficulty | Par is an estimate based on tier and era, as the brief says. No shortest-path calculation is done in Phase 1. |
| Solo play | Uses the same server engine as a one-player room, so there's one code path to maintain and test. The lobby is skipped. |
| Names of scores beyond the brief | 1 stroke = hole-in-one; −2 = eagle; −1 birdie; 0 par; +1 bogey; +2 double; +3 triple; anything else is "N under/over par". |
| Room lifetime | Deleted after 6 hours without any activity. |

## Dataset

There are about 1,500 actors, each with a familiarity tier (A–D) and an era. Tiers are editorial judgments made for this prototype and should be reviewed after playtesting. Tier D in particular includes character actors and minor roles that may be too obscure.

## Testing done

- **Unit tests:** course make-up and par totals, the hole chain, no repeated actors, tier weighting, shuffled order, route checking, golf terms, host-only actions, hidden information, best saved route, submission locking, timer auto-submit, disputes, removal, host claim, the full 9-hole flow and play again.
- **Browser test:** independent sessions on phone-sized screens covering:
  - Joining: a 3-player room joined by invite link and by typed code.
  - During a hole: identical holes for everyone, a reload mid-route, hidden routes until the reveal, and a give-up.
  - After a hole: a dispute and rejection, a disconnected player, the host ending a hole and removing a player.
  - Finishing: a full 9-hole course with checked totals, and play another round.
  - Solo: a timed round where the saved route is submitted automatically when time runs out.
  - Host handover after the host disconnects.
