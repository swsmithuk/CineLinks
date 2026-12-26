/**
 * GameRoom: one Durable Object per game room. It is the single source of
 * truth for the room; every player's device talks to it over a WebSocket.
 *
 * Uses the WebSocket Hibernation API, so an idle room is evicted from
 * memory (and stops costing anything) while its sockets stay open.
 */
import { gameRecord } from "./engine/results";
import { pairKey, roomLock } from "./protect";
import { OFFICIAL } from "./official";
import { DurableObject } from "cloudflare:workers";
import { ACTORS, VERIFIER } from "./data";
import { RULES } from "./engine/config";
import { secureRng } from "./engine/course";
import * as G from "./engine/game";
import { applyRecords, queueClosedHoles } from "./engine/contrib";
import { cleanName } from "./engine/route";
import type { Env } from "./env";

/** A room with no activity for this long is deleted. */
const IDLE_TTL_MS = 6 * 60 * 60 * 1000;
/** A shared duel challenge stays open a week for everyone to play. */
const DUEL_IDLE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Course Challenge attempts can be resumed for much longer. */
const COURSE_IDLE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Per-connection message budget: a burst of 20, refilled at 2 per second. */
const BUCKET_SIZE = 20;
const REFILL_PER_MS = 2 / 1000;
/** How long a room waits for the connection database before carrying on without it. */
const ATLAS_TIMEOUT_MS = 2500;
/** Largest message a client may send, in bytes. */
const MAX_MESSAGE_BYTES = 8 * 1024;

interface Attachment {
  pid: string;
  tokens: number;
  last: number;
}

type ClientMessage =
  | { type: "settings"; settings: unknown }
  | { type: "start"; challenge?: unknown }
  | { type: "next"; challenge: unknown }
  | { type: "endSession" }
  | { type: "save"; route: unknown }
  | { type: "submit"; route?: unknown }
  | { type: "giveUp" }
  | { type: "shuffle"; skip?: boolean }
  | { type: "progress"; route: unknown }
  | { type: "begin" }
  | { type: "endHole" }
  | { type: "advance" }
  | { type: "dispute"; playerId: string }
  | { type: "resolve"; playerId: string; decision: string; strokes?: number }
  | { type: "remove"; playerId: string }
  | { type: "transferHost"; playerId: string }
  | { type: "claimHost" }
  | { type: "playAgain" }
  | { type: "path"; hole: number }
  | { type: "sync" };

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

