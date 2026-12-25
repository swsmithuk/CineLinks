/**
 * Course Challenge: saved, reusable courses that friends play at different
 * times. A course is fixed once published; every attempt plays exactly the
 * same holes. Pure functions only, so the rules can be unit-tested; the
 * Course Durable Object stores what these return.
 */
import type { Actor } from "./actors";
import { normalizeName } from "./actors";
import { COURSE_PARS, RULES, type Difficulty, type Par } from "./config";
import { generateCourse, shuffle, type Hole, type Rng } from "./course";
import { cleanEntry, cleanName, type HoleStatus, type Step } from "./route";
import type { DirEntry } from "./directory";

export const COURSE_NAME_MAX = 40;
export const COURSE_DESC_MAX = 200;
export const PARS: Par[] = [4, 5, 6, 7];

export interface CourseSettings {
  holes: 9 | 18;
  /** Seconds per hole; 0 = untimed. */
  timer: number;
  /** Set for generated courses; custom courses are whatever the creator chose. */
  difficulty: Difficulty | null;
}

export interface CourseDef {
  code: string;
  kind: "generated" | "custom";
  name: string;
  description: string;
  creator: string;
  createdAt: number;
  settings: CourseSettings;
  holes: Hole[];
  /** The course this one was copied from, when an existing course was edited. */
  basedOn?: string;
  archived?: boolean;
  /** Public courses are listed in the course directory. Missing = private (every course made before this existed). */
  visibility?: Visibility;
  /** When the course was first made public. */
  publishedAt?: number;
  /** One of COURSE_ICONS, chosen by the creator. */
  icon?: string;
}

export type Visibility = "public" | "private";

/** Icons a creator can give a course. Unknown values fall back to one picked from the code. */
export const COURSE_ICONS = [
  "flag", "clapperboard", "popcorn", "star", "trophy", "crown", "flame", "zap",
  "mountain", "tree-palm", "moon", "sun", "rocket", "ghost", "heart", "drama", "swords", "gem", "music", "snowflake",
] as const;
export function courseIcon(c: { icon?: string; code: string }): string {
  if (c.icon && (COURSE_ICONS as readonly string[]).includes(c.icon)) return c.icon;
  let h = 0;
  for (const ch of c.code) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COURSE_ICONS[h % COURSE_ICONS.length];
}
const cleanIcon = (v: unknown) => (typeof v === "string" && (COURSE_ICONS as readonly string[]).includes(v) ? v : undefined);
export const cleanVisibility = (v: unknown): Visibility => (v === "public" ? "public" : "private");

