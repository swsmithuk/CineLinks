/**
 * Actor categories: tags on the curated actor list that narrow which actors
 * are drawn as starting and target actors. Intermediate actors in a route
 * are never restricted. An actor can be in several categories.
 */
import type { Actor } from "./actors";

export const CATEGORIES = [
  { id: "all", label: "All actors" },
  { id: "american", label: "American" },
  { id: "british", label: "British" },
  { id: "australian", label: "Australian" },
  { id: "classic", label: "Classic cinema" },
  { id: "modern", label: "Modern Hollywood" },
  { id: "eighties-nineties", label: "1980s and 1990s" },
  { id: "oscar", label: "Oscar winners" },
  { id: "action", label: "Action stars" },
  { id: "comedy", label: "Comedy legends" },
  { id: "superhero", label: "Superhero cinema" },
] as const;
export type Category = (typeof CATEGORIES)[number]["id"];
const IDS = new Set<string>(CATEGORIES.map((c) => c.id));

/** A category is only offered with at least this many actors, so pairings stay varied (a course needs 40). */
export const MIN_CATEGORY_ACTORS = 40;

export const cleanCategory = (v: unknown): Category => (typeof v === "string" && IDS.has(v) ? (v as Category) : "all");

/** Each actor's tags: their era from the actor list, plus the built category tags. */
export function withTags(actors: Actor[], tags: Record<string, string[]>): Actor[] {
  return actors.map((a) => ({ ...a, tags: [a.era, ...(tags[a.name] ?? []).filter((t) => IDS.has(t))] }));
}

/** The actors a category draws from; all actors for "all" or a category too small to use. */
export function inCategory(actors: Actor[], category: unknown): Actor[] {
  const c = cleanCategory(category);
  if (c === "all") return actors;
  const pool = actors.filter((a) => a.tags?.includes(c));
  return pool.length >= MIN_CATEGORY_ACTORS ? pool : actors;
}

/** The categories players can choose, with how many actors each has. */
export function categoryOptions(actors: Actor[]) {
  return CATEGORIES.map((c) => ({ ...c, count: c.id === "all" ? actors.length : actors.filter((a) => a.tags?.includes(c.id)).length })).filter(
    (c) => c.id === "all" || c.count >= MIN_CATEGORY_ACTORS,
  );
}
