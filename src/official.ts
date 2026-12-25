/**
 * Official 6° to the pin courses (data/official-courses.json): curated, frozen,
 * with fixed codes. Each is stored in its own CourseBook like any course, so
 * leaderboards, attempts and course pages work unchanged; the Worker saves it
 * there the first time anyone opens it. They are not listed in the community
 * directory.
 *
 * Courses come in families (the Hollywood Open, the English Open…), each with
 * a 9-hole and an 18-hole course with separate records. Weekly Challenge
 * courses (codes WEEK + two characters) belong to a family too, and open only
 * on the Monday of their week.
 */
import data from "../data/official-courses.json";
import seasons from "../data/featured-seasons.json";
import type { CourseDef } from "./engine/courses";
import type { Env } from "./env";
import { TOUR_COURSES, tourOpen } from "./tour";
import { RULES } from "./engine/config";
import { currentIndex, editionCourses, editionInfo, editionOpen, nextRefresh, parseEdition } from "./editions";

export type OfficialCourse = CourseDef & { category: string; official: true; family: string; week?: number };
export interface Family {
  id: string;
  name: string;
  icon: string;
  description: string;
  difficulty: "easy" | "medium" | "hard";
  codes: { "9": string; "18": string };
  /** The timed versions: each length its own code and leaderboard, a fixed clock a hole. */
  timed: { seconds: number; codes: { "9": string; "18": string } };
}
const raw = data as unknown as { families: Family[]; courses: OfficialCourse[] };
/** Weekly Challenges run the standard clock (3 minutes a hole) from Week 2; Week 1 keeps the untimed rules it opened with. */
export const WEEKLY_TIMED_FROM = 2;
const withWeeklyClock = (c: OfficialCourse): OfficialCourse =>
  c.week && c.week >= WEEKLY_TIMED_FROM ? { ...c, settings: { ...c.settings, timer: RULES.standardTimer } } : c;
const json = { families: raw.families, courses: raw.courses.map(withWeeklyClock) };

/** Official courses by code, including The 6° Tour's championship courses (src/tour.ts). */
export const FAMILIES = json.families;
/** Monthly editions (src/editions.ts): every month's Untimed and Ranked courses, both lengths. */
const EDITION_COURSES = editionCourses(FAMILIES) as unknown as OfficialCourse[];
export const OFFICIAL = new Map<string, OfficialCourse>([
  ...json.courses.map((c) => [c.code, c] as const),
  ...EDITION_COURSES.map((c) => [c.code, c] as const),
  ...[...TOUR_COURSES].map(([k, c]) => [k, c as unknown as OfficialCourse] as const),
]);
/** The courses with their live monthly edition, for the app (codes, label, archive, next refresh). */
export const familiesNow = (now = Date.now()) => FAMILIES.map((f) => ({ ...f, edition: editionInfo(f.id, now) }));
export { nextRefresh };

/** Week 1 of the Weekly Challenge starts on Monday 21 December 2026 at 00:00 UTC. */
export const WEEK_EPOCH = Date.UTC(2026, 11, 21);
const WEEK_MS = 7 * 86_400_000;
export const weekNumber = (now: number) => Math.floor((now - WEEK_EPOCH) / WEEK_MS) + 1;
export const weekStart = (w: number) => WEEK_EPOCH + (w - 1) * WEEK_MS;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** The same codes as cl_week_code() in the database. */
export const weekCode = (w: number) => `WEEK${ALPHABET[Math.floor(w / 32) % 32]}${ALPHABET[w % 32]}`;

/** A launch "Against the Clock" course (2 minutes a hole, one at 60 seconds): its leaderboard is kept
 *  as history, but new rounds are unranked. Competitive timing is now 3 minutes a hole everywhere
 *  (the monthly Ranked editions, Weekly Challenges and The 6° Tour); the Daily keeps 5 minutes. */
export const legacyTimed = (code: string) => {
  const c = OFFICIAL.get(code);
  return !!c && !c.week && !parseEdition(code) && !TOUR_COURSES.has(code) && c.settings.timer > 0 && c.settings.timer !== RULES.standardTimer;
};

/** A course that may be opened now: a weekly course only from the start of its week. */
export const isOpen = (code: string, now = Date.now()) => {
  if (TOUR_COURSES.has(code)) return tourOpen(code, now);
  const e = parseEdition(code);
  if (e) return editionOpen(e, now);
  const c = OFFICIAL.get(code);
  return !c?.week || weekStart(c.week) <= now;
};

const par = (c: OfficialCourse) => c.holes.reduce((n, h) => n + h.par, 0);

/** What the app may show before play: never the actors. The permanent (launch) courses and the
 *  editions live now. */
export const officialList = (now = Date.now()) => [...OFFICIAL_LIST, ...EDITION_COURSES.filter((c) => currentIndex(c.family, now) === (c as unknown as { edition: number }).edition).map(listed)];
const listed = (c: OfficialCourse) => ({
    code: c.code,
    name: c.name,
    description: c.description,
    icon: c.icon,
    category: c.category,
    family: c.family,
    difficulty: c.settings.difficulty,
    holes: c.holes.length,
    par: par(c),
    timer: c.settings.timer,
  });
const OFFICIAL_LIST = json.courses
  .filter((c) => !c.week)
  .map((c) => ({
    code: c.code,
    name: c.name,
    description: c.description,
    icon: c.icon,
    category: c.category,
    family: c.family,
    difficulty: c.settings.difficulty,
    holes: c.holes.length,
    par: par(c),
    timer: c.settings.timer,
  }));

/** The Featured championship today: the first season in data/featured-seasons.json whose dates
 *  include today (UTC), else the fallback championships in turn by week. Resolved per request,
 *  so the calendar needs no scheduled job. */
export function featured(now = Date.now()) {
  const d = new Date(now);
  const md = (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
  const num = (s: string) => Number(s.replace("-", ""));
  const ids = new Set(FAMILIES.map((f) => f.id));
  for (const s of seasons.seasons) {
    const [a, b] = [num(s.from), num(s.to)];
    if (ids.has(s.family) && (a <= b ? md >= a && md <= b : md >= a || md <= b)) return { family: s.family, label: s.label };
  }
  const fb = seasons.fallback.filter((f) => ids.has(f));
  return fb.length ? { family: fb[((weekNumber(now) % fb.length) + fb.length) % fb.length], label: "This week's pick" } : null;
}

/** Weekly Challenge courses up to next week (names and themes only, never actors). */
export function weeklyList(now = Date.now()) {
  const upTo = weekNumber(now) + 1;
  return json.courses
    .filter((c) => c.week && c.week <= upTo)
    .map((c) => ({ week: c.week!, code: c.code, name: c.name, family: c.family, icon: c.icon, holes: c.holes.length, par: par(c), timer: c.settings.timer, startsAt: weekStart(c.week!) }));
}

const ready = new Set<string>();
/** The CourseBook for a code, making sure an official course is stored there first (and its name is current). */
export async function courseStub(env: Env, code: string) {
  const stub = env.COURSES.get(env.COURSES.idFromName(code));
  const def = OFFICIAL.get(code);
  if (def && !ready.has(code) && isOpen(code)) {
    const res = await stub.fetch("https://course/init", { method: "POST", body: JSON.stringify({ course: def, creatorHash: "official", official: true }) });
    if (res.ok || res.status === 409) ready.add(code);
  }
  return stub;
}
