/**
 * The authoritative game engine. Pure state and functions, no Cloudflare
 * code, so every rule can be unit-tested. The GameRoom Durable Object
 * stores this state and calls these functions when players act.
 */
import { cleanCategory, inCategory, type Category } from "./categories";
import type { Actor } from "./actors";
import { AWAY_GRACE_MS, RULES, type Difficulty, type Mode, type Par } from "./config";
import { dailyHole, generateCourse, holeCount, type Hole, type Rng } from "./course";
import { normalizeName } from "./actors";
import { BEGINNER_PAIRS, BEGINNER_PAR } from "./beginner";
import { verifier } from "./verify";
import { queueDispute, recordsView, type AtlasState } from "./contrib";
import { matchState, type MatchPlayer, type MatchState } from "./match";
import { checkRoute, cleanEntry, finalStrokes, resultFor, describe, type HoleResult, type Step } from "./route";

export type Phase = "lobby" | "playing" | "reveal" | "finished";

export interface Settings {
  mode: Mode;
  difficulty: Difficulty;
  /** Seconds per hole; 0 means untimed. */
  timer: number;
  /** Actor category for random starting and target actors ("all" when missing: rooms from before categories). */
  category?: Category;
  /** Golf scoring: total strokes (default) or two-player match play. */
  format?: Format;
  /** Live stroke play with friends: also rank by net scores (handicaps locked and applied by the database). */
  handicap?: boolean;
}
export type Format = "stroke" | "match";

export interface Player {
  id: string;
  name: string;
  token: string;
  joinedAt: number;
  removed?: boolean;
  /** Hash of the device's player key, for personal records. Never sent to other players. */
  keyHash?: string;
}

export interface GameState {
  code: string;
  solo: boolean;
  createdAt: number;
  phase: Phase;
  hostId: string;
  /** When the host's last connection closed; used to let others claim host. */
  hostLostAt: number | null;
  settings: Settings;
  players: Player[];
  round: number;
  course: Hole[];
  holeIndex: number;
  holeStartedAt: number | null;
  deadline: number | null;
  /** Best completed route each player has saved on the current hole. */
  drafts: Record<string, Step[]>;
  /** Each player's unfinished connections on the open hole, so another device can carry on. Never scored or shown to others. */
  partial?: Record<string, Step[]>;
  /** Locked results on the current hole. */
  submissions: Record<string, HoleResult>;
  /** Results of closed holes, by hole index then player id. */
  results: Record<number, Record<string, HoleResult>>;
  /** When each disconnected player's last connection closed. */
  awayAt?: Record<string, number>;
  /** Set for a Daily Challenge room: the challenge number. */
  daily?: number;
  /** Solo Quick Play: pairs swapped for a new one after a connection was started (kept apart from results). */
  skips?: number;
  /** Course Challenge: the published course this room plays, hole for hole. */
  fixed?: Hole[];
  /** The saved course being played. `live`: a multiplayer round on it, not a leaderboard attempt. */
  courseRef?: { code: string; name: string; attemptId: string; live?: boolean; competitive?: boolean; version?: string };
  /** Connection database: holes sent, records received. */
  atlas?: AtlasState;
  /** Set once a finished solo golf round has been published as a course. */
  sharedAs?: string;
  /** Quick Duel: one pairing for everyone. See DuelStyle. */
  duel?: { style: DuelStyle; players: number };
  /** Turn-based duels: when each player started the open hole (their own clock). */
  begun?: Record<string, number>;
  /**
   * A timed solo course round: its first hole waits for the player to press Play. Until then the
   * actors stay on the server (the player sees only their initials) and no clock runs.
   */
  holdFirst?: boolean;
  /** The open hole is waiting for Play (holdFirst, hole 1). */
  held?: boolean;
  /** A Daily room opened after this player's first one for the same Daily: practice, never ranked. */
  dailyReplay?: boolean;
}

