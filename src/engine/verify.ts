/**
 * Checking connections against the film records (data/film-casts.txt) and finding the shortest
 * verified route between two actors. Pure and deterministic; no network.
 *
 * The records list each film's principal cast only, so a missing name is "unknown" (the records
 * can't confirm it), never "invalid". A connection is invalid only when the records prove it
 * impossible: the same actor on both sides, or an actor born after the film was released.
 */
import { normalizeName } from "./actors";
import { CreditGraph } from "./graph";

export type LinkStatus = "verified" | "invalid" | "unknown";
export interface LinkCheck {
  status: LinkStatus;
  /** Why a connection is invalid or can't be verified, in a sentence. */
  reason?: string;
  /** The film the check used, as "Title (Year)". */
  movie?: string;
  /** A name the records don't have, so the browser can suggest a close one ("Did you mean?"). */
  missing?: { kind: "movie" | "actor"; name: string };
}
export interface Film {
  title: string;
  year: number;
  cast: Set<string>;
}

const ROMAN: Record<string, string> = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };
/** A title for matching: accents, punctuation, "&", a leading "The" and Roman part numbers ignored. */
export function titleKey(s: string): string {
  return normalizeName(s.replace(/['’]/g, ""))
    .split(" ")
    .map((w) => ROMAN[w] ?? w)
    .join(" ")
    .replace(/^the /, "");
}
/** "Titanic (1997)" → { title: "Titanic", year: 1997 }; a title without a year has year null. */
export function parseMovie(s: string): { title: string; year: number | null } {
  const m = /^(.*?)\s*\((\d{4})\)\s*$/.exec(s.trim());
  return m ? { title: m[1], year: Number(m[2]) } : { title: s.trim(), year: null };
}
export const filmLabel = (f: Film) => `${f.title} (${f.year})`;

export class Verifier {
  readonly films: Film[] = [];
  private byTitle = new Map<string, Film[]>();
  private names = new Map<string, string>();
  private born = new Map<string, number>();
  private graph = new CreditGraph();
  private ids = new Map<string, number>();
  private paths = new Map<string, { movie: string; actor: string }[] | null>();

  constructor(filmCasts: string, actorNames: string[], born: Record<string, number> = {}) {
    for (const n of actorNames) this.names.set(normalizeName(n), n);
    for (const [n, y] of Object.entries(born)) this.born.set(normalizeName(n), y);
    // Lines with a suffix ("Commando (Wells)") add cast to the same film: merged by title and year.
    const merged = new Map<string, Film>();
    for (const line of filmCasts.split("\n")) {
      if (!line.trim() || line.startsWith("#")) continue;
      const [rawTitle, year, , cast = ""] = line.split("|");
      const title = rawTitle.replace(/ \(.*\)$/, "").trim();
      const key = `${titleKey(title)}|${year}`;
      let f = merged.get(key);
      if (!f) merged.set(key, (f = { title, year: Number(year) || 0, cast: new Set() }));
      for (const a of cast.split(";")) if (a.trim()) f.cast.add(normalizeName(a));
    }
    for (const f of merged.values()) {
      this.films.push(f);
      const k = titleKey(f.title);
      this.byTitle.set(k, [...(this.byTitle.get(k) ?? []), f]);
      const m = this.films.length - 1;
      // The verified graph: only real, recorded actors in recorded films (no typed or test names).
      for (const a of f.cast) if (this.names.has(a)) this.graph.add(this.id(a), m);
    }
  }

  private id(a: string) {
    let n = this.ids.get(a);
    if (n === undefined) this.ids.set(a, (n = this.ids.size));
    return n;
  }

  /** Films for a typed movie: one, several (same title, no year given) or none. */
  findFilms(movie: string): Film[] {
    const { title, year } = parseMovie(movie);
    const all = this.byTitle.get(titleKey(title)) ?? [];
    return year === null ? all : all.filter((f) => f.year === year);
  }

  /** Did `from` and `to` both appear in `movie`? */
  link(from: string, movie: string, to: string): LinkCheck {
    const fa = normalizeName(from);
    const ta = normalizeName(to);
    if (fa === ta) return { status: "invalid", reason: "A connection has to lead to a different actor." };
    const { title, year } = parseMovie(movie);
    const films = this.findFilms(movie);
    if (!films.length) {
      const other = this.byTitle.get(titleKey(title));
      if (year !== null && other?.length)
        return { status: "unknown", reason: `Our records have ${other.map(filmLabel).join(", ")}, not a ${year} film of that name.` };
      return { status: "unknown", missing: { kind: "movie", name: title }, reason: `${title} isn't in our film records yet, so this connection can't be checked.` };
    }
    const both = films.filter((f) => f.cast.has(fa) && f.cast.has(ta));
    if (both.length) return { status: "verified", movie: filmLabel(both[0]) };
    if (films.length > 1) return { status: "unknown", reason: `Several films are called ${films[0].title}. Choose the year to check it.` };
    const f = films[0];
    for (const [name, key] of [[from, fa], [to, ta]] as const) {
      const b = this.born.get(key);
      if (b && f.year && b > f.year)
        return { status: "invalid", movie: filmLabel(f), reason: `${this.names.get(key) ?? name} was born in ${b}, after ${filmLabel(f)} was released.` };
    }
    const missing = [[from, fa], [to, ta]].filter(([, k]) => !f.cast.has(k)).map(([n, k]) => this.names.get(k) ?? n);
    const unknownActor = missing.find((n) => !this.names.has(normalizeName(n)));
    if (unknownActor) return { status: "unknown", movie: filmLabel(f), missing: { kind: "actor", name: unknownActor }, reason: `${unknownActor} isn't in our actor records yet, so this connection can't be checked.` };
    return {
      status: "unknown",
      movie: filmLabel(f),
      reason: `Our records for ${filmLabel(f)} list its main cast, which doesn't include ${missing.join(" or ")}.`,
    };
  }

  /** Every connection of a route, from the hole's start actor. */
  route(start: string, steps: { movie: string; actor: string }[]): LinkCheck[] {
    return steps.map((s, i) => this.link(i ? steps[i - 1].actor : start, s.movie, s.actor));
  }

  /**
   * The shortest verified route (fewest strokes) between two actors, by bidirectional
   * breadth-first search over the recorded casts. Deterministic, cached; null when the
   * records hold no route within the connection limit.
   */
  shortest(start: string, target: string, maxStrokes = 10): { movie: string; actor: string }[] | null {
    const a = normalizeName(start);
    const b = normalizeName(target);
    const key = `${a}>${b}`;
    if (this.paths.has(key)) return this.paths.get(key)!;
    const ia = this.ids.get(a);
    const ib = this.ids.get(b);
    const steps = ia === undefined || ib === undefined || ia === ib ? null : this.graph.shortest(ia, ib, maxStrokes);
    const names = [...this.ids.keys()];
    const out = steps?.length ? steps.map((s) => ({ movie: filmLabel(this.films[s.movie]), actor: this.names.get(names[s.actor]) ?? names[s.actor] })) : null;
    if (this.paths.size > 2000) this.paths.clear();
    this.paths.set(key, out);
    return out;
  }
}

let active: Verifier | null = null;
/** The Worker registers the verifier built from the bundled records (tests may use their own). */
export const useVerifier = (v: Verifier | null) => (active = v);
export const verifier = () => active;
