/**
 * Game rules. Everything here is meant to be tuned after playtesting.
 * Change a value, run the tests, redeploy.
 */

export type Tier = "A" | "B" | "C" | "D";
export type Era = "classic" | "eighties-nineties" | "modern";
export type Par = 4 | 5 | 6 | 7;
export type Mode = "quick" | "nine" | "eighteen";
export type Difficulty = "easy" | "standard" | "hard";

export const RULES = {
  /** Longest route a player may submit, in connections (strokes). */
  maxConnections: 10,
  /** Strokes given for a hole that was not completed (gave up, timed out, no route). */
  incompletePenalty: 11,
  /** Timer choices offered to the host, in seconds. 0 means untimed. */
  timerOptions: [0, 30, 60, 120, 180, 300] as const,
  /** Largest number of players in one room. */
  maxPlayers: 12,
  /** Longest player name, in characters. */
  maxNameLength: 20,
  /** Longest movie or actor entry, in characters. */
  maxEntryLength: 80,
};

/** Par make-up of each course, before the order is shuffled. */
export const COURSE_PARS: Record<Exclude<Mode, "quick">, Par[]> = {
  // 2 x par 4, 1 x par 5, 5 x par 6, 1 x par 7 = 50
  nine: [4, 4, 5, 6, 6, 6, 6, 6, 7],
  // 4 x par 4, 2 x par 5, 10 x par 6, 2 x par 7 = 100
  eighteen: [4, 4, 4, 4, 5, 5, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 7, 7],
};

/** Par for a Quick Play hole at each difficulty. */
export const QUICK_PLAY_PARS: Record<Difficulty, Par[]> = {
  easy: [4, 5],
  standard: [6],
  hard: [7],
};

/**
 * How likely each familiarity tier is to be picked as the target actor
 * for a hole of a given par. Weights are relative, not percentages.
 */
export const TARGET_TIER_WEIGHTS: Record<Par, Record<Tier, number>> = {
  4: { A: 85, B: 15, C: 0, D: 0 },
  5: { A: 45, B: 45, C: 10, D: 0 },
  6: { A: 15, B: 50, C: 30, D: 5 },
  7: { A: 0, B: 20, C: 45, D: 35 },
};

/**
 * Difficulty shifts the tier weights: easy moves weight towards
 * familiar tiers, hard towards less familiar ones.
 */
export const DIFFICULTY_TIER_MULTIPLIERS: Record<Difficulty, Record<Tier, number>> = {
  easy: { A: 1.6, B: 1.2, C: 0.5, D: 0.15 },
  standard: { A: 1, B: 1, C: 1, D: 1 },
  hard: { A: 0.5, B: 0.9, C: 1.3, D: 1.6 },
};

/**
 * Chance that a target comes from a different era to the hole's starting
 * actor. Different eras usually make a link harder.
 */
export const CROSS_ERA_CHANCE: Record<Par, number> = {
  4: 0.1,
  5: 0.25,
  6: 0.4,
  7: 0.7,
};

/** Tiers the very first starting actor of a course is drawn from. */
export const OPENING_TIERS: Tier[] = ["A"];

/** Golf name for a score relative to par. */
export function scoreName(strokes: number, par: number, completed: boolean): string {
  if (!completed) return "Incomplete";
  if (strokes === 1) return "Hole-in-one";
  const diff = strokes - par;
  switch (diff) {
    case -2:
      return "Eagle";
    case -1:
      return "Birdie";
    case 0:
      return "Par";
    case 1:
      return "Bogey";
    case 2:
      return "Double bogey";
    case 3:
      return "Triple bogey";
  }
  return diff < 0 ? `${-diff} under par` : `${diff} over par`;
}
