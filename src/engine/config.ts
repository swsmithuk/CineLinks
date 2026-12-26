/**
 * Game rules. Everything here is meant to be tuned after playtesting.
 * Change a value, run the tests, redeploy.
 */

export type Tier = "A" | "B" | "C" | "D";
export type Era = "classic" | "eighties-nineties" | "modern";
export type Par = 4 | 5 | 6 | 7;
export type Mode = "quick" | "nine" | "eighteen";
export type Difficulty = "easy" | "medium" | "hard";

/**
 * Weekly shortest-route reveals, by entitlement. The one place allowances are set: a future
 * plan would add a tier here. No allowance ever overrides competitive solution protection
 * (src/protect.ts), which is checked before any allowance.
 */
export const REVEALS = { guest: 1, registered: 5 } as const;
export type RevealTier = keyof typeof REVEALS;
export const revealAllowance = (tier: RevealTier) => REVEALS[tier];

export const RULES = {
  /** Longest route a player may submit, in connections (strokes). */
  maxConnections: 10,
  /** Strokes given for a hole that was not completed (gave up, timed out, no route). */
  incompletePenalty: 11,
  /** Timer choices offered to the host, in seconds. 0 means untimed. */
  timerOptions: [0, 30, 60, 120, 180, 300] as const,
  /** Practice (solo Quick Play) timers: untimed or 1, 2, 3 or 5 minutes, 3 by default. */
  practiceTimers: [0, 60, 120, 180, 300] as const,
  /** Standard competitive timing, per hole (Daily, Weekly, Tour, Competitive Official Courses). */
  standardTimer: 180,
  /** The Daily Challenge clock (from Daily #26): one hole, five minutes. */
  dailyTimer: 300,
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

/** Par for a random Quick Play challenge at each difficulty. */
export const QUICK_PLAY_PARS: Record<Difficulty, Par[]> = {
  easy: [4, 5],
  medium: [5, 6],
  hard: [6, 7],
};

/**
 * The mix of actors each difficulty draws from, in percentages. Every
 * actor chosen by the game (targets, the opening actor, random Quick Play
 * challenges and the dice) is drawn with these odds, first the tier, then
 * the era. A tier or era at 0 is never drawn at that difficulty.
 *
 * Tiers: A household names, B widely recognised, C known to film fans,
 * D character actors. Eras: modern (2000s on), eighties-nineties, classic.
 *
 * Hard is meant to stay fun: well over half its actors are still A or B,
 * it just mixes in older films and a few lesser-known names.
 */
export const DIFFICULTY_MIX: Record<Difficulty, { tiers: Record<Tier, number>; eras: Record<Era, number> }> = {
  easy: {
    tiers: { A: 70, B: 30, C: 0, D: 0 },
    eras: { modern: 65, "eighties-nineties": 35, classic: 0 },
  },
  medium: {
    tiers: { A: 45, B: 40, C: 15, D: 0 },
    eras: { modern: 45, "eighties-nineties": 40, classic: 15 },
  },
  hard: {
    tiers: { A: 35, B: 35, C: 20, D: 10 },
    eras: { modern: 30, "eighties-nineties": 35, classic: 35 },
  },
};

/**
 * Within a difficulty, par nudges the tier odds: a par-4 hole leans
 * towards household names, a par-7 hole towards deeper cuts. Tiers the
 * difficulty leaves out stay out.
 */
export const PAR_TIER_NUDGE: Record<Par, Record<Tier, number>> = {
  4: { A: 1.8, B: 1, C: 0.4, D: 0.2 },
  5: { A: 1.2, B: 1.1, C: 0.8, D: 0.6 },
  6: { A: 1, B: 1, C: 1, D: 1 },
  7: { A: 0.7, B: 1, C: 1.3, D: 1.5 },
};

/** Tiers the very first starting actor of a course is drawn from. */
export const OPENING_TIERS: Tier[] = ["A"];

/** Golf names for scores relative to par. */
const SCORE_NAMES: Record<number, string> = {
  [-4]: "Condor",
  [-3]: "Albatross",
  [-2]: "Eagle",
  [-1]: "Birdie",
  0: "Par",
  1: "Bogey",
  2: "Double bogey",
  3: "Triple bogey",
  4: "Quadruple bogey",
};

/** Golf name for a score relative to par. A one-stroke route is always a hole in one. */
export function scoreName(strokes: number, par: number, completed: boolean): string {
  if (!completed) return "Incomplete";
  if (strokes === 1) return "Hole in one";
  const diff = strokes - par;
  return SCORE_NAMES[diff] ?? (diff < 0 ? `${-diff} under par` : `${diff} over par`);
}

/**
 * Daily Challenge: one challenge per UTC day, the same for everyone.
 * Challenge #1 was 1 December 2026.
 */
export const DAILY_EPOCH = Date.UTC(2026, 11, 1);
export const DAY_MS = 24 * 60 * 60 * 1000;
/** Pars a daily challenge can have; mostly par 6, the standard hole. */
export const DAILY_PARS: Par[] = [5, 6, 6, 6, 7];
export const DAILY_DIFFICULTY: Difficulty = "medium";

/**
 * How long a player who has dropped out of a multiplayer hole is waited
 * for. Once everyone still connected has finished and the rest have been
 * gone this long, the hole closes on its own.
 */
export const AWAY_GRACE_MS = 60_000;