/** Initials for a concealed actor: the same as the cards' monogram ("Tom Hanks" → "TH"). */
export function initialsOf(name: string): string {
  const parts = String(name).replace(/[^\p{L}\p{N} '-]/gu, "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/**
 * Quick Duel styles. "live": everyone plays the same hole at the same time.
 * "async": a shared challenge; each player plays when they like, on their
 * own clock, joining by link until the duel is full. "pass": Pass & Play,
 * the players take turns on one device. In every style routes and scores
 * stay hidden until all the duel's players have finished.
 */
export type DuelStyle = "live" | "async" | "pass";
export const DUEL_STYLES: DuelStyle[] = ["live", "async", "pass"];
export const turnBased = (s: GameState) => s.duel?.style === "async" || s.duel?.style === "pass";
/** When a turn-based player's clock runs out, or null (untimed, or not started). */
export function personalDeadline(s: GameState, pid: string): number | null {
  const t = s.begun?.[pid];
  return t !== undefined && s.settings.timer > 0 ? t + s.settings.timer * 1000 : null;
}
/** Players a turn-based duel waits for (its size); 0 for every other game. */
const duelSize = (s: GameState) => (turnBased(s) ? s.duel!.players : 0);

export type Outcome = { ok: true } | { ok: false; error: string };
const ok: Outcome = { ok: true };
const fail = (error: string): Outcome => ({ ok: false, error });

/** How long a disconnected host keeps the role before another player may claim it. */
export const HOST_CLAIM_DELAY_MS = 30_000;

export function defaultSettings(): Settings {
  return { mode: "nine", difficulty: "medium", timer: 0 };
}

export function sanitizeSettings(raw: unknown, base: Settings = defaultSettings()): Settings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Settings>;
  const modes: Mode[] = ["quick", "nine", "eighteen"];
  const diffs: Difficulty[] = ["easy", "medium", "hard"];
  if ((r.difficulty as string) === "standard") r.difficulty = "medium"; // old name
  return {
    mode: modes.includes(r.mode as Mode) ? (r.mode as Mode) : base.mode,
    difficulty: diffs.includes(r.difficulty as Difficulty) ? (r.difficulty as Difficulty) : base.difficulty,
    timer: (RULES.timerOptions as readonly number[]).includes(Number(r.timer)) ? Number(r.timer) : base.timer,
    category: r.category === undefined ? (base.category ?? "all") : cleanCategory(r.category),
    format: r.format === "match" || r.format === "stroke" ? r.format : (base.format ?? "stroke"),
    handicap: (r.handicap === undefined ? base.handicap === true : r.handicap === true) && r.format !== "match" && (r.mode ?? base.mode) !== "quick",
  };
}

export function createState(
  code: string,
  settings: Settings,
  solo: boolean,
  now: number,
  daily?: number,
): GameState {
  return {
    daily: daily || undefined,
    awayAt: {},
    code,
    solo,
    createdAt: now,
    phase: "lobby",
    hostId: "",
    hostLostAt: null,
    settings,
    players: [],
    round: 1,
    course: [],
    holeIndex: 0,
    holeStartedAt: null,
    deadline: null,
    drafts: {},
    submissions: {},
    results: {},
  };
}

export const activePlayers = (s: GameState) => s.players.filter((p) => !p.removed);
export const findPlayer = (s: GameState, id: string) => s.players.find((p) => p.id === id && !p.removed);
export const currentHole = (s: GameState): Hole | undefined => s.course[s.holeIndex];

function uniqueName(s: GameState, name: string): string {
  const taken = new Set(activePlayers(s).map((p) => p.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n++) {
    const candidate = `${name.slice(0, RULES.maxNameLength - 3)} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export function addPlayer(
  s: GameState,
  name: string,
  id: string,
  token: string,
  now: number,
  keyHash?: string,
): { ok: true; player: Player } | { ok: false; error: string } {
  // A shared challenge takes players while its hole is open, until it is full.
  const lateJoin = turnBased(s) && s.phase === "playing";
  if (s.phase !== "lobby" && !lateJoin) return { ok: false, error: "This game has already started" };
  if (!name) return { ok: false, error: "Please enter your name" };
  if (activePlayers(s).length >= (s.solo ? 1 : duelSize(s) || RULES.maxPlayers)) return { ok: false, error: "This room is full" };
  const player: Player = { id, name: uniqueName(s, name), token, joinedAt: now };
  if (keyHash) player.keyHash = keyHash;
  s.players.push(player);
  if (!s.hostId) s.hostId = id;
  // Counted as away until their device connects.
  (s.awayAt ??= {})[id] = now;
  return { ok: true, player };
}

function requireHost(s: GameState, actorId: string): Outcome {
  return s.hostId === actorId ? ok : fail("Only the host can do that");
}

export function updateSettings(s: GameState, actorId: string, raw: unknown): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (s.phase !== "lobby") return fail("Settings can only be changed in the lobby");
  if (s.fixed?.length) return fail("This round uses the course's own settings");
  s.settings = sanitizeSettings(raw, s.settings);
  return ok;
}

export function startGame(
  s: GameState,
  actorId: string,
  actors: Actor[],
  rng: Rng,
  now: number,
  challenge?: unknown,
): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (s.phase !== "lobby") return fail("The game has already started");
  if (!activePlayers(s).length) return fail("No players in the room");
  if (isMatchPlay(s) && activePlayers(s).length !== 2) return fail("Match play is for exactly two players");
  if (s.fixed?.length) {
    s.course = s.fixed.map((h) => ({ ...h }));
  } else if (s.daily) {
    s.course = [dailyHole(actors, s.daily)];
  } else if (s.settings.mode === "quick") {
    const hole = quickHole(s, actors, rng, challenge, 1);
    if ("error" in hole) return fail(hole.error);
    s.course = [hole];
  } else {
    s.course = generateCourse(inCategory(actors, s.settings.category), s.settings.mode, s.settings.difficulty, rng);
  }
  s.results = {};
  s.holeIndex = 0;
  beginHole(s, now);
  return ok;
}

/**
 * Quick Play: one challenge at a time. The host either asks for a random
 * pair (drawn like a golf hole, by difficulty) or names both actors, to
 * set friends a specific challenge. Names outside the dataset are allowed.
 */
export const QUICK_PARS: Par[] = [4, 5, 6, 7];

function quickHole(s: GameState, actors: Actor[], rng: Rng, raw: unknown, number: number): Hole | { error: string } {
  const spec = (raw && typeof raw === "object" ? raw : { kind: "random" }) as {
    kind?: string;
    start?: unknown;
    target?: unknown;
    par?: unknown;
  };
  if (spec.kind === "custom") {
    const canonical = new Map(actors.map((a) => [normalizeName(a.name), a.name]));
    const tidy = (v: unknown) => {
      const name = cleanEntry(v);
      return canonical.get(normalizeName(name)) ?? name;
    };
    const start = tidy(spec.start);
    const target = tidy(spec.target);
    if (!start || !target) return { error: "Enter both a start actor and a target actor" };
    if (normalizeName(start) === normalizeName(target)) return { error: "Start and target must be different actors" };
    const par = QUICK_PARS.includes(Number(spec.par) as Par) ? (Number(spec.par) as Par) : 6;
    return { number, par, start, target, custom: true };
  }
  // A first-ever practice hole: a friendly pair at a generous par, only as the opening
  // hole of a solo practice (never a duel, Daily, course or competitive game).
  if (spec.kind === "beginner" && s.solo && !s.daily && !s.duel && !s.fixed?.length && !s.course.length) {
    const [start, target] = BEGINNER_PAIRS[Math.floor(rng() * BEGINNER_PAIRS.length)];
    return { number, par: BEGINNER_PAR, start, target };
  }
  const pool = inCategory(actors, s.settings.category);
  // Fresh pairings for as long as the pool allows; a very long session starts again.
  let used = s.course.flatMap((h) => [h.start, h.target]);
  if (pool.length - new Set(used).size < 10) used = s.course.slice(-1).flatMap((h) => [h.start, h.target]);
  const [hole] = generateCourse(pool, "quick", s.settings.difficulty, rng, { exclude: used });
  return { ...hole, number };
}

/** Quick Play: the host sets the next challenge after the results. */
export function nextChallenge(
  s: GameState,
  actorId: string,
  actors: Actor[],
  rng: Rng,
  now: number,
  challenge: unknown,
): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (s.settings.mode !== "quick") return fail("Only Quick Play has open-ended challenges");
  if (s.daily) return fail("There is one Daily Challenge a day. Come back tomorrow!");
  if (s.phase !== "reveal") return fail("Finish the current challenge first");
  const hole = quickHole(s, actors, rng, challenge, s.course.length + 1);
  if ("error" in hole) return fail(hole.error);
  s.course.push(hole);
  s.holeIndex = s.course.length - 1;
  beginHole(s, now);
  return ok;
}

/** Solo, open-ended Quick Play only: never ranked, never a fixed or shared challenge. */
export const canSwapPair = (s: GameState) =>
  s.solo && s.settings.mode === "quick" && !s.daily && !s.duel && !s.fixed?.length && s.phase === "playing" && !currentHole(s)?.custom;

/**
 * Solo Quick Play: swap the open pair for a new random one with the same category,
 * difficulty and timer. Before any connection it's a shuffle; afterwards a skip, which
 * is counted on its own. Either way the pair gets no result, so no score and no XP.
 */
export function swapPair(s: GameState, playerId: string, actors: Actor[], rng: Rng, now: number, skip: boolean): Outcome {
  const can = requirePlaying(s, playerId);
  if (!can.ok) return can;
  if (!canSwapPair(s)) return fail("This challenge can't be shuffled or skipped");
  const hole = quickHole(s, actors, rng, { kind: "random" }, s.holeIndex + 1);
  if ("error" in hole) return fail(hole.error);
  s.course[s.holeIndex] = hole;
  if (skip) s.skips = (s.skips ?? 0) + 1;
  beginHole(s, now);
  return ok;
}

/** Quick Play: the host ends the session and shows the final standings. */
export function endSession(s: GameState, actorId: string): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (s.phase !== "reveal") return fail("Finish the current challenge first");
  s.phase = "finished";
  return ok;
}

function beginHole(s: GameState, now: number) {
  s.phase = "playing";
  s.drafts = {};
  s.partial = {};
  s.submissions = {};
  s.holeStartedAt = now;
  // Turn-based duels: each player's clock starts when they begin (beginTurn).
  s.deadline = s.settings.timer > 0 && !turnBased(s) ? now + s.settings.timer * 1000 : null;
  if (turnBased(s)) s.begun = {};
  // The first hole of a timed course round waits for Play: actors and clock start together.
  s.held = Boolean(s.holdFirst && s.holeIndex === 0);
  if (s.held) {
    s.holeStartedAt = null;
    s.deadline = null;
  }
}

/** Turn-based duel: the player starts the hole; only now do they see the pairing and their clock runs. */
export function beginTurn(s: GameState, playerId: string, now: number): Outcome {
  // A held first hole: Play reveals the actors and starts the clock, once (a refresh never restarts it).
  if (s.held && s.phase === "playing") {
    if (!findPlayer(s, playerId)) return fail("You are not in this game");
    s.held = false;
    s.holeStartedAt = now;
    s.deadline = s.settings.timer > 0 ? now + s.settings.timer * 1000 : null;
    return ok;
  }
  if (!turnBased(s)) return fail("Everyone starts together in this game");
  if (s.phase !== "playing") return fail("No hole is in play");
  if (!findPlayer(s, playerId)) return fail("You are not in this game");
  (s.begun ??= {})[playerId] ??= now;
  return ok;
}

function requirePlaying(s: GameState, playerId: string): Outcome {
  if (s.phase !== "playing") return fail("No hole is in play");
  if (!findPlayer(s, playerId)) return fail("You are not in this game");
  if (turnBased(s) && s.begun?.[playerId] === undefined) return fail("Start your turn first");
  if (s.held) return fail("Press Play to start the hole");
  if (s.submissions[playerId]) return fail("Your route for this hole is already locked in");
  return ok;
}

/**
 * Keep a completed route as a fallback while the player looks for a
 * shorter one. Only the best (fewest strokes) is kept.
 */
/** Keep a player's unfinished connections (autosaved), for resuming on another device. */
export function saveProgress(s: GameState, playerId: string, raw: unknown): Outcome {
  const can = requirePlaying(s, playerId);
  if (!can.ok) return can;
  s.partial ??= {};
  if (!Array.isArray(raw) || raw.length === 0) {
    delete s.partial[playerId];
    return ok;
  }
  const check = checkRoute(raw, currentHole(s)!.target);
  if (!check.ok) return fail(check.error);
  s.partial[playerId] = check.route;
  return ok;
}

/** A connection the film records prove impossible is refused, so it can be corrected first. */
function refuseInvalid(s: GameState, route: Step[]): Outcome {
  const checks = verifier()?.route(currentHole(s)!.start, route) ?? [];
  const bad = checks.findIndex((c) => c.status === "invalid");
  return bad < 0 ? ok : fail(`Connection ${bad + 1} isn't possible: ${checks[bad].reason} Fix it and try again.`);
}
/** A result with each connection's check: verified only when every connection is. */
function checked(s: GameState, r: HoleResult): HoleResult {
  const v = verifier();
  if (!v) return r;
  const hole = currentHole(s)!;
  const shortest = v.shortest(hole.start, hole.target, RULES.maxConnections);
  const best = shortest ? { best: shortest.length } : {};
  if (!r.route?.length) return { ...r, ...best };
  const checks = v.route(hole.start, r.route);
  if (checks.some((c) => c.status === "invalid")) return { ...resultFor(null, { auto: r.auto }), ...best }; // never scored as a route
  return { ...r, ...best, checks: checks.map((c) => (c.status === "verified" ? "v" : "u")), verified: checks.every((c) => c.status === "verified") };
}

/** A Perfect Connection: a completed, fully verified route as short as the shortest verified one. */
export const isPerfect = (r: HoleResult | undefined) =>
  !!r && r.status === "completed" && r.resolution !== "rejected" && r.verified === true && typeof r.best === "number" && finalStrokes(r) === r.best;
/** Counts towards Perfect Connection statistics: completed, verified, with a known shortest route. */
export const perfectEligible = (r: HoleResult | undefined) =>
  !!r && r.status === "completed" && r.resolution !== "rejected" && r.verified === true && typeof r.best === "number";

export function saveRoute(s: GameState, playerId: string, raw: unknown): Outcome {
  const can = requirePlaying(s, playerId);
  if (!can.ok) return can;
  const check = checkRoute(raw, currentHole(s)!.target);
  if (!check.ok) return fail(check.error);
  if (!check.complete) return fail("Only completed routes can be saved: finish on the target actor");
  const refused = refuseInvalid(s, check.route);
  if (!refused.ok) return refused;
  const prev = s.drafts[playerId];
  if (!prev || check.route.length <= prev.length) s.drafts[playerId] = check.route;
  return ok;
}

/** Lock in a route. With no route given, the best saved route is used. */
export function submitRoute(s: GameState, playerId: string, raw: unknown, now: number): Outcome {
  const can = requirePlaying(s, playerId);
  if (!can.ok) return can;
  let route: Step[] | undefined;
  if (raw === undefined || raw === null) {
    route = s.drafts[playerId];
    if (!route) return fail("You have no saved route to submit");
  } else {
    const check = checkRoute(raw, currentHole(s)!.target);
    if (!check.ok) return fail(check.error);
    if (!check.complete) return fail("Your route must finish on the target actor");
    route = check.route;
  }
  const refused = refuseInvalid(s, route);
  if (!refused.ok) return refused;
  s.submissions[playerId] = timed(s, playerId, checked(s, resultFor(route)), now);
  maybeCloseHole(s, now);
  return ok;
}

export function giveUp(s: GameState, playerId: string, now: number): Outcome {
  const can = requirePlaying(s, playerId);
  if (!can.ok) return can;
  s.submissions[playerId] = timed(s, playerId, resultFor(null, { gaveUp: true }), now);
  maybeCloseHole(s, now);
  return ok;
}

/** When the player's clock on the open hole started: their own start in turn-based duels. */
function holeStart(s: GameState, playerId: string): number | null {
  return turnBased(s) ? (s.begun?.[playerId] ?? null) : s.holeStartedAt;
}

/** A result stamped with the player's active time on the hole (never more than the time limit). */
function timed(s: GameState, playerId: string, r: HoleResult, now: number): HoleResult {
  const start = holeStart(s, playerId);
  if (start === null) return r;
  const cap = s.settings.timer > 0 ? s.settings.timer * 1000 : Infinity;
  return { ...r, ms: Math.max(0, Math.min(now - start, cap)) };
}

/** A player's total active playing time in whole seconds, or null when any hole has no time (older rooms). */
export function activeSeconds(s: GameState, playerId: string): number | null {
  let ms = 0;
  for (let i = 0; i < s.course.length; i++) {
    const r = s.results[i]?.[playerId];
    if (!r) continue;
    if (typeof r.ms !== "number") return null;
    ms += r.ms;
  }
  return Math.round(ms / 1000);
}

/** Score first, then the faster active time; a missing time ranks after a known one. */
export const byScoreThenTime = (a: { strokes: number; secs: number | null }, b: { strokes: number; secs: number | null }) =>
  a.strokes - b.strokes || (a.secs ?? Infinity) - (b.secs ?? Infinity) || 0;
export const sameScoreAndTime = (a: { strokes: number; secs: number | null }, b: { strokes: number; secs: number | null }) =>
  a.strokes === b.strokes && a.secs === b.secs;

export function maybeCloseHole(s: GameState, now: number) {
  if (s.phase !== "playing") return;
  if (activePlayers(s).length < duelSize(s)) return; // a shared challenge waits until it is full
  const waiting = activePlayers(s).filter((p) => !s.submissions[p.id]);
  if (waiting.length === 0) closeHole(s, now);
}

/**
 * End the current hole. Anyone who has not submitted gets their best saved
 * route, or the incomplete penalty if they have none.
 */
export function closeHole(s: GameState, now: number) {
  if (s.phase !== "playing") return;
  for (const p of activePlayers(s)) {
    if (!s.submissions[p.id]) s.submissions[p.id] = timed(s, p.id, checked(s, resultFor(s.drafts[p.id] ?? null, { auto: true })), now);
  }
  s.results[s.holeIndex] = s.submissions;
  s.submissions = {};
  s.drafts = {};
  s.deadline = null;
  s.phase = "reveal";
}

/** A player's device connected or disconnected. */
export function markConnection(s: GameState, playerId: string, connected: boolean, now: number) {
  s.awayAt ??= {};
  if (connected) delete s.awayAt[playerId];
  else if (s.awayAt[playerId] === undefined) s.awayAt[playerId] = now;
}

/**
 * Disconnected players must not hold a hole up for ever. Once everyone
 * still connected has finished, and the players still to finish have all
 * been gone for AWAY_GRACE_MS, the hole closes (they get their best saved
 * route, or the penalty). Returns true if the hole was closed.
 */
export function closeIfAbandoned(s: GameState, connected: Set<string>, now: number): boolean {
  const due = abandonCheckAt(s, connected);
  if (due === null || now < due) return false;
  closeHole(s, now);
  return true;
}

/** When closeIfAbandoned would next close the hole, or null if it would not. */
export function abandonCheckAt(s: GameState, connected: Set<string>): number | null {
  // Untimed rounds wait for every player: the host can end the hole or remove someone.
  if (s.phase !== "playing" || s.solo || !s.settings.timer || turnBased(s)) return null;
  const players = activePlayers(s);
  if (!players.some((p) => connected.has(p.id))) return null; // nobody left to play on
  const waiting = players.filter((p) => !s.submissions[p.id]);
  if (!waiting.length || waiting.some((p) => connected.has(p.id))) return null;
  let latest = 0;
  for (const p of waiting) {
    const away = s.awayAt?.[p.id];
    if (away === undefined) return null;
    latest = Math.max(latest, away + AWAY_GRACE_MS);
  }
  return latest;
}

/** The next time a hole clock runs out, or null. */
export function nextDeadline(s: GameState): number | null {
  if (s.phase !== "playing") return null;
  if (!turnBased(s)) return s.deadline;
  const due = activePlayers(s)
    .filter((p) => !s.submissions[p.id])
    .map((p) => personalDeadline(s, p.id))
    .filter((t): t is number => t !== null);
  return due.length ? Math.min(...due) : null;
}

/** Called when the timer alarm fires. Returns true if the hole was closed. */
export function onDeadline(s: GameState, now: number): boolean {
  if (s.phase === "playing" && turnBased(s)) {
    // Each player whose own clock ran out keeps their best saved route, or takes the penalty.
    let changed = false;
    for (const p of activePlayers(s)) {
      const due = personalDeadline(s, p.id);
      if (due !== null && now >= due && !s.submissions[p.id]) {
        s.submissions[p.id] = timed(s, p.id, checked(s, resultFor(s.drafts[p.id] ?? null, { auto: true })), now);
        changed = true;
      }
    }
    if (changed) maybeCloseHole(s, now);
    return changed;
  }
  if (s.phase === "playing" && s.deadline !== null && now >= s.deadline) {
    closeHole(s, now);
    return true;
  }
  return false;
}

export function endHole(s: GameState, actorId: string, now: number): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (s.phase !== "playing") return fail("No hole is in play");
  if (s.held) return fail("Press Play to start the hole");
  closeHole(s, now);
  return ok;
}

export function advance(s: GameState, actorId: string, now: number): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (s.phase !== "reveal") return fail("Finish the current hole first");
  if (s.settings.mode === "quick") return fail("Choose the next challenge, or end the session");
  if (s.holeIndex + 1 >= s.course.length) {
    s.phase = "finished";
  } else {
    s.holeIndex += 1;
    beginHole(s, now);
  }
  return ok;
}

export function dispute(s: GameState, actorId: string, targetId: string): Outcome {
  if (s.phase !== "reveal") return fail("Routes can only be disputed while results are shown");
  if (!findPlayer(s, actorId)) return fail("You are not in this game");
  if (actorId === targetId) return fail("You cannot dispute your own route");
  const r = s.results[s.holeIndex]?.[targetId];
  if (!r || r.status !== "completed") return fail("There is no route to dispute");
  r.disputedBy = Array.from(new Set([...(r.disputedBy ?? []), actorId]));
  return ok;
}

/**
 * Host decision on a route: uphold it, reject it (incomplete penalty),
 * or set the strokes by hand.
 */
export function resolveDispute(
  s: GameState,
  actorId: string,
  targetId: string,
  decision: unknown,
  strokes?: unknown,
): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (s.phase !== "reveal") return fail("Scores can only be corrected while results are shown");
  const r = s.results[s.holeIndex]?.[targetId];
  if (!r) return fail("No result for that player");
  const wasRejected = r.resolution === "rejected";
  if (decision === "upheld") {
    delete r.override;
    r.resolution = "upheld";
  } else if (decision === "rejected") {
    r.override = RULES.incompletePenalty;
    r.resolution = "rejected";
  } else if (decision === "adjusted") {
    const n = Math.round(Number(strokes));
    if (!Number.isFinite(n) || n < 1 || n > RULES.incompletePenalty)
      return fail(`Strokes must be between 1 and ${RULES.incompletePenalty}`);
    r.override = n;
    r.resolution = "adjusted";
  } else return fail("Unknown decision");
  // Tell the connection database: a rejected route stops counting for records.
  if (decision === "rejected" && !wasRejected && r.route)
    queueDispute(s, s.holeIndex, targetId, [...(r.disputedBy ?? []), actorId]);
  else if (decision !== "rejected" && wasRejected && r.route) queueDispute(s, s.holeIndex, targetId, [], true);
  r.disputedBy = [];
  return ok;
}

export function removePlayer(s: GameState, actorId: string, targetId: string, now: number): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (targetId === actorId) return fail("The host cannot remove themselves");
  const p = findPlayer(s, targetId);
  if (!p) return fail("No such player");
  if (s.phase === "lobby") s.players = s.players.filter((x) => x.id !== targetId);
  else p.removed = true;
  delete s.drafts[targetId];
  delete s.submissions[targetId];
  maybeCloseHole(s, now);
  return ok;
}

