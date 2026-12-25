/**
 * Permanent results: what a finished game means for one player, read from the
 * game room's own state (never from the player's device). The Worker sends
 * these to Supabase (public.record_game). attempt_key makes each one unique,
 * so recording the same game twice changes nothing.
 */
import { holeKey } from "./contrib";
import { activePlayers, isMatchPlay, leaderboard, matchView, type GameState } from "./game";
import { finalStrokes, type HoleResult } from "./route";

export interface HoleRecord {
  hole_number: number;
  start_actor: string;
  target_actor: string;
  par: number;
  strokes: number;
  status: "completed" | "gave-up" | "incomplete" | "rejected";
  connections: number;
}
export interface GameRecord {
  attempt_key: string;
  mode: "quick" | "daily" | "golf" | "duel" | "live_golf" | "match" | "course";
  room_code: string;
  round: number;
  course_code: string | null;
  course_version: string | null;
  official: boolean;
  daily_number: number | null;
  challenge_key: string | null;
  difficulty: string;
  category: string;
  timer_seconds: number;
  hole_count: number;
  strokes: number;
  par: number;
  completed: boolean;
  players: number;
  rank: number | null;
  outcome: "win" | "loss" | "halved" | "tie" | null;
  competitive: boolean;
  started_at: string;
  finished_at: string;
  holes: HoleRecord[];
  record_set: boolean;
  new_connections: number;
}

const statusOf = (r: HoleResult): HoleRecord["status"] => (r.resolution === "rejected" ? "rejected" : r.status === "completed" ? "completed" : r.status);

function holeRecord(s: GameState, i: number, pid: string): HoleRecord | null {
  const r = s.results[i]?.[pid];
  const h = s.course[i];
  if (!r || !h) return null;
  return {
    hole_number: i + 1,
    start_actor: h.start,
    target_actor: h.target,
    par: h.par,
    strokes: finalStrokes(r),
    status: statusOf(r),
    connections: r.status === "completed" && r.route ? r.route.length : 0,
  };
}

/** Records from the connection database for a player's holes (provisional by nature). */
function atlasFlags(s: GameState, pid: string, indexes: number[]) {
  let record_set = false;
  let new_connections = 0;
  for (const i of indexes) {
    const a = s.atlas?.records[holeKey(s, i)]?.players[pid]?.achievements as { record?: boolean; newConnections?: number } | undefined;
    if (a?.record) record_set = true;
    new_connections += a?.newConnections ?? 0;
  }
  return { record_set, new_connections };
}

/**
 * The record for one player: a single challenge (Quick Play, Daily, Duel: give
 * its hole number, once that hole is closed) or a whole golf round (once the
 * round is finished). Null when there is nothing final to record yet.
 */
export function gameRecord(s: GameState, pid: string, opts: { hole?: number; official?: (code: string) => boolean; now?: number } = {}): GameRecord | null {
  const players = activePlayers(s);
  if (!players.some((p) => p.id === pid)) return null;
  const now = new Date(opts.now ?? Date.now()).toISOString();
  const base = {
    room_code: s.code,
    round: s.round,
    difficulty: s.settings.difficulty,
    category: s.settings.category ?? "all",
    timer_seconds: s.settings.timer,
    players: players.length,
    started_at: new Date(s.createdAt).toISOString(),
    finished_at: now,
  };
  const key = `${s.code}-${s.createdAt}:${s.round}`;

  if (s.settings.mode === "quick") {
    const i = (opts.hole ?? 0) - 1;
    const hole = holeRecord(s, i, pid);
    if (!hole) return null;
    // Multiplayer: the hole's best score wins; a shared best is a tie.
    const scores = players.map((p) => s.results[i]?.[p.id]).filter(Boolean).map((r) => finalStrokes(r!));
    const best = Math.min(...scores);
    const outcome = players.length < 2 ? null : hole.strokes > best ? "loss" : scores.filter((n) => n === best).length > 1 ? "tie" : "win";
    return {
      ...base,
      attempt_key: `${key}:${i}:${pid}`,
      mode: s.daily ? "daily" : s.duel ? "duel" : "quick",
      course_code: null,
      course_version: null,
      official: false,
      // A reopened Daily (a second room for the same Daily) is practice: no Daily result, never ranked.
      daily_number: s.dailyReplay ? null : (s.daily ?? null),
      challenge_key: `${hole.start_actor}|${hole.target_actor}|${hole.par}`,
      hole_count: 1,
      strokes: hole.strokes,
      par: hole.par,
      completed: hole.status === "completed",
      rank: players.length < 2 ? null : 1 + scores.filter((n) => n < hole.strokes).length,
      outcome,
      competitive: !s.dailyReplay,
      holes: [hole],
      ...atlasFlags(s, pid, [i]),
    };
  }

  // Golf: the whole round, once finished.
  if (s.phase !== "finished") return null;
  const holes = s.course.map((_, i) => holeRecord(s, i, pid));
  if (holes.some((h) => !h)) return null;
  const board = leaderboard(s);
  const mine = board.find((r) => r.id === pid)!;
  const match = isMatchPlay(s) ? matchView(s)?.result : null;
  const leaders = board.filter((r) => r.rank === 1).length;
  const outcome = match
    ? match.winner === pid ? "win" : match.winner ? "loss" : "halved"
    : players.length < 2 ? null : mine.rank === 1 ? (leaders > 1 ? "tie" : "win") : "loss";
  const ref = s.courseRef;
  const course = ref && !ref.live ? ref : null;
  return {
    ...base,
    attempt_key: `${key}:${pid}`,
    mode: course ? "course" : match || isMatchPlay(s) ? "match" : s.solo ? "golf" : "live_golf",
    course_code: ref?.code ?? null,
    course_version: ref?.version ?? null,
    official: Boolean(ref && opts.official?.(ref.code)),
    daily_number: null,
    challenge_key: null,
    hole_count: holes.length,
    strokes: mine.strokes,
    par: mine.par,
    completed: holes.every((h) => h!.status === "completed"),
    rank: players.length < 2 ? null : mine.rank,
    outcome,
    // A course counts once per player: later rounds on it are practice.
    competitive: course ? course.competitive !== false : true,
    holes: holes as HoleRecord[],
    ...atlasFlags(s, pid, s.course.map((_, i) => i)),
  };
}