export interface Attempt {
  id: string;
  /** SHA-256 of the player's device key: the same device = the same player. */
  playerHash: string;
  /** The signed-in account that played it (if any): one player across all their devices. */
  account?: string;
  /** Only on grouped copies (byPlayer): the device that played it, for resuming its room. */
  device?: string;
  name: string;
  roomCode: string;
  /** The first attempt on a device counts; later ones are practice rounds. */
  competitive: boolean;
  startedAt: number;
  updatedAt: number;
  finishedAt: number | null;
  /** Strokes per hole once that hole is closed. */
  scores: (number | null)[];
  statuses: (HoleStatus | null)[];
  routes: (Step[] | null)[];
  /** Server-measured active time per hole (ms); absent on rounds played before it was measured. */
  ms?: (number | null)[];
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = <T>(error: string): Outcome<T> => ({ ok: false, error });

function sanitizeSettings(raw: Record<string, unknown>): CourseSettings {
  const holes = Number(raw.holes) === 18 ? 18 : 9;
  const timer = (RULES.timerOptions as readonly number[]).includes(Number(raw.timer)) ? Number(raw.timer) : 0;
  const d = raw.difficulty;
  const difficulty: Difficulty = d === "easy" || d === "hard" ? d : "medium";
  return { holes, timer, difficulty };
}

function cleanText(v: unknown, max: number): string {
  return cleanEntry(v).slice(0, max);
}

/** A random course: every actor and par chosen now, so every player gets the same course. */
export function generatedCourse(
  raw: Record<string, unknown>,
  actors: Actor[],
  rng: Rng,
  code: string,
  now: number,
): Outcome<CourseDef> {
  const settings = sanitizeSettings(raw);
  const creator = cleanName(raw.creator);
  if (!creator) return fail("Please enter your name");
  const holes = generateCourse(actors, settings.holes === 18 ? "eighteen" : "nine", settings.difficulty!, rng);
  const name = cleanText(raw.name, COURSE_NAME_MAX) || `${creator}'s ${settings.holes}`;
  return {
    ok: true,
    value: {
      code,
      kind: "generated",
      name,
      description: cleanText(raw.description, COURSE_DESC_MAX),
      creator,
      createdAt: now,
      settings,
      holes,
      icon: cleanIcon(raw.icon),
    },
  };
}

/**
 * A course designed by a player: a starting actor, then a target and a par
 * for each hole. Each hole starts at the previous hole's target. Names in
 * the actor list get their proper spelling; others are allowed.
 */
export function customCourse(
  raw: Record<string, unknown>,
  actors: Actor[],
  code: string,
  now: number,
): Outcome<CourseDef> {
  // A course generated automatically and then (optionally) edited keeps its difficulty as a label.
  const gd = raw.generatedDifficulty;
  const settings: CourseSettings = { ...sanitizeSettings(raw), difficulty: gd === "easy" || gd === "medium" || gd === "hard" ? gd : null };
  const creator = cleanName(raw.creator);
  if (!creator) return fail("Please enter your name");
  const name = cleanText(raw.name, COURSE_NAME_MAX);
  if (!name) return fail("Give your course a name");
  const canonical = new Map(actors.map((a) => [normalizeName(a.name), a.name]));
  const tidy = (v: unknown) => {
    const n = cleanText(v, RULES.maxEntryLength);
    return canonical.get(normalizeName(n)) ?? n;
  };
  const start = tidy(raw.start);
  if (!start) return fail("Choose the starting actor");
  const list = Array.isArray(raw.holeList) ? raw.holeList : [];
  if (list.length !== settings.holes) return fail(`Set a target for all ${settings.holes} holes`);
  const holes: Hole[] = [];
  let from = start;
  for (const [i, h] of list.entries()) {
    const spec = (h && typeof h === "object" ? h : {}) as { target?: unknown; par?: unknown };
    const target = tidy(spec.target);
    if (!target) return fail(`Hole ${i + 1} needs a target actor`);
    if (normalizeName(target) === normalizeName(from))
      return fail(`Hole ${i + 1} starts and ends with ${target}. Choose a different target.`);
    const par = Number(spec.par) as Par;
    if (!PARS.includes(par)) return fail(`Hole ${i + 1} needs a par from 4 to 7`);
    holes.push({ number: i + 1, par, start: from, target });
    from = target;
  }
  const basedOn = typeof raw.basedOn === "string" && /^[A-Z2-9]{6}$/.test(raw.basedOn) ? raw.basedOn : undefined;
  return {
    ok: true,
    value: {
      code,
      kind: "custom",
      name,
      description: cleanText(raw.description, COURSE_DESC_MAX),
      creator,
      createdAt: now,
      settings,
      holes,
      basedOn,
      icon: cleanIcon(raw.icon),
    },
  };
}

/** New name and description; everything that decides the competition stays as it was. */
export function renameCourse(c: CourseDef, raw: Record<string, unknown>): Outcome<CourseDef> {
  const name = cleanText(raw.name, COURSE_NAME_MAX);
  if (!name) return fail("Give your course a name");
  const description = raw.description === undefined ? c.description : cleanText(raw.description, COURSE_DESC_MAX);
  return { ok: true, value: { ...c, name, description, icon: cleanIcon(raw.icon) ?? c.icon } };
}

/**
 * A finished solo golf round, published as it was played: the same actors,
 * pars and settings, so the round can stand as the first result.
 */
export function courseFromRound(
  raw: Record<string, unknown>,
  round: { holes: Hole[]; settings: { mode: string; timer: number; difficulty: string } },
  creator: string,
  code: string,
  now: number,
): Outcome<CourseDef> {
  const count = round.holes.length;
  if (count !== 9 && count !== 18) return fail("Only 9- and 18-hole rounds can be shared as courses");
  const d = round.settings.difficulty;
  const difficulty: Difficulty = d === "easy" || d === "hard" ? d : "medium";
  const timer = (RULES.timerOptions as readonly number[]).includes(round.settings.timer) ? round.settings.timer : 0;
  const name = cleanText(raw.name, COURSE_NAME_MAX) || `${creator}'s ${count}`;
  return {
    ok: true,
    value: {
      code,
      kind: "generated",
      name,
      description: cleanText(raw.description, COURSE_DESC_MAX),
      creator: cleanName(creator) || "Player",
      createdAt: now,
      settings: { holes: count as 9 | 18, timer, difficulty },
      holes: round.holes.map((h, i) => ({ number: i + 1, par: h.par, start: h.start, target: h.target })),
      icon: cleanIcon(raw.icon),
    },
  };
}

/** Pars for "randomise remaining holes": the usual course make-up, shuffled. */
export function randomPars(holes: 9 | 18, rng: Rng): Par[] {
  return shuffle(COURSE_PARS[holes === 18 ? "eighteen" : "nine"], rng);
}

export const coursePar = (c: CourseDef) => c.holes.reduce((n, h) => n + h.par, 0);

/** What anyone with the link may see: nothing about the actors. */
export function publicInfo(c: CourseDef, attempts: Attempt[]) {
  return {
    code: c.code,
    kind: c.kind,
    name: c.name,
    description: c.description,
    creator: c.creator,
    createdAt: c.createdAt,
    settings: c.settings,
    holeCount: c.holes.length,
    par: coursePar(c),
    archived: Boolean(c.archived),
    visibility: cleanVisibility(c.visibility),
    icon: courseIcon(c),
    basedOn: c.basedOn ?? null,
    players: new Set(attempts.filter((a) => a.competitive).map((a) => a.playerHash)).size,
    // Every finished round (practice included): the course's "Finished" count.
    completed: attempts.filter((a) => a.finishedAt).length,
  };
}

export interface BoardRow {
  attemptId: string;
  rank: number | null;
  name: string;
  strokes: number;
  toPar: number;
  holesDone: number;
  finishedAt: number | null;
  startedAt: number;
  /** Total active playing time (s), the tiebreak on equal strokes; null when not measured. */
  secs: number | null;
  creator: boolean;
  leader: boolean;
  you: boolean;
}

/**
 * The course leaderboard. First attempts are the competition: finished
 * rounds ranked by strokes (equal strokes share a rank), then rounds still
 * in progress by holes played. Later attempts are listed as practice.
 */
/**
 * A course's leaderboard. Normally each player's first attempt is ranked and later
 * ones are practice. With bestOf (Official Championship courses) each player's best
 * finished round is ranked instead: one row per player, the rest listed as practice.
 */
export function courseBoard(c: CourseDef, attempts: Attempt[], creatorHash: string, viewerHash: string | null, bestOf: boolean | "competitive" = false) {
  const row = (a: Attempt): BoardRow => {
    let strokes = 0;
    let par = 0;
    let done = 0;
    a.scores.forEach((n, i) => {
      if (n === null || n === undefined) return;
      strokes += n;
      par += c.holes[i]?.par ?? 0;
      done += 1;
    });
    return {
      attemptId: a.id,
      rank: null,
      name: a.name,
      strokes,
      toPar: strokes - par,
      holesDone: done,
      finishedAt: a.finishedAt,
      startedAt: a.startedAt,
      secs: activeSecs(a),
      creator: a.playerHash === creatorHash,
      leader: false,
      you: viewerHash !== null && a.playerHash === viewerHash,
    };
  };
  const ranked = (list: Attempt[]) => {
    const finished = list.filter((a) => a.finishedAt).map(row);
    // Lowest score, then the fastest active time; equal on both share a place.
    finished.sort((x, y) => x.strokes - y.strokes || (x.secs ?? Infinity) - (y.secs ?? Infinity) || (x.finishedAt ?? 0) - (y.finishedAt ?? 0));
    finished.forEach((r, i) => (r.rank = i > 0 && r.strokes === finished[i - 1].strokes && r.secs === finished[i - 1].secs ? finished[i - 1].rank : i + 1));
    const playing = list.filter((a) => !a.finishedAt).map(row);
    playing.sort((x, y) => y.holesDone - x.holesDone || x.toPar - y.toPar);
    return { finished, playing };
  };
  // bestOf "competitive": the best of each player's ranked rounds only (monthly Ranked editions).
  const counts = bestOf ? bestAttempts(bestOf === "competitive" ? attempts.filter((a) => a.competitive) : attempts) : new Set(attempts.filter((a) => a.competitive).map((a) => a.id));
  const main = ranked(attempts.filter((a) => counts.has(a.id)));
  for (const r of main.finished) r.leader = r.rank === 1;
  const practice = attempts
    .filter((a) => !counts.has(a.id))
    .map(row)
    .sort((x, y) => (y.finishedAt ?? y.startedAt) - (x.finishedAt ?? x.startedAt));
  return { ranked: main.finished, inProgress: main.playing, practice };
}

const totalOf = (a: Attempt) => a.scores.reduce<number>((t, n) => t + (n ?? 0), 0);
/** A round's total active time in whole seconds; null unless every played hole was timed. */
export function activeSecs(a: Pick<Attempt, "scores" | "ms">): number | null {
  if (!a.ms) return null;
  let ms = 0;
  for (let i = 0; i < a.scores.length; i++) {
    if (a.scores[i] === null || a.scores[i] === undefined) continue;
    const t = a.ms[i];
    if (typeof t !== "number") return null;
    ms += t;
  }
  return Math.round(ms / 1000);
}
const fasterOrSame = (a: Attempt, b: Attempt) => (activeSecs(a) ?? Infinity) - (activeSecs(b) ?? Infinity);
/**
 * The attempt that counts for each player when the best round counts: their lowest
 * finished total (earliest on a tie); a player with nothing finished yet shows their
 * latest attempt in progress.
 */
export function bestAttempts(attempts: Attempt[]): Set<string> {
  const pick = new Map<string, Attempt>();
  for (const a of attempts) {
    const b = pick.get(a.playerHash);
    const better = !b
      ? true
      : a.finishedAt && !b.finishedAt
        ? true
        : a.finishedAt && b.finishedAt
          ? totalOf(a) < totalOf(b) || (totalOf(a) === totalOf(b) && (fasterOrSame(a, b) < 0 || (fasterOrSame(a, b) === 0 && a.finishedAt < b.finishedAt)))
          : !a.finishedAt && !b.finishedAt && a.startedAt > b.startedAt;
    if (better) pick.set(a.playerHash, a);
  }
  return new Set([...pick.values()].map((a) => a.id));
}

/**
 * One player per person: a signed-in account across all its devices. A device seen signed in to
 * an account (links) counts as that account for its older rounds too. Others stay one per device.
 */
export function byPlayer(attempts: Attempt[], links: Record<string, string>) {
  const id = (hash: string, account?: string) => (account ? `u:${account}` : links[hash] ? `u:${links[hash]}` : hash);
  return { attempts: attempts.map((a) => ({ ...a, device: a.playerHash, playerHash: id(a.playerHash, a.account) })), id: (h: string | null) => (h ? id(h) : h) };
}

/** Has this device finished at least one attempt? Then it may see others' routes. */
export const hasFinished = (attempts: Attempt[], hash: string | null) =>
  hash !== null && attempts.some((a) => a.playerHash === hash && a.finishedAt);

/**
 * The course's public directory row, or null when it must not be listed:
 * private (the default) or archived courses never appear.
 */
export function directoryEntry(c: CourseDef, attempts: Attempt[]): DirEntry | null {
  if (cleanVisibility(c.visibility) !== "public" || c.archived) return null;
  const info = publicInfo(c, attempts);
  return {
    code: c.code,
    name: c.name,
    creator: c.creator,
    description: c.description,
    holes: info.holeCount,
    par: info.par,
    timer: c.settings.timer,
    completed: info.completed,
    publishedAt: c.publishedAt ?? c.createdAt,
  };
}

/** Change who can find a course. Nothing else about it changes: holes, code, attempts and leaderboard stay. */
export function setVisibility(c: CourseDef, v: unknown, now: number): CourseDef {
  const visibility = cleanVisibility(v);
  return { ...c, visibility, publishedAt: visibility === "public" ? (c.publishedAt ?? now) : c.publishedAt };
}
