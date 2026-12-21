import type { Actor } from "./actors";
import {
  COURSE_PARS,
  CROSS_ERA_CHANCE,
  DIFFICULTY_TIER_MULTIPLIERS,
  OPENING_TIERS,
  QUICK_PLAY_PARS,
  TARGET_TIER_WEIGHTS,
  type Difficulty,
  type Mode,
  type Par,
  type Tier,
} from "./config";

export interface Hole {
  number: number; // 1-based
  par: Par;
  start: string;
  target: string;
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
    const options = QUICK_PLAY_PARS[difficulty];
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
 * Build a course: the target of each hole is the start of the next, no
 * actor appears twice, and target familiarity follows the hole's par.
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
  if (!current) {
    let openers = actors.filter((a) => OPENING_TIERS.includes(a.tier) && !used.has(a.name));
    if (!openers.length) openers = actors.filter((a) => !used.has(a.name));
    current = openers[Math.floor(rng() * openers.length)];
  }
  used.add(current.name);

  const holes: Hole[] = [];
  pars.forEach((par, i) => {
    const target = pickTarget(actors, current!, par, difficulty, used, rng);
    used.add(target.name);
    holes.push({ number: i + 1, par, start: current!.name, target: target.name });
    current = target;
  });
  return holes;
}

function pickTarget(
  actors: Actor[],
  start: Actor,
  par: Par,
  difficulty: Difficulty,
  used: Set<string>,
  rng: Rng,
): Actor {
  const tierWeights = TARGET_TIER_WEIGHTS[par];
  const mult = DIFFICULTY_TIER_MULTIPLIERS[difficulty];
  const tier = pickWeighted<Tier>(["A", "B", "C", "D"], (t) => tierWeights[t] * mult[t], rng) ?? "A";
  const wantCrossEra = rng() < CROSS_ERA_CHANCE[par];

  const available = actors.filter((a) => !used.has(a.name) && a.name !== start.name);
  // Try the ideal pool first, then relax the rules so a target is always found.
  const pools = [
    available.filter((a) => a.tier === tier && (a.era !== start.era) === wantCrossEra),
    available.filter((a) => a.tier === tier),
    available,
  ];
  for (const pool of pools) {
    if (pool.length) return pool[Math.floor(rng() * pool.length)];
  }
  throw new Error("No actors left to choose from");
}