export function transferHost(s: GameState, actorId: string, targetId: string): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (!findPlayer(s, targetId)) return fail("No such player");
  s.hostId = targetId;
  s.hostLostAt = null;
  return ok;
}

/** Any player may take over as host once the host has been gone a while. */
export function claimHost(s: GameState, actorId: string, hostConnected: boolean, now: number): Outcome {
  if (!findPlayer(s, actorId)) return fail("You are not in this game");
  if (s.hostId === actorId) return ok;
  if (hostConnected || s.hostLostAt === null || now - s.hostLostAt < HOST_CLAIM_DELAY_MS)
    return fail("The host is still here");
  s.hostId = actorId;
  s.hostLostAt = null;
  return ok;
}

export function playAgain(s: GameState, actorId: string): Outcome {
  const host = requireHost(s, actorId);
  if (!host.ok) return host;
  if (s.phase !== "finished") return fail("Finish this round first");
  if (s.courseRef && !s.courseRef.live) return fail("Start a new attempt from the course page");
  s.players = activePlayers(s);
  s.phase = "lobby";
  s.course = [];
  s.results = {};
  s.holeIndex = 0;
  s.deadline = null;
  s.holeStartedAt = null;
  s.round += 1;
  return ok;
}

export interface Standing {
  id: string;
  name: string;
  strokes: number;
  par: number;
  toPar: number;
  holes: (number | null)[];
  rank: number;
  /** Total active playing time (s); null when unknown. The tiebreak on equal strokes. */
  secs: number | null;
}