export class GameRoom extends DurableObject<Env> {
  private game: G.GameState | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Lets clients keep connections alive without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.game = (await ctx.storage.get<G.GameState>("game")) ?? null;
    });
  }

  // ---- HTTP entry points (called by the Worker, never directly by browsers) ----

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const now = Date.now();
    switch (url.pathname) {
      case "/init":
        return this.init(await req.json(), now);
      case "/join":
        return this.join(await req.json(), now);
      case "/played": {
        // Did this device (its player hash) play in this room? For the Daily page's reveal: never names or routes.
        const { hash } = (await req.json().catch(() => ({}))) as { hash?: unknown };
        if (!this.game || typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) return json({ played: false });
        return json({ played: this.game.players.some((p) => p.keyHash === hash), daily: this.game.daily ?? null });
      }
      case "/info": {
        // What the join screen needs to show the right state. Only names
        // and settings: nothing about routes or scores.
        if (!this.game) return json({ exists: false }, 404);
        const players = G.activePlayers(this.game);
        return json({
          exists: true,
          phase: this.game.phase,
          solo: this.game.solo,
          daily: this.game.daily ?? null,
          course: this.game.courseRef ? { code: this.game.courseRef.code, name: this.game.courseRef.name, live: Boolean(this.game.courseRef.live) } : null,
          players: players.length,
          names: this.game.solo ? [] : players.map((p) => p.name),
          host: players.find((p) => p.id === this.game!.hostId)?.name ?? null,
          duel: this.game.duel ?? null,
          full: players.length >= (G.turnBased(this.game) ? this.game.duel!.players : RULES.maxPlayers),
          hole: this.game.phase === "lobby" ? 0 : this.game.holeIndex + 1,
          holes: this.game.course.length,
          settings: this.game.settings,
        });
      }
      case "/ws":
        return this.openSocket(req, url, now);
      case "/export":
        return this.exportRound(await req.json());
      case "/shared":
        return this.markShared(await req.json(), now);
      case "/result":
        return this.result(await req.json(), now);
      case "/reveal":
        return this.revealInfo(await req.json(), now);
    }
    return json({ error: "Not found" }, 404);
  }

  private async init(
    body: {
      code: string;
      settings: unknown;
      solo: boolean;
      daily?: number;
      fixed?: G.GameState["fixed"];
      courseRef?: G.GameState["courseRef"];
      duel?: G.GameState["duel"];
      hold?: boolean;
      dailyReplay?: boolean;
    },
    now: number,
  ) {
    if (this.game) return json({ error: "Room code already in use" }, 409);
    const daily = Number.isInteger(body.daily) && body.daily! > 0 ? body.daily : undefined;
    this.game = G.createState(body.code, G.sanitizeSettings(body.settings), Boolean(body.solo), now, daily);
    // Only the Worker calls /init, with a course read from the course's own storage.
    if (body.fixed && body.courseRef) {
      this.game.fixed = body.fixed;
      this.game.courseRef = body.courseRef;
      // A timed solo course round: hole 1 waits for Play (the Worker decides).
      if (body.hold && this.game.solo && this.game.settings.timer > 0) this.game.holdFirst = true;
    }
    if (daily && body.dailyReplay) this.game.dailyReplay = true;
    // Quick Duel: a single challenge (the Worker checks the style and size).
    if (body.duel) {
      this.game.duel = body.duel;
      this.game.settings.mode = "quick";
    }
    await this.persist(now);
    return json({ ok: true });
  }

  private async join(body: { name: unknown; playerHash?: unknown }, now: number) {
    if (!this.game) return json({ error: "Room not found" }, 404);
    const name = cleanName(body.name);
    const id = crypto.randomUUID();
    const token = randomToken();
    const hash = typeof body.playerHash === "string" && /^[0-9a-f]{64}$/.test(body.playerHash) ? body.playerHash : undefined;
    const res = G.addPlayer(this.game, name, id, token, now, hash);
    if (!res.ok) return json({ error: res.error }, 400);
    // A turn-based duel draws its pairing as soon as its creator is in; everyone plays it in turn.
    if (G.turnBased(this.game) && this.game.phase === "lobby") G.startGame(this.game, this.game.hostId, ACTORS, secureRng(), now);
    await this.persist(now);
    this.broadcast(now);
    return json({ playerId: id, token, name: res.player.name });
  }

  /**
   * A finished golf round, exactly as played, so it can be published
   * as a course. Only the player who played it can ask.
   */
  private exportRound(body: { playerId?: string; token?: string }) {
    const g = this.game;
    if (!g) return json({ error: "Room not found" }, 404);
    const p = G.findPlayer(g, String(body.playerId));
    if (!p || !safeEqual(p.token, String(body.token ?? ""))) return json({ error: "Not your round" }, 403);
    // Any finished golf round (solo or with friends); the player's own scores open its leaderboard.
    if (g.daily || g.courseRef || g.settings.mode === "quick")
      return json({ error: "Only golf rounds can be shared as courses" }, 400);
    if (g.phase !== "finished") return json({ error: "Finish the round first" }, 400);
    return json({
      sharedAs: g.sharedAs ?? null,
      name: p.name,
      keyHash: p.keyHash ?? null,
      settings: g.settings,
      holes: g.course,
      report: G.courseReport(g, p.id),
    });
  }

  /**
   * One player's final result, from the room's own state, for their permanent
   * record. Only that player (their id and token) can ask.
   */
  private result(body: { playerId?: string; token?: string; hole?: number }, now: number) {
    const g = this.game;
    if (!g) return json({ error: "Room not found" }, 404);
    const p = G.findPlayer(g, String(body.playerId));
    if (!p || !safeEqual(p.token, String(body.token ?? ""))) return json({ error: "Not your game" }, 403);
    const record = gameRecord(g, p.id, { hole: Number(body.hole) || undefined, official: (c) => OFFICIAL.has(c), now });
    if (!record) return json({ error: "Nothing final to record yet" }, 409);
    // Perfect Connections: the recorded holes that count (completed, verified, shortest known).
    const idx = g.settings.mode === "quick" ? [Number(body.hole) - 1] : g.course.map((_, i) => i);
    const perfect = idx
      .filter((i) => G.perfectEligible(g.results[i]?.[p.id]))
      .map((i) => ({ pair: pairKey(g.course[i].start, g.course[i].target), perfect: G.isPerfect(g.results[i][p.id]), n: i }));
    return json({ record, perfect });
  }

  private async markShared(body: { code?: string }, now: number) {
    if (!this.game) return json({ error: "Room not found" }, 404);
    this.game.sharedAs = String(body.code);
    await this.persist(now);
    this.broadcast(now);
    return json({ ok: true });
  }

  private openSocket(req: Request, url: URL, now: number) {
    if (req.headers.get("Upgrade") !== "websocket") return json({ error: "Expected a WebSocket" }, 426);
    if (!this.game) return json({ error: "Room not found" }, 404);
    const pid = url.searchParams.get("pid") ?? "";
    const token = url.searchParams.get("token") ?? "";
    const player = G.findPlayer(this.game, pid);
    if (!player || !safeEqual(player.token, token)) return json({ error: "Not a member of this room" }, 403);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [pid]);
    server.serializeAttachment({ pid, tokens: BUCKET_SIZE, last: now } satisfies Attachment);
    if (this.game.hostId === pid) this.game.hostLostAt = null;
    G.markConnection(this.game, pid, true, now);
    this.ctx.waitUntil(this.persist(now));
    // Everyone sees the new connection; the newcomer gets the full state.
    this.broadcast(now);
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---- WebSocket events ----

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const now = Date.now();
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att || !this.game) return ws.close(1008, "Unknown connection");

    // Rate limiting: token bucket per connection.
    att.tokens = Math.min(BUCKET_SIZE, att.tokens + (now - att.last) * REFILL_PER_MS);
    att.last = now;
    if (att.tokens < 1) return this.send(ws, { type: "error", message: "Slow down a little" });
    att.tokens -= 1;
    ws.serializeAttachment(att);

    const size = typeof raw === "string" ? raw.length : raw.byteLength;
    if (size > MAX_MESSAGE_BYTES) return this.send(ws, { type: "error", message: "Message too large" });

    let msg: ClientMessage;
    try {
      msg = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      return this.send(ws, { type: "error", message: "Bad message" });
    }
    if (!G.findPlayer(this.game, att.pid)) {
      this.send(ws, { type: "removed" });
      return ws.close(4003, "Removed from room");
    }
    if (msg?.type === "path") return this.send(ws, { type: "path", hole: Number(msg.hole), ...this.revealState(Number(msg.hole), Date.now()) });

    const result = this.dispatch(att.pid, msg, now);
    if (!result.ok) return this.send(ws, { type: "error", message: result.error });
    await this.persist(now);
    this.broadcast(now);
  }

  private dispatch(pid: string, msg: ClientMessage, now: number): G.Outcome {
    const s = this.game!;
    switch (msg?.type) {
      case "sync":
        return { ok: true };
      case "settings":
        return G.updateSettings(s, pid, msg.settings);
      case "start":
        return G.startGame(s, pid, ACTORS, secureRng(), now, msg.challenge);
      case "next":
        return G.nextChallenge(s, pid, ACTORS, secureRng(), now, msg.challenge);
      case "endSession":
        return G.endSession(s, pid);
      case "save":
        return G.saveRoute(s, pid, msg.route);
      case "progress":
        return G.saveProgress(s, pid, msg.route);
      case "submit":
        return G.submitRoute(s, pid, msg.route, now);
      case "giveUp":
        return G.giveUp(s, pid, now);
      case "shuffle":
        return G.swapPair(s, pid, ACTORS, secureRng(), now, Boolean(msg.skip));
      case "begin":
        return G.beginTurn(s, pid, now);
      case "endHole":
        return G.endHole(s, pid, now);
      case "advance":
        return G.advance(s, pid, now);
      case "dispute":
        return G.dispute(s, pid, String(msg.playerId));
      case "resolve":
        return G.resolveDispute(s, pid, String(msg.playerId), msg.decision, msg.strokes);
      case "remove": {
        const target = String(msg.playerId);
        const r = G.removePlayer(s, pid, target, now);
        if (r.ok)
          for (const ws of this.ctx.getWebSockets(target)) {
            this.send(ws, { type: "removed" });
            ws.close(4003, "Removed from room");
          }
        return r;
      }
      case "transferHost":
        return G.transferHost(s, pid, String(msg.playerId));
      case "claimHost":
        return G.claimHost(s, pid, this.connectedIds().has(s.hostId), now);
      case "playAgain":
        return G.playAgain(s, pid);
    }
    return { ok: false, error: "Unknown action" };
  }

  async webSocketClose(ws: WebSocket) {
    await this.onDisconnect(ws);
  }

  async webSocketError(ws: WebSocket) {
    await this.onDisconnect(ws);
  }

  private async onDisconnect(closing: WebSocket) {
    if (!this.game) return;
    const now = Date.now();
    const connected = this.connectedIds(closing);
    const pid = this.ctx.getTags(closing)[0];
    if (pid && !connected.has(pid)) G.markConnection(this.game, pid, false, now);
    if (!connected.has(this.game.hostId) && this.game.hostLostAt === null) this.game.hostLostAt = now;
    await this.ctx.storage.put("game", this.game);
    await this.scheduleAlarm(now, connected);
    this.broadcast(now, closing);
  }

  // ---- Timer and cleanup ----

  async alarm() {
    const now = Date.now();
    if (!this.game) return;
    const touched = (await this.ctx.storage.get<number>("touched")) ?? this.game.createdAt;
    if (now - touched >= this.idleTtl) {
      for (const ws of this.ctx.getWebSockets()) ws.close(4004, "Room expired");
      this.game = null;
      await this.ctx.storage.deleteAll();
      return;
    }
    if (G.onDeadline(this.game, now) || G.closeIfAbandoned(this.game, this.connectedIds(), now)) {
      await this.persist(now);
      this.broadcast(now);
    } else if (this.game.atlas?.queue.length || this.game.atlas?.disputes.length) {
      // Retry sending results to the connection database.
      await this.flushAtlas();
      this.broadcast(now);
      await this.scheduleAlarm(touched);
    } else {
      await this.scheduleAlarm(touched);
    }
  }

  private async persist(now: number) {
    if (this.game) queueClosedHoles(this.game, now);
    await this.ctx.storage.put({ game: this.game, touched: now });
    await this.scheduleAlarm(now);
    await this.reportToCourse();
    await this.flushAtlas();
  }

  // ---- Connection database ----

  private get atlasStub() {
    return this.env.ATLAS.get(this.env.ATLAS.idFromName("atlas"));
  }

  private async atlasCall(path: string, body: unknown): Promise<Response> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("atlas timeout")), ATLAS_TIMEOUT_MS)));
    try {
      return await Promise.race([this.atlasStub.fetch("https://atlas" + path, { method: "POST", body: JSON.stringify(body) }), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Send closed holes (and host rejections) to the connection database, in
   * order. If it is slow or down the game carries on, and the rest is sent
   * later: every submission has a fixed id, so nothing is counted twice.
   */
  private flushing = false;
  private async flushAtlas() {
    const st = this.game?.atlas;
    if (!st || this.flushing || (!st.queue.length && !st.disputes.length)) return;
    this.flushing = true;
    let changed = false;
    try {
      while (st.queue.length) {
        const job = st.queue[0];
        const res = await this.atlasCall("/hole", {
          routes: job.routes,
          outcomes: job.outcomes,
          pair: { start: job.start, target: job.target, timed: job.timed },
        });
        if (!res.ok) throw new Error(`atlas ${res.status}`);
        applyRecords(this.game!, job, await res.json());
        st.queue.shift();
        changed = true;
      }
      while (st.disputes.length) {
        const d = st.disputes[0];
        const res = await this.atlasCall(d.restore ? "/restore" : "/dispute", d);
        if (!res.ok) throw new Error(`atlas ${res.status}`);
        st.disputes.shift();
        changed = true;
      }
    } catch (err) {
      console.error("connection database unavailable; will retry", err);
    } finally {
      this.flushing = false;
      if (changed && this.game) await this.ctx.storage.put("game", this.game);
    }
  }

  /**
   * Whether a closed hole's shortest route may be revealed (never the route itself: that
   * comes only from POST /api/reveal, which checks this again and the player's allowance).
   */
  private revealState(holeNumber: number, now: number) {
    const lock = roomLock(this.game!, holeNumber - 1, now);
    return lock ? { locked: true, reason: lock.reason, until: lock.until } : { locked: false };
  }

  /** For POST /api/reveal: the hole's pairing, only for a player of this room, only when unprotected. */
  private revealInfo(body: { playerId?: string; token?: string; hole?: number }, now: number) {
    const g = this.game;
    if (!g) return json({ error: "Room not found" }, 404);
    const p = G.findPlayer(g, String(body.playerId));
    if (!p || !safeEqual(p.token, String(body.token ?? ""))) return json({ error: "Not your game" }, 403);
    const n = Number(body.hole);
    const hole = g.course[n - 1];
    if (!Number.isInteger(n) || !hole) return json({ error: "Unknown hole" }, 400);
    const state = this.revealState(n, now);
    return json(state.locked ? state : { locked: false, start: hole.start, target: hole.target });
  }

  /** Course Challenge: send each closed hole (and the finish) to the course's leaderboard. */
  private lastReport = "";
  private async reportToCourse() {
    const ref = this.game?.courseRef;
    if (!ref || ref.live || !ref.attemptId) return; // live rounds on a course don't post to its leaderboard
    const report = G.courseReport(this.game!);
    const key = JSON.stringify([report.scores, report.finished]);
    if (key === this.lastReport) return;
    try {
      const stub = this.env.COURSES.get(this.env.COURSES.idFromName(ref.code));
      const res = await stub.fetch("https://course/progress", {
        method: "POST",
        body: JSON.stringify({ attemptId: ref.attemptId, ...report }),
      });
      if (res.ok) this.lastReport = key;
    } catch (err) {
      console.error("course report failed", err); // retried on the next change
    }
  }

  private get idleTtl() {
    if (this.game?.courseRef) return COURSE_IDLE_TTL_MS;
    return this.game && G.turnBased(this.game) ? DUEL_IDLE_TTL_MS : IDLE_TTL_MS;
  }

  /**
   * One alarm serves the hole timer, the wait for disconnected players and
   * idle cleanup: whichever is soonest.
   */
  private async scheduleAlarm(touched: number, connected = this.connectedIds()) {
    const times = [touched + this.idleTtl];
    if (this.game?.atlas?.queue.length || this.game?.atlas?.disputes.length) times.push(Date.now() + 60_000);
    if (this.game?.phase === "playing") {
      const due = G.nextDeadline(this.game);
      if (due) times.push(due);
      const away = G.abandonCheckAt(this.game, connected);
      if (away !== null) times.push(away);
    }
    await this.ctx.storage.setAlarm(Math.min(...times));
  }

  // ---- Helpers ----

  private connectedIds(exclude?: WebSocket): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const tag = this.ctx.getTags(ws)[0];
      if (tag) ids.add(tag);
    }
    return ids;
  }

  private broadcast(now: number, exclude?: WebSocket) {
    if (!this.game) return;
    const connected = this.connectedIds(exclude);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const pid = this.ctx.getTags(ws)[0];
      if (pid) this.send(ws, G.viewFor(this.game, pid, connected, now));
    }
  }

  private send(ws: WebSocket, data: unknown) {
    try {
      ws.send(JSON.stringify(data));
    } catch {
      // Socket already closing; the client will reconnect and resync.
    }
  }
}

function randomToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
