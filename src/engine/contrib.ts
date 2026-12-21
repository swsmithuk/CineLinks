/**
 * What a game room sends to the connection database when a hole closes,
 * and what it keeps of the answer. Pure functions over the game state.
 *
 * Only completed routes are recorded as routes: give-ups, unfinished
 * drafts and anything typed but never submitted are not. Every finished
 * hole is also recorded as an outcome (completed or not), with no route,
 * for completion and give-up rates. Each submission has a stable id, so
 * resending after a retry or reconnection never records it twice.
 */
import type { Achievements, Benchmarks, CreditStatus, HoleOutcome, RouteSubmission } from "./atlas";
import { activePlayers, type GameState } from "./game";

export interface AtlasJob {
  key: string;
  start: string;
  target: string;
  timed: boolean;
  routes: RouteSubmission[];
  outcomes: HoleOutcome[];
}

export interface HoleRecords {
  pair: Pick<Benchmarks, "record" | "shortest"> | null;
  players: Record<string, { personalBest: number | null; achievements: Achievements; status: CreditStatus; routeId: string }>;
}

/** Per game: what has been queued, and the records that came back. */
export interface AtlasState {
  queued: string[];
  queue: AtlasJob[];
  records: Record<string, HoleRecords>;
  /** Route ids rejected by the host, to tell the database (and undo if reversed). */
  disputes: { routeId: string; players: string[]; restore?: boolean }[];
}

export const holeKey = (s: GameState, index: number) => `${s.round}:${index}`;
export const routeId = (s: GameState, index: number, pid: string) => `${s.code}-${s.createdAt}:${s.round}:${index}:${pid}`;

export function modeOf(s: GameState): string {
  if (s.daily) return "daily";
  if (s.courseRef) return "course";
  return s.solo ? s.settings.mode : `live-${s.settings.mode}`;
}

export function refOf(s: GameState): string {
  if (s.daily) return `daily:${s.daily}`;
  if (s.courseRef) return `course:${s.courseRef.code}`;
  return `room:${s.code}:${s.round}`;
}

function atlasState(s: GameState): AtlasState {
  return (s.atlas ??= { queued: [], queue: [], records: {}, disputes: [] });
}

/** Queue every closed hole not yet sent. Returns true if anything was added. */
export function queueClosedHoles(s: GameState, now: number): boolean {
  const st = atlasState(s);
  let added = false;
  for (const [idxText, byPlayer] of Object.entries(s.results)) {
    const idx = Number(idxText);
    const key = holeKey(s, idx);
    if (st.queued.includes(key)) continue;
    const hole = s.course[idx];
    if (!hole) continue;
    const routes: RouteSubmission[] = [];
    const outcomes: HoleOutcome[] = [];
    for (const p of activePlayers(s)) {
      const r = byPlayer[p.id];
      if (!r) continue;
      const id = routeId(s, idx, p.id);
      const base = { player: p.keyHash ?? null, start: hole.start, target: hole.target, par: hole.par, mode: modeOf(s), timed: s.settings.timer > 0, at: now };
      outcomes.push({ ...base, id, status: r.status, strokes: r.strokes });
      if (r.status === "completed" && r.route?.length && r.resolution !== "rejected")
        routes.push({ ...base, id, steps: r.route, ref: refOf(s) });
    }
    st.queued.push(key);
    st.queue.push({ key, start: hole.start, target: hole.target, timed: s.settings.timer > 0, routes, outcomes });
    added = true;
  }
  // Keep the list of sent holes short in long Quick Play sessions.
  if (st.queued.length > 200) st.queued = st.queued.slice(-200);
  return added;
}

/** Store the database's answer for a hole. */
export function applyRecords(
  s: GameState,
  job: AtlasJob,
  answer: { pair?: Benchmarks | null; results?: Record<string, { routeId: string; status: CreditStatus; achievements: Achievements; benchmarks: Benchmarks }> },
) {
  const st = atlasState(s);
  const players: HoleRecords["players"] = {};
  let pair: HoleRecords["pair"] = answer.pair ? { record: answer.pair.record, shortest: answer.pair.shortest } : null;
  for (const r of job.routes) {
    const res = answer.results?.[r.id];
    if (!res) continue;
    const pid = r.id.split(":").pop()!;
    players[pid] = { personalBest: res.benchmarks.personalBest, achievements: res.achievements, status: res.status, routeId: res.routeId };
    pair = { record: res.benchmarks.record, shortest: res.benchmarks.shortest };
  }
  st.records[job.key] = { pair, players };
  // Only the last 30 holes' records are kept in the room.
  const keys = Object.keys(st.records);
  if (keys.length > 30) for (const k of keys.slice(0, keys.length - 30)) delete st.records[k];
}

/** The host rejected a route (or reversed that). */
export function queueDispute(s: GameState, index: number, targetId: string, voters: string[], restore = false) {
  const st = atlasState(s);
  const hashes = voters.map((id) => s.players.find((p) => p.id === id)?.keyHash).filter((h): h is string => Boolean(h));
  st.disputes.push({ routeId: routeId(s, index, targetId), players: [...new Set(hashes)], restore });
}

/**
 * What one player sees of the records for a closed hole: the pairing's
 * record and shortest known route length, their own personal best and
 * achievements, and how reliable each player's route is.
 */
export function recordsView(s: GameState, viewerId: string) {
  const out: Record<number, unknown> = {};
  const st = s.atlas;
  if (!st) return out;
  for (const idxText of Object.keys(s.results)) {
    const idx = Number(idxText);
    const rec = st.records[holeKey(s, idx)];
    if (!rec) continue;
    const mine = rec.players[viewerId];
    out[idx + 1] = {
      record: rec.pair?.record ?? null,
      shortest: rec.pair?.shortest ?? null,
      mine: mine ? { personalBest: mine.personalBest, achievements: mine.achievements, status: mine.status } : null,
      status: Object.fromEntries(Object.entries(rec.players).map(([pid, p]) => [pid, p.status])),
    };
  }
  return out;
}