export function leaderboard(s: GameState): Standing[] {
  const rows = activePlayers(s).map((p) => {
    let strokes = 0;
    let par = 0;
    const holes = s.course.map((h, i) => {
      const r = s.results[i]?.[p.id];
      if (!r) return null;
      const n = finalStrokes(r);
      strokes += n;
      par += h.par;
      return n;
    });
    return { id: p.id, name: p.name, strokes, par, toPar: strokes - par, holes, rank: 0, secs: activeSeconds(s, p.id) };
  });
  rows.sort((a, b) => byScoreThenTime(a, b) || a.name.localeCompare(b.name));
  rows.forEach((r, i) => (r.rank = i > 0 && sameScoreAndTime(r, rows[i - 1]) ? rows[i - 1].rank : i + 1));
  return rows;
}

/**
 * What one player is allowed to see. Future holes, other players' saved
 * routes and other players' submissions for the open hole are never sent.
 */
export function viewFor(s: GameState, viewerId: string, connected: Set<string>, now: number) {
  const hole = currentHole(s);
  const showCurrent = s.phase !== "lobby" && hole;
  // Turn-based duel: the pairing stays hidden until the player starts their turn.
  // A held first hole: likewise hidden (only the initials are sent) until Play.
  const waitingTurn = s.phase === "playing" && ((turnBased(s) && s.begun?.[viewerId] === undefined) || Boolean(s.held));
  const revealedHoles = s.phase === "lobby" ? [] : s.course.slice(0, s.holeIndex + (waitingTurn ? 0 : 1));
  const results: Record<number, Record<string, HoleResult & { label: string }>> = {};
  for (const [idx, byPlayer] of Object.entries(s.results)) {
    const par = s.course[Number(idx)]?.par ?? 6;
    results[Number(idx) + 1] = Object.fromEntries(
      Object.entries(byPlayer).map(([pid, r]) => [pid, { ...r, label: describe(r, par) }]),
    );
  }
  const totalHoles =
    s.settings.mode === "quick" ? s.course.length : s.phase === "lobby" ? holeCount(s.settings.mode) : s.course.length;
  return {
    type: "state" as const,
    serverNow: now,
    you: { id: viewerId, isHost: s.hostId === viewerId },
    room: {
      code: s.code,
      solo: s.solo,
      daily: s.daily ?? null,
      canSwap: canSwapPair(s),
      skips: s.skips ?? 0,
      course: s.courseRef ? { code: s.courseRef.code, name: s.courseRef.name, live: Boolean(s.courseRef.live) } : null,
      duel: s.duel ?? null,
      phase: s.phase,
      round: s.round,
      settings: s.settings,
      hostId: s.hostId,
      hostConnected: connected.has(s.hostId),
      hostClaimableAt:
        s.hostLostAt !== null && !connected.has(s.hostId) ? s.hostLostAt + HOST_CLAIM_DELAY_MS : null,
      totalHoles,
      coursePar: s.course.reduce((n, h) => n + h.par, 0),
      // Every hole's par from the start (pars are set with the course; the actors stay hidden).
      pars: s.course.map((h) => h.par),
      rules: { maxConnections: RULES.maxConnections, incompletePenalty: RULES.incompletePenalty },
    },
    players: activePlayers(s).map((p) => ({
      id: p.id,
      name: p.name,
      connected: connected.has(p.id),
      isHost: p.id === s.hostId,
      submitted: s.phase === "playing" ? Boolean(s.submissions[p.id]) : false,
      // Thinking / submitted / gave up. Routes and scores stay hidden until the reveal.
      status:
        s.phase !== "playing"
          ? null
          : !s.submissions[p.id]
            ? turnBased(s) && s.begun?.[p.id] === undefined
              ? "to-play"
              : "thinking"
            : s.submissions[p.id].status === "gave-up"
              ? "gave-up"
              : "submitted",
    })),
    holes: revealedHoles.map((h) => ({ number: h.number, par: h.par, start: h.start, target: h.target })),
    current: showCurrent
      ? {
          number: hole!.number,
          par: hole!.par,
          start: waitingTurn ? "" : hole!.start,
          target: waitingTurn ? "" : hole!.target,
          startedAt: turnBased(s) ? (s.begun?.[viewerId] ?? null) : s.holeStartedAt,
          deadline: turnBased(s) ? personalDeadline(s, viewerId) : s.deadline,
          turn: turnBased(s) ? { begun: !waitingTurn } : null,
          held: s.held && s.phase === "playing" ? { start: initialsOf(hole!.start), target: initialsOf(hole!.target) } : null,
        }
      : null,
    mine:
      s.phase === "playing"
        ? { saved: s.drafts[viewerId] ?? null, submitted: s.submissions[viewerId] ?? null, partial: s.partial?.[viewerId] ?? null }
        : { saved: null, submitted: null, partial: null },
    results,
    records: recordsView(s, viewerId),
    sharedAs: s.sharedAs ?? null,
    leaderboard: leaderboard(s),
    match: matchView(s),
  };
}

