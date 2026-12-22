import type { Actor } from "./actors";
import retired from "../../data/retired-actors.json";
import {
  COURSE_PARS,
  DAILY_DIFFICULTY,
  DAILY_EPOCH,
  DAILY_PARS,
  DAY_MS,
  DIFFICULTY_MIX,
  OPENING_TIERS,
  PAR_TIER_NUDGE,
  QUICK_PLAY_PARS,
  type Difficulty,
  type Era,
  type Mode,
  type Par,
  type Tier,
} from "./config";

export interface Hole {
  number: number; // 1-based
  par: Par;
  start: string;
  target: string;
  /** Quick Play: a pair someone chose (a friend's challenge), never swapped for another. */
  custom?: boolean;
}

/** A random source in [0, 1). Injected so tests can be repeatable. */
export type Rng = () => number;

export function secureRng(): Rng {
  const buf = new Uint32Array(1);
  return () => {
    crypto.getRandomValues(buf);
    return buf[0] / 2 ** 32;
  };
}

/** Repeatable generator for tests (mulberry32). */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: T[], rng: Rng): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function holeCount(mode: Mode): number {
  return mode === "quick" ? 1 : COURSE_PARS[mode].length;
}

export function courseParsFor(mode: Mode, difficulty: Difficulty, rng: Rng): Par[] {
  if (mode === "quick") {
    const options = QUICK_PLAY_PARS[difficulty] ?? QUICK_PLAY_PARS.medium;
    return [options[Math.floor(rng() * options.length)]];
  }
  return shuffle(COURSE_PARS[mode], rng);
}

function pickWeighted<T>(items: T[], weight: (t: T) => number, rng: Rng): T | undefined {
  let total = 0;
  for (const it of items) total += Math.max(0, weight(it));
  if (total <= 0) return undefined;
  let r = rng() * total;
  for (const it of items) {
    r -= Math.max(0, weight(it));
    if (r < 0) return it;
  }
  return items[items.length - 1];
}

/**
 * Draw one actor for a difficulty: a tier, then an era, by the odds in
 * DIFFICULTY_MIX (tiers nudged by par if one is given). If that exact
 * pool is used up, the rules are relaxed step by step so an actor is
 * always found.
 */
export function pickActor(
  actors: Actor[],
  difficulty: Difficulty,
  rng: Rng,
  opts: { par?: Par; tiers?: Tier[]; exclude?: Set<string> } = {},
): Actor {
  const mix = DIFFICULTY_MIX[difficulty] ?? DIFFICULTY_MIX.medium; // rooms saved before a rename
  const nudge = opts.par ? PAR_TIER_NUDGE[opts.par] : undefined;
  const tierWeight = (t: Tier) =>
    (opts.tiers && !opts.tiers.includes(t) ? 0 : 1) * mix.tiers[t] * (nudge ? nudge[t] : 1);
  const tiers: Tier[] = ["A", "B", "C", "D"];
  const eras: Era[] = ["modern", "eighties-nineties", "classic"];
  const tier = pickWeighted(tiers, tierWeight, rng) ?? "A";
  const era = pickWeighted(eras, (e) => mix.eras[e], rng) ?? "modern";

  const available = actors.filter((a) => !opts.exclude?.has(a.name));
  const allowed = (a: Actor) => tierWeight(a.tier) > 0 && mix.eras[a.era] > 0;
  const pools = [
    available.filter((a) => a.tier === tier && a.era === era),
    available.filter((a) => a.tier === tier && mix.eras[a.era] > 0),
    available.filter(allowed),
    available.filter((a) => mix.tiers[a.tier] > 0),
    available,
  ];
  for (const pool of pools) if (pool.length) return pool[Math.floor(rng() * pool.length)];
  throw new Error("No actors left to choose from");
}

/**
 * Build a course: the target of each hole is the start of the next, no
 * actor appears twice, and actors follow the difficulty's mix.
 */
export function generateCourse(
  actors: Actor[],
  mode: Mode,
  difficulty: Difficulty,
  rng: Rng,
  opts: { start?: string; exclude?: Iterable<string> } = {},
): Hole[] {
  if (actors.length < 40) throw new Error("Actor list is too small to build a course");
  const pars = courseParsFor(mode, difficulty, rng);
  const used = new Set<string>(opts.exclude ?? []);
  const byName = new Map(actors.map((a) => [a.name, a]));

  let current: Actor | undefined = opts.start ? byName.get(opts.start) : undefined;
  if (!current) current = pickActor(actors, difficulty, rng, { tiers: OPENING_TIERS, exclude: used });
  used.add(current.name);

  const holes: Hole[] = [];
  pars.forEach((par, i) => {
    const target = pickActor(actors, difficulty, rng, { par, exclude: used });
    used.add(target.name);
    holes.push({ number: i + 1, par, start: current!.name, target: target.name });
    current = target;
  });
  return holes;
}

/** The Daily Challenge number for a moment in time (#1 = 1 December 2026, UTC). */
export function dailyNumber(now: number): number {
  return Math.floor((now - DAILY_EPOCH) / DAY_MS) + 1;
}

/** When the next Daily Challenge starts (the next UTC midnight). */
export function nextDailyAt(now: number): number {
  return DAILY_EPOCH + dailyNumber(now) * DAY_MS;
}

/**
 * The actor list a Daily Challenge was picked from. Actors retired from play
 * (data/retired-actors.json) were still listed for the early dailies, so they go
 * back at their original positions for those numbers: past challenges stay the same.
 */
export function dailyPool(actors: Actor[], n: number): Actor[] {
  if (n > retired.lastDaily || !retired.actors.length) return actors;
  const names = new Set(actors.map((a) => a.name));
  const back = retired.actors.filter((r) => !names.has(r.name));
  if (!back.length) return actors;
  const pool = [...actors];
  for (const r of [...back].sort((a, b) => a.index - b.index)) {
    pool.splice(Math.min(r.index, pool.length), 0, { name: r.name, tier: r.tier as Actor["tier"], era: r.era as Actor["era"] });
  }
  return pool;
}

/**
 * The Daily Challenge for a given number. It is worked out from the number
 * alone, so every player and every server gets the same one. (Editing
 * data/actors.csv can change the challenges from then on.)
 */
export function dailyHole(actors: Actor[], n: number): Hole {
  actors = dailyPool(actors, n);
  const rng = seededRng(Math.imul(n ^ 0x5bd1e995, 0x27d4eb2d) >>> 0);
  rng(); // let the seed mix
  const par = DAILY_PARS[Math.floor(rng() * DAILY_PARS.length)];
  const start = pickActor(actors, DAILY_DIFFICULTY, rng, { tiers: OPENING_TIERS });
  const target = pickActor(actors, DAILY_DIFFICULTY, rng, { par, exclude: new Set([start.name]) });
  return { number: 1, par, start: start.name, target: target.name };
}
