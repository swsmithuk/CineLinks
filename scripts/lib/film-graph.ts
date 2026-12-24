// The reference film graph and the course generator shared by the Official
// Courses and The 6° Tour (scripts/build-official-courses.ts, scripts/build-tour.ts).
import { readFileSync } from "node:fs";
import { parseActorsCsv, type Actor } from "../../src/engine/actors";
import { withTags } from "../../src/engine/categories";
import type { Hole, Rng } from "../../src/engine/course";

export type Diff = "easy" | "medium" | "hard";
export type Pool = (a: Actor) => boolean;
export type { Actor };

export const root = new URL("../..", import.meta.url).pathname;
export const actors = withTags(parseActorsCsv(readFileSync(root + "data/actors.csv", "utf8")).actors, JSON.parse(readFileSync(root + "data/actor-categories.json", "utf8")));
export const wiki: Record<string, { description?: string }> = JSON.parse(readFileSync(root + "data/actor-wikidata.json", "utf8"));
export const known = new Map(actors.map((a) => [a.name, a]));

// ---------- The reference film graph ----------
export type Film = { title: string; year: number; tags: string[]; cast: string[] };
export const films: Film[] = readFileSync(root + "data/film-casts.txt", "utf8")
  .split("\n")
  .filter((l) => l.trim() && !l.startsWith("#"))
  .map((l) => {
    const [title, year, tags, cast] = l.split("|");
    return { title: title.replace(/ \(.*\)$/, ""), year: +year, tags: tags ? tags.split(";") : [], cast: [...new Set(cast.split(";").map((s) => s.trim()))].filter((n) => known.has(n)) };
  })
  .filter((f) => f.cast.length >= 2);
export const links = new Map<string, Set<string>>();
export const filmsOf = new Map<string, Film[]>();
for (const f of films) {
  for (const a of f.cast) {
    if (!filmsOf.has(a)) filmsOf.set(a, []);
    filmsOf.get(a)!.push(f);
    for (const b of f.cast) if (a !== b) (links.get(a) ?? links.set(a, new Set()).get(a)!).add(b);
  }
}
const distCache = new Map<string, Map<string, number>>();
/** Shortest known route (strokes) from an actor to every actor the list connects them to. */
export function distances(from: string): Map<string, number> {
  let d = distCache.get(from);
  if (d) return d;
  d = new Map([[from, 0]]);
  let frontier = [from];
  for (let step = 1; frontier.length && step <= 6; step++) {
    const next: string[] = [];
    for (const a of frontier) for (const b of links.get(a) ?? []) if (!d.has(b)) (d.set(b, step), next.push(b));
    frontier = next;
  }
  distCache.set(from, d);
  return d;
}
export const dist = (a: string, b: string) => distances(a).get(b) ?? Infinity;

// ---------- Generation ----------
/** Par from the shortest known route: two strokes of slack (three on easy courses), from 4 to 7. */
export const parFor = (d: number, diff: Diff) => Math.min(7, Math.max(4, d + (diff === "easy" ? 3 : 2))) as 4 | 5 | 6 | 7;
/** The route lengths a course of each difficulty aims for, hole by hole. */
export const AIM: Record<Diff, number[]> = { easy: [1, 2, 2, 2, 3], medium: [2, 2, 3, 3, 3, 4], hard: [2, 3, 3, 4, 4, 5] };
export const weight = (a: Actor) => ({ A: 6, B: 4, C: 1.5, D: 0.5 })[a.tier];

export function pick<T>(list: T[], w: (t: T) => number, rng: Rng): T | undefined {
  const total = list.reduce((n, t) => n + w(t), 0);
  let r = rng() * total;
  for (const t of list) if ((r -= w(t)) <= 0) return t;
  return list[list.length - 1];
}

/** `allow` (optional) can rule out a pairing, e.g. one already used elsewhere. */
export function generate(pool: Actor[], holes: number, diff: Diff, rng: Rng, avoid = new Set<string>(), allow: (from: string, to: string) => boolean = () => true): Hole[] | null {
  const linked = pool.filter((a) => links.has(a.name));
  for (let attempt = 0; attempt < 400; attempt++) {
    const used = new Set<string>();
    const starters = linked.filter((a) => !avoid.has(a.name) && (a.tier === "A" || a.tier === "B"));
    let current = pick(starters.length ? starters : linked, weight, rng);
    if (!current) return null;
    used.add(current.name);
    const result: Hole[] = [];
    for (let i = 0; i < holes; i++) {
      const aim = AIM[diff][Math.floor(rng() * AIM[diff].length)];
      const from = distances(current!.name);
      const open = linked.filter((a) => !used.has(a.name) && (from.get(a.name) ?? 99) >= 1 && (from.get(a.name) ?? 99) <= 5 && allow(current!.name, a.name));
      const exact = open.filter((a) => from.get(a.name) === aim);
      const near = open.filter((a) => Math.abs(from.get(a.name)! - aim) <= 1);
      const next = pick(exact.length ? exact : near.length ? near : open, (a) => weight(a) * (avoid.has(a.name) ? 0.2 : 1), rng);
      if (!next) break;
      result.push({ number: i + 1, par: parFor(from.get(next.name)!, diff), start: current!.name, target: next.name });
      used.add(next.name);
      current = next;
    }
    if (result.length === holes) return result;
  }
  return null;
}

