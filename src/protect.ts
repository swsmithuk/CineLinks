/**
 * Competitive solution protection: when a hole's shortest route may be revealed. These rules
 * apply whatever a player's reveal allowance (or any future plan): an allowance only limits
 * how many unprotected routes a player may reveal.
 *
 *  - Today's Daily: hidden until the next Daily starts.
 *  - Weekly Challenge, The 6° Tour and the monthly official editions: hidden until the week,
 *    championship or edition closes.
 *  - Permanent official courses and player-made courses (shared challenges): their leaderboards
 *    never close, so their routes stay hidden.
 *  - Every pairing in any of those is protected in every mode (a Quick Play pair typed by hand
 *    included), so a protected solution can't be reached another way.
 *  - Elsewhere: only once the hole has closed for everyone in the room (and, on a course, once
 *    the whole round is finished).
 */
import { normalizeName, type Actor } from "./engine/actors";
import { dailyHole, dailyNumber, nextDailyAt } from "./engine/course";
import type { GameState } from "./engine/game";
import { monthStart, parseEdition } from "./editions";
import { OFFICIAL, weekStart } from "./official";
import { editionOf, TOUR_COURSES } from "./tour";

export interface Lock {
  /** When the solution becomes eligible for reveal (ms); null when it never does. */
  until: number | null;
  reason: string;
}

/** The same pairing either way round. */
export const pairKey = (a: string, b: string) => [normalizeName(a), normalizeName(b)].sort().join("|");

/** A course's lock, or null once it has closed (expired editions, past weeks, finished championships). */
export function courseLock(code: string, now = Date.now()): Lock | null {
  if (TOUR_COURSES.has(code)) {
    const e = editionOf(code);
    return e && e.endsAt > now ? { until: e.endsAt, reason: `${e.name} is still being played.` } : null;
  }
  const ed = parseEdition(code);
  if (ed) {
    const until = monthStart(ed.index + 1);
    return until > now ? { until, reason: "This month's edition of the course is still open." } : null;
  }
  const c = OFFICIAL.get(code);
  if (c?.week) {
    const until = weekStart(c.week + 1);
    return until > now ? { until, reason: "This Weekly Challenge is still open." } : null;
  }
  return c
    ? { until: null, reason: "This official course's leaderboard stays open, so its routes stay hidden." }
    : { until: null, reason: "This course stays open to other players, so its routes stay hidden." };
}

let actors: Actor[] = [];
/** The Worker registers the actor list (the Daily's pairing comes from it); tests may pass their own. */
export const useProtectActors = (a: Actor[]) => ((actors = a), (cache = null));

let cache: { minute: number; locks: Map<string, Lock> } | null = null;
/** Every pairing that is protected right now, wherever it's played. */
function pairLocks(now: number): Map<string, Lock> {
  const minute = Math.floor(now / 60_000);
  if (cache?.minute === minute) return cache.locks;
  const locks = new Map<string, Lock>();
  const add = (s: string, t: string, l: Lock) => {
    const k = pairKey(s, t);
    const had = locks.get(k);
    // The longest lock wins (null = never).
    if (!had || (had.until !== null && (l.until === null || l.until > had.until))) locks.set(k, l);
  };
  for (const [code, c] of OFFICIAL) {
    const l = courseLock(code, now);
    if (l) for (const h of c.holes) add(h.start, h.target, { ...l, reason: "This pairing is part of a competition that's still open." });
  }
  const d = actors.length ? dailyHole(actors, dailyNumber(now)) : null;
  if (d) add(d.start, d.target, { until: nextDailyAt(now), reason: "This pairing is today's Daily Challenge." });
  cache = { minute, locks };
  return locks;
}

export const pairLock = (start: string, target: string, now = Date.now()): Lock | null => pairLocks(now).get(pairKey(start, target)) ?? null;

/** Whether a player may see hole `idx`'s shortest route in this room now (null = yes). */
export function roomLock(g: GameState, idx: number, now = Date.now()): Lock | null {
  const hole = g.course[idx];
  if (!hole || !g.results[idx]) return { until: null, reason: "Finish the hole first." };
  if (g.daily && g.daily >= dailyNumber(now)) return { until: nextDailyAt(now), reason: "Today's Daily is still being played." };
  if (g.courseRef) {
    const l = courseLock(g.courseRef.code, now);
    if (l) return l;
    if (g.phase !== "finished") return { until: null, reason: "Finish the round first." };
  }
  return pairLock(hole.start, hole.target, now);
}
