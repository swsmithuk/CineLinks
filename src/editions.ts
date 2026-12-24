/**
 * Monthly editions of the Official Courses (data/official-editions.json, built ahead by
 * scripts/build-official-courses.ts). Each calendar month (UTC) every course gets a fresh edition:
 * the same name, theme, icon, description and difficulty, with new pairings at 9 and 18 holes.
 *
 * Each edition and length has two codes, each its own CourseBook and leaderboard:
 *   U…  Casual: no clock; counts for stats, XP and trophies, never on a leaderboard.
 *   R…  Competitive (shown as such; "Ranked" in code): 3 minutes a hole (December 2026: 2); rounds started during the month count on that month's
 *       leaderboard, best verified score per player (replays may improve it).
 * Code: kind + course prefix (2) + month number (2, from December 2026) + length (9 or X).
 * Past editions stay as they are (boards, winners, personal bests) and unfinished rounds can be
 * finished on them, but a round started after the month ends is never ranked. A month whose
 * course failed to build keeps the course's previous edition live (the fallback).
 */
import data from "../data/official-editions.json";
import type { CourseDef } from "./engine/courses";

/** Competitive clock per hole: 3 minutes (the standard) from January 2027; December 2026, already
 *  live, keeps the 2 minutes it opened with. */
export const RANKED_SECONDS = 180;
export const secondsFor = (i: number) => (i === 0 ? 120 : RANKED_SECONDS);
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Two-letter code prefixes, mirrored in cl_official_family() in the database. */
export const PREFIX: Record<string, string> = {
  hollywood: "HW", english: "EN", american: "AM", australian: "AU", comedy: "CM", action: "AC",
  "golden-era": "GE", academy: "AW", superhero: "SH", nineties: "NN", horror: "HR", festive: "FS",
};
const FAMILY_OF = new Map(Object.entries(PREFIX).map(([f, p]) => [p, f]));
type Len = "9" | "18";
type Compact = [string, string, number][];
const months = (data as unknown as { months: { month: string; courses: Record<string, Record<Len, Compact>> }[] }).months;

/** Month index: 0 = December 2026. */
export const monthIndex = (now: number) => {
  const d = new Date(now);
  return (d.getUTCFullYear() - 2026) * 12 + d.getUTCMonth() - 11;
};
export const monthStart = (i: number) => Date.UTC(2026, 11 + i, 1);
const indexOf = (month: string) => (Number(month.slice(0, 4)) - 2026) * 12 + Number(month.slice(5)) - 12;
export const monthLabel = (i: number) => new Date(monthStart(i)).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
export const editionCode = (kind: "U" | "R", family: string, i: number, len: Len) =>
  `${kind}${PREFIX[family]}${ALPHABET[Math.floor(i / 32) % 32]}${ALPHABET[i % 32]}${len === "9" ? "9" : "X"}`;

export interface EditionRef { kind: "U" | "R"; family: string; index: number; len: Len }
/** What an edition code names, if it is one that was built. */
export function parseEdition(code: string): EditionRef | null {
  const m = /^([UR])([A-Z]{2})([A-HJ-NP-Z2-9])([A-HJ-NP-Z2-9])([9X])$/.exec(code);
  const family = m && FAMILY_OF.get(m[2]);
  if (!m || !family) return null;
  const index = ALPHABET.indexOf(m[3]) * 32 + ALPHABET.indexOf(m[4]);
  return BUILT.get(family)?.has(index) ? { kind: m[1] as "U" | "R", family, index, len: m[5] === "9" ? "9" : "18" } : null;
}

/** Indexes built per course (a missing month is one that fell back). */
const BUILT = new Map<string, Map<number, Record<Len, Compact>>>();
for (const m of months) for (const [f, c] of Object.entries(m.courses)) {
  if (!BUILT.has(f)) BUILT.set(f, new Map());
  BUILT.get(f)!.set(indexOf(m.month), c);
}

/** The edition live for a course now: this month's, or the latest earlier one (fallback). */
export function currentIndex(family: string, now = Date.now()): number | null {
  const built = BUILT.get(family);
  if (!built) return null;
  let best: number | null = null;
  for (const i of built.keys()) if (i <= monthIndex(now) && (best === null || i > best)) best = i;
  return best;
}

/** For the app: the live edition, its codes, earlier editions and the next refresh. */
export function editionInfo(family: string, now = Date.now()) {
  const i = currentIndex(family, now);
  if (i === null) return null;
  const codes = (kind: "U" | "R") => ({ "9": editionCode(kind, family, i, "9"), "18": editionCode(kind, family, i, "18") });
  return {
    index: i,
    label: monthLabel(i),
    fallback: i !== monthIndex(now),
    untimed: codes("U"),
    ranked: codes("R"),
    seconds: secondsFor(i),
    past: [...BUILT.get(family)!.keys()].filter((k) => k < i).sort((a, b) => b - a).map((k) => ({ index: k, label: monthLabel(k), ranked: { "9": editionCode("R", family, k, "9"), "18": editionCode("R", family, k, "18") } })),
  };
}
export const nextRefresh = (now = Date.now()) => monthStart(monthIndex(now) + 1);

/** An edition may be opened from the start of its month (never before). */
export const editionOpen = (e: EditionRef, now = Date.now()) => monthStart(e.index) <= now;
/** A new round counts on the leaderboard only on a Ranked code of the edition live now. */
export const rankedNow = (e: EditionRef, now = Date.now()) => e.kind === "R" && currentIndex(e.family, now) === e.index;

/** Course definitions for every built edition (shared holes; the code sets the clock). */
export function editionCourses(families: { id: string; name: string; description: string; icon: string; difficulty: string }[]) {
  const out: (CourseDef & { category: string; official: true; family: string; edition: number })[] = [];
  for (const f of families)
    for (const [i, c] of BUILT.get(f.id) ?? [])
      for (const len of ["9", "18"] as const)
        for (const kind of ["U", "R"] as const) {
          const holes = c[len].map(([start, target, par], n) => ({ number: n + 1, par, start, target }));
          out.push({
            code: editionCode(kind, f.id, i, len),
            kind: "generated",
            name: f.name,
            description: f.description,
            creator: "6° to the pin",
            createdAt: monthStart(i),
            settings: { holes: holes.length, timer: kind === "R" ? secondsFor(i) : 0, difficulty: f.difficulty },
            holes,
            icon: f.icon,
            visibility: "public",
            publishedAt: monthStart(i),
            category: f.id,
            official: true,
            family: f.id,
            edition: i,
          } as never);
        }
  return out;
}
