import { normalizeName } from "./actors";
import { RULES, scoreName } from "./config";

/** One connection: a movie both actors appeared in, and the co-star reached. */
export interface Step {
  movie: string;
  actor: string;
}

export type RouteCheck =
  | { ok: true; route: Step[]; complete: boolean; strokes: number }
  | { ok: false; error: string };

/**
 * Clean and check a route sent by a player. The server never trusts the
 * client: lengths, types and step counts are all checked here.
 * A route is complete when its last actor is the hole's target.
 */
export function checkRoute(raw: unknown, target: string): RouteCheck {
  if (!Array.isArray(raw)) return { ok: false, error: "Route must be a list of connections" };
  if (raw.length === 0) return { ok: false, error: "Add at least one connection" };
  if (raw.length > RULES.maxConnections)
    return { ok: false, error: `Routes are limited to ${RULES.maxConnections} connections` };
  const route: Step[] = [];
  for (const [i, s] of raw.entries()) {
    if (!s || typeof s !== "object") return { ok: false, error: `Connection ${i + 1} is not valid` };
    const movie = cleanEntry((s as Step).movie);
    const actor = cleanEntry((s as Step).actor);
    if (!movie) return { ok: false, error: `Connection ${i + 1} needs a movie` };
    if (!actor) return { ok: false, error: `Connection ${i + 1} needs an actor` };
    route.push({ movie, actor });
  }
  const complete = normalizeName(route[route.length - 1].actor) === normalizeName(target);
  return { ok: true, route, complete, strokes: route.length };
}

export function cleanEntry(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, RULES.maxEntryLength);
}

export function cleanName(v: unknown): string {
  return cleanEntry(v).slice(0, RULES.maxNameLength);
}

export type HoleStatus = "completed" | "incomplete" | "gave-up";

export interface HoleResult {
  status: HoleStatus;
  route: Step[] | null;
  /** Strokes before any host correction. */
  strokes: number;
  /** Set when the host corrects a score after a dispute. */
  override?: number;
  /** True when the server submitted for the player (timer ran out, host ended the hole). */
  auto?: boolean;
  disputedBy?: string[];
  resolution?: "upheld" | "rejected" | "adjusted";
  /** Each connection checked against the film records: v verified, u unknown (never invalid:
   *  those are refused). Absent in older rooms or without records. */
  checks?: ("v" | "u")[];
  /** True when every connection was verified by the film records. */
  verified?: boolean;
  /** The fewest strokes the film records can verify for this pairing (absent when none is known). */
  best?: number;
  /** Active playing time on the hole (ms), measured by the server from the hole's start (or the
   *  player's own start) to the result, capped at the hole's time limit. Absent in older rooms. */
  ms?: number;
}

export function finalStrokes(r: HoleResult): number {
  return r.override ?? r.strokes;
}

export function resultFor(route: Step[] | null, opts: { gaveUp?: boolean; auto?: boolean } = {}): HoleResult {
  if (route && route.length && route.length <= RULES.maxConnections) {
    return { status: "completed", route, strokes: route.length, auto: opts.auto || undefined };
  }
  return {
    status: opts.gaveUp ? "gave-up" : "incomplete",
    route: null,
    strokes: RULES.incompletePenalty,
    auto: opts.auto || undefined,
  };
}

export function describe(r: HoleResult, par: number): string {
  const strokes = finalStrokes(r);
  if (r.resolution === "rejected") return "Route rejected";
  return scoreName(strokes, par, r.status === "completed" || r.override !== undefined);
}
