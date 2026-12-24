/**
 * The 6° Tour: limited-time, timed championships (data/tour.json, built and
 * validated by scripts/build-tour.ts from data/tour-calendar.json).
 *
 * Each edition has a frozen 9-hole and 18-hole course stored and played like
 * any official course (CourseBook, solo timed rooms), but opens only from its
 * start (UTC) and ranks only the first round of each signed-in player, which
 * the Worker registers in Supabase (tour_enter) as the round starts. Which
 * championship is live is worked out from the calendar on every request, so a
 * missed schedule can never leave the Tour without one; the hourly schedule
 * only copies the calendar to Supabase and settles closed championships
 * (both idempotent, and settlement also runs on every Tour read).
 */
import data from "../data/tour.json";
import type { CourseDef } from "./engine/courses";
import type { Env } from "./env";
import { rpc } from "./accounts";

export interface Edition {
  id: string;
  championship: string;
  year: number;
  name: string;
  tier: 1 | 2 | 3; // 1 Major, 2 Annual Championship, 3 Special Event
  detail?: string;
  major?: string;
  description: string;
  theme: string;
  difficulty: "easy" | "medium" | "hard";
  timer: number;
  icon: string;
  startsAt: number;
  endsAt: number;
  codes: { "9": string; "18": string };
  pars: { "9": number; "18": number };
  replacement?: boolean;
}
export type TourCourse = CourseDef & { category: "tour"; official: true; family: string; tour: string };
const json = data as unknown as { tiers: Record<string, { name: string; trophy: string; multiplier: number }>; editions: (Edition & { hash?: string })[]; courses: TourCourse[] };

export const TIERS = json.tiers;
export const EDITIONS: Edition[] = json.editions.map(({ hash: _h, ...e }) => e as Edition);
export const TOUR_COURSES = new Map(json.courses.map((c) => [c.code, c]));
const byCode = new Map(EDITIONS.flatMap((e) => [[e.codes["9"], e], [e.codes["18"], e]] as const));

export const editionOf = (code: string) => byCode.get(code);
/** A Tour course may be seen and played from the start of its championship (afterwards as unranked replay). */
export const tourOpen = (code: string, now = Date.now()) => (byCode.get(code)?.startsAt ?? Infinity) <= now;
export const tourLive = (code: string, now = Date.now()) => {
  const e = byCode.get(code);
  return !!e && e.startsAt <= now && now < e.endsAt;
};

/** The championship live now; if the calendar has run out, the latest one to have finished, as unranked replay. */
export function liveEdition(now = Date.now()): { edition: Edition; ranked: boolean } | null {
  const e = EDITIONS.find((x) => x.startsAt <= now && now < x.endsAt);
  if (e) return { edition: e, ranked: true };
  const last = [...EDITIONS].reverse().find((x) => x.endsAt <= now);
  return last ? { edition: last, ranked: false } : null;
}

/** What the Home card needs: the live championship and the next one (never any actors). */
export function tourSummary(now = Date.now()) {
  const live = liveEdition(now);
  const next = EDITIONS.find((x) => x.startsAt > now) ?? null;
  return { live: live && { ...live.edition, ranked: live.ranked }, next, tiers: TIERS, now };
}

/** The calendar for a year (default: the live one), plus the live and next championships. */
export function tourCalendar(year: number | null, now = Date.now()) {
  const y = year ?? new Date(now).getUTCFullYear();
  const list = EDITIONS.filter((e) => e.year === y || (e.year === y - 1 && e.endsAt > Date.UTC(y, 0, 1)));
  const years = [...new Set(EDITIONS.map((e) => e.year))];
  return { year: y, years, editions: list, ...tourSummary(now) };
}

/** Copy the calendar to Supabase (each length is its own entry). Started championships aren't changed there. */
let lastSync = 0;
export async function syncTour(env: Env, force = false) {
  if (!force && Date.now() - lastSync < 6 * 3600_000) return;
  lastSync = Date.now();
  const events = EDITIONS.flatMap((e) =>
    (["9", "18"] as const).map((len) => ({
      code: e.codes[len], edition: e.id, championship: e.championship, name: e.name, tier: e.tier, major: e.major ?? null, year: e.year,
      holes: Number(len), par: e.pars[len], timer: e.timer, starts_at: new Date(e.startsAt).toISOString(), ends_at: new Date(e.endsAt).toISOString(),
    })),
  );
  try {
    await rpc(env, "tour_sync", { p_events: events });
  } catch (err) {
    lastSync = 0;
    throw err;
  }
}