export type View = ReturnType<typeof viewFor>;

/** Match play: a two-player golf round (9 or 18 holes) scored hole by hole. */
export const isMatchPlay = (s: GameState) => s.settings.format === "match" && s.settings.mode !== "quick" && !s.solo;

/** The match so far, or null for any other game (or if a player has since left). */
export function matchView(s: GameState): MatchState | null {
  if (!isMatchPlay(s) || s.phase === "lobby") return null;
  const players = activePlayers(s);
  if (players.length !== 2) return null;
  const pair = players.map((p) => ({ id: p.id, name: p.name })) as [MatchPlayer, MatchPlayer];
  const byHole = s.course.map((_, i) => {
    const r = s.results[i];
    return r ? Object.fromEntries(pair.map((p) => [p.id, r[p.id] ? finalStrokes(r[p.id]) : RULES.incompletePenalty])) : null;
  });
  return matchState(pair, byHole, s.course.length);
}

/** Course Challenge: what a room reports to its course after each hole. */
export function courseReport(s: GameState, playerId?: string) {
  const n = s.course.length;
  const pid = playerId ?? activePlayers(s)[0]?.id ?? "";
  const scores: (number | null)[] = [];
  const statuses: (HoleResult["status"] | null)[] = [];
  const routes: (Step[] | null)[] = [];
  const ms: (number | null)[] = [];
  for (let i = 0; i < n; i++) {
    const r = s.results[i]?.[pid];
    scores.push(r ? finalStrokes(r) : null);
    statuses.push(r ? r.status : null);
    routes.push(r ? r.route : null);
    ms.push(r && typeof r.ms === "number" ? r.ms : null);
  }
  return { scores, statuses, routes, ms, finished: s.phase === "finished" };
}
