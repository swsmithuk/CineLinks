/**
 * Official CineLinks courses (data/official-courses.json): curated, frozen,
 * with fixed codes. Each is stored in its own CourseBook like any course, so
 * leaderboards, attempts and course pages work unchanged; the Worker saves it
 * there the first time anyone opens it. They are not listed in the community
 * directory: Explore shows them in their own Official section.
 */
import data from "../data/official-courses.json";
import type { CourseDef } from "./engine/courses";
import type { Env } from "./env";

export type OfficialCourse = CourseDef & { category: string; official: true };
export const OFFICIAL = new Map((data.courses as unknown as OfficialCourse[]).map((c) => [c.code, c]));

/** What the app may show before play: never the actors. */
export const OFFICIAL_LIST = [...OFFICIAL.values()].map((c) => ({
  code: c.code,
  name: c.name,
  description: c.description,
  icon: c.icon,
  category: c.category,
  holes: c.holes.length,
  par: c.holes.reduce((n, h) => n + h.par, 0),
}));

const ready = new Set<string>();
/** The CourseBook for a code, making sure an official course is stored there first. */
export async function courseStub(env: Env, code: string) {
  const stub = env.COURSES.get(env.COURSES.idFromName(code));
  const def = OFFICIAL.get(code);
  if (def && !ready.has(code)) {
    const res = await stub.fetch("https://course/init", { method: "POST", body: JSON.stringify({ course: def, creatorHash: "official", official: true }) });
    if (res.ok || res.status === 409) ready.add(code);
  }
  return stub;
}
