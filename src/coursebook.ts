/**
 * CourseBook: one Durable Object per published course. It stores the course
 * definition (fixed once published) and every attempt's progress, apart
 * from the game rooms the attempts are played in. Rooms report each closed
 * hole here; the leaderboard is built from these reports.
 */
import { DurableObject } from "cloudflare:workers";
import { RULES } from "./engine/config";
import * as C from "./engine/courses";
import type { HoleStatus, Step } from "./engine/route";
import { OFFICIAL } from "./official";
import { TOUR_COURSES } from "./tour";
import { parseEdition } from "./editions";

/** Replayable courses (official and player-made) rank each player's best finished round (a monthly
 *  edition: best Ranked round, a Casual edition none). Competitions (Weekly Challenges and Tour
 *  championships) rank each player's first attempt. */
const bestCounts = (code: string): boolean | "competitive" => {
  const e = parseEdition(code);
  if (e) return e.kind === "R" ? "competitive" : false;
  return !OFFICIAL.get(code)?.week && !TOUR_COURSES.has(code);
};
import type { Env } from "./env";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

/** Most attempts kept per course (oldest practice rounds go first beyond this). */
const MAX_ATTEMPTS = 500;

export class CourseBook extends DurableObject<Env> {
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const body = req.method === "POST" ? ((await req.json()) as Record<string, unknown>) : {};
    switch (url.pathname) {
      case "/init":
        return this.init(body);
      case "/info":
        return this.info(url.searchParams.get("viewer"), url.searchParams.get("account"));
      case "/attempt":
        return this.startAttempt(body);
      case "/progress":
        return this.progress(body);
      case "/archive":
        return this.archive(body);
      case "/rename":
        return this.rename(body);
      case "/summary":
        return this.summary(url.searchParams.get("viewer"), url.searchParams.get("account"));
      case "/import":
        return this.importRound(body);
      case "/visibility":
        return this.visibility(body);
      case "/def":
        return this.def();
      case "/slot":
        return this.slot(body);
    }
    return json({ error: "Not found" }, 404);
  }

  /**
   * A Daily's room for each player (an instance per Daily, never a course): the first room a device
   * or account opened. Asked with `keys`; `claim` stores a new room for every key not yet taken.
   */
  private async slot(body: Record<string, unknown>) {
    const keys = (Array.isArray(body.keys) ? body.keys : []).map(String).filter((k) => /^[du]:[0-9a-f-]{36,64}$/.test(k)).slice(0, body.claim ? 2 : 12);
    for (const k of keys) {
      const hit = await this.ctx.storage.get<Record<string, unknown>>("slot:" + k);
      if (hit) return json({ slot: hit });
    }
    if (body.claim && typeof body.claim === "object") for (const k of keys) await this.ctx.storage.put("slot:" + k, body.claim);
    return json({ slot: null });
  }

  private course() {
    return this.ctx.storage.get<C.CourseDef>("course");
  }

  private async attempts(): Promise<C.Attempt[]> {
    const map = await this.ctx.storage.list<C.Attempt>({ prefix: "a:" });
    return [...map.values()];
  }

  /**
   * Rounds grouped by player: a signed-in account is one player on every device it has used.
   * The Worker passes the account it verified; the device is remembered as that account's.
   */
  private async players(viewer: string | null, account: string | null) {
    const links = (await this.ctx.storage.get<Record<string, string>>("links")) ?? {};
    if (viewer && account && /^[0-9a-f-]{36}$/.test(account) && links[viewer] !== account) {
      links[viewer] = account;
      await this.ctx.storage.put("links", links);
    }
    const g = C.byPlayer(await this.attempts(), links);
    const creator = (await this.ctx.storage.get<string>("creator")) ?? "";
    return { attempts: g.attempts, viewerId: g.id(viewer), creatorId: g.id(creator) ?? "", creatorHash: creator };
  }

  private async init(body: Record<string, unknown>) {
    const existing = await this.course();
    if (existing) {
      // An official course keeps its holes and results; its name, description, icon, creator name and clock
      // follow the data file (a clock change applies to rounds started afterwards).
      const next = body.course as C.CourseDef;
      if (body.official && JSON.stringify(existing.holes) === JSON.stringify(next.holes)
          && (existing.name !== next.name || existing.description !== next.description || existing.icon !== next.icon || existing.creator !== next.creator
            || existing.settings.timer !== next.settings.timer)) {
        await this.ctx.storage.put("course", { ...existing, name: next.name, description: next.description, icon: next.icon, creator: next.creator,
          settings: { ...existing.settings, timer: next.settings.timer } });
      }
      return json({ error: "Course code already in use" }, 409);
    }
    const course = C.setVisibility(body.course as C.CourseDef, (body.course as C.CourseDef).visibility, Date.now());
    await this.ctx.storage.put({ course, creator: String(body.creatorHash) });
    // Official courses have their own section in Explore, apart from community courses.
    if (course.visibility === "public" && !body.official) await this.syncDirectory(course);
    return json({ ok: true });
  }

  /**
   * The course page. Anyone sees the summary and the leaderboard (names and
   * scores only). The holes, every scorecard and every route are only sent
   * to the creator and to players who have finished the course themselves.
   */
  private async info(device: string | null, account: string | null) {
    const course = await this.course();
    if (!course) return json({ error: "Course not found" }, 404);
    const { attempts, viewerId: viewer, creatorId, creatorHash } = await this.players(device, account);
    const isCreator = device !== null && (device === creatorHash || viewer === creatorId);
    const finished = C.hasFinished(attempts, viewer);
    const mine = attempts
      .filter((a) => viewer !== null && a.playerHash === viewer)
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((a) => ({
        id: a.id,
        // An unfinished round resumes on the device that started it.
        roomCode: a.device === device || a.finishedAt ? a.roomCode : null,
        competitive: a.competitive,
        finishedAt: a.finishedAt,
        holesDone: a.scores.filter((n) => n !== null).length,
        strokes: a.scores.reduce<number>((t, n) => t + (n ?? 0), 0),
      }));
    const reveal = finished || isCreator;
    return json({
      ...C.publicInfo(course, attempts),
      isCreator,
      finished,
      mine,
      board: C.courseBoard(course, attempts, creatorId, viewer, bestCounts(course.code)),
      bestCounts: bestCounts(course.code),
      holes: reveal ? course.holes : null,
      // Scorecards and routes, only for players who have played it through.
      cards: finished
        ? Object.fromEntries(attempts.map((a) => [a.id, { scores: a.scores, statuses: a.statuses, routes: a.routes }]))
        : null,
    });
  }

  private async startAttempt(body: Record<string, unknown>) {
    const course = await this.course();
    if (!course) return json({ error: "Course not found" }, 404);
    if (course.archived) return json({ error: "The creator has stopped sharing this course" }, 410);
    const playerHash = String(body.playerHash);
    const account = typeof body.account === "string" && /^[0-9a-f-]{36}$/.test(body.account) ? body.account : null;
    const { attempts, viewerId } = await this.players(playerHash, account);
    const now = Date.now();
    const attempt: C.Attempt = {
      id: crypto.randomUUID(),
      playerHash,
      ...(account ? { account } : {}),
      name: String(body.name),
      roomCode: String(body.roomCode),
      // The Worker may rule a round unranked (a Tour round that isn't the player's ranked entry).
      // A monthly edition: the Worker decides (Ranked, this month), and every ranked round counts toward the best.
      competitive: parseEdition(course.code) ? body.allowCompetitive === true : body.allowCompetitive !== false && !attempts.some((a) => a.playerHash === viewerId),
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      scores: course.holes.map(() => null),
      statuses: course.holes.map(() => null),
      routes: course.holes.map(() => null),
    };
    if (attempts.length >= MAX_ATTEMPTS) {
      // Never evict a round that counts on the board.
      const keep = bestCounts(course.code) ? C.bestAttempts(attempts) : new Set<string>();
      // Tour rankings live in Supabase, so any old round can make room (finished ones first).
      const tour = TOUR_COURSES.has(course.code);
      const oldest = attempts
        .filter((a) => tour || (!a.competitive && !keep.has(a.id)))
        .sort((a, b) => (tour ? Number(!a.finishedAt) - Number(!b.finishedAt) : 0) || a.updatedAt - b.updatedAt)[0];
      if (!oldest) return json({ error: "This course has reached its attempt limit" }, 409);
      await this.ctx.storage.delete("a:" + oldest.id);
    }
    await this.ctx.storage.put("a:" + attempt.id, attempt);
    return json({ attemptId: attempt.id, competitive: attempt.competitive, course });
  }

  /** A room reports the holes closed so far. Only ever adds to an attempt. */
  private async progress(body: Record<string, unknown>) {
    const id = String(body.attemptId);
    const attempt = await this.ctx.storage.get<C.Attempt>("a:" + id);
    if (!attempt) return json({ error: "No such attempt" }, 404);
    const scores = Array.isArray(body.scores) ? body.scores : [];
    const statuses = Array.isArray(body.statuses) ? body.statuses : [];
    const routes = Array.isArray(body.routes) ? body.routes : [];
    attempt.scores = attempt.scores.map((old, i) => {
      const n = Number(scores[i]);
      return Number.isInteger(n) && n >= 1 && n <= RULES.incompletePenalty ? n : old;
    });
    attempt.statuses = attempt.statuses.map((old, i) => (statuses[i] as HoleStatus) ?? old);
    attempt.routes = attempt.routes.map((old, i) => (routes[i] as Step[] | null) ?? old);
    // Active time per hole, measured by the room. Set once per hole, never changed afterwards.
    const ms = Array.isArray(body.ms) ? body.ms : [];
    if (ms.some((t) => typeof t === "number")) {
      const cur = attempt.ms ?? attempt.scores.map(() => null);
      attempt.ms = cur.map((old, i) => {
        const t = Number(ms[i]);
        return old ?? (ms[i] !== null && Number.isFinite(t) && t >= 0 && t <= 86_400_000 ? Math.round(t) : null);
      });
    }
    attempt.updatedAt = Date.now();
    const justFinished = Boolean(body.finished && !attempt.finishedAt && attempt.scores.every((n) => n !== null));
    if (justFinished) attempt.finishedAt = attempt.updatedAt;
    await this.ctx.storage.put("a:" + id, attempt);
    // The directory shows every finished round, so any finish refreshes it.
    if (justFinished) {
      const course = await this.course();
      if (course) await this.syncDirectory(course);
    }
    return json({ ok: true });
  }

  /** A short summary for the My Courses list: no actors, no routes. */
  private async summary(device: string | null, account: string | null) {
    const course = await this.course();
    if (!course) return json({ error: "Course not found" }, 404);
    const { attempts, viewerId: viewer, creatorId, creatorHash } = await this.players(device, account);
    const board = C.courseBoard(course, attempts, creatorId, viewer, bestCounts(course.code));
    const leader = board.ranked[0];
    const mineDone = viewer ? board.ranked.find((r) => r.you) ?? board.practice.filter((r) => r.you && r.finishedAt).sort((a, b) => a.strokes - b.strokes)[0] : undefined;
    const mineLive = viewer ? [...board.inProgress, ...board.practice].find((r) => r.you && !r.finishedAt) : undefined;
    return json({
      ...C.publicInfo(course, attempts),
      isCreator: device !== null && (device === creatorHash || viewer === creatorId),
      leader: leader ? { name: leader.name, strokes: leader.strokes, toPar: leader.toPar, tied: board.ranked.filter((r) => r.rank === 1).length } : null,
      mine: mineDone
        ? { strokes: mineDone.strokes, toPar: mineDone.toPar, rank: mineDone.rank, finished: true, rounds: attempts.filter((a) => a.playerHash === viewer && a.finishedAt).length }
        : mineLive
          ? { holesDone: mineLive.holesDone, toPar: mineLive.toPar, finished: false }
          : null,
      resume: viewer
        ? attempts
            .filter((a) => a.device === device && !a.finishedAt)
            .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.roomCode ?? null
        : null,
    });
  }

  /** The creator renames a course. The holes, pars and settings never change. */
  private async rename(body: Record<string, unknown>) {
    const course = await this.course();
    if (!course) return json({ error: "Course not found" }, 404);
    const creatorHash = await this.ctx.storage.get<string>("creator");
    if (String(body.playerHash) !== creatorHash) return json({ error: "Only the course creator can do that" }, 403);
    const renamed = C.renameCourse(course, body);
    if (!renamed.ok) return json({ error: renamed.error }, 400);
    await this.ctx.storage.put("course", renamed.value);
    await this.syncDirectory(renamed.value);
    return json({ ok: true, name: renamed.value.name, description: renamed.value.description });
  }

  /**
   * A finished solo golf round published as this course: the round becomes
   * the first leaderboard entry. Only for a brand-new course whose holes
   * are the round's holes exactly (checked by the Worker before init).
   */
  private async importRound(body: Record<string, unknown>) {
    const course = await this.course();
    if (!course) return json({ error: "Course not found" }, 404);
    const creatorHash = await this.ctx.storage.get<string>("creator");
    if (String(body.playerHash) !== creatorHash) return json({ error: "Only the course creator can do that" }, 403);
    if ((await this.attempts()).length) return json({ error: "This course already has results" }, 409);
    const n = course.holes.length;
    const scores = Array.isArray(body.scores) ? body.scores : [];
    const clean = (i: number) => {
      const v = Number(scores[i]);
      return Number.isInteger(v) && v >= 1 && v <= RULES.incompletePenalty ? v : null;
    };
    const now = Date.now();
    const attempt: C.Attempt = {
      id: crypto.randomUUID(),
      playerHash: String(body.playerHash),
      name: String(body.name).slice(0, RULES.maxNameLength),
      roomCode: String(body.roomCode),
      competitive: true,
      startedAt: Number(body.startedAt) || now,
      updatedAt: now,
      finishedAt: now,
      scores: course.holes.map((_, i) => clean(i)),
      statuses: course.holes.map((_, i) => ((body.statuses as HoleStatus[])?.[i] ?? null)),
      routes: course.holes.map((_, i) => ((body.routes as (Step[] | null)[])?.[i] ?? null)),
    };
    if (attempt.scores.length !== n || attempt.scores.some((x) => x === null)) return json({ error: "The round is not complete" }, 400);
    await this.ctx.storage.put("a:" + attempt.id, attempt);
    return json({ ok: true });
  }

  /** The creator stops sharing a course (or shares it again). Results are kept. */
  private async archive(body: Record<string, unknown>) {
    const course = await this.course();
    if (!course) return json({ error: "Course not found" }, 404);
    const creatorHash = await this.ctx.storage.get<string>("creator");
    if (String(body.playerHash) !== creatorHash) return json({ error: "Only the course creator can do that" }, 403);
    course.archived = Boolean(body.archived);
    await this.ctx.storage.put("course", course);
    await this.syncDirectory(course);
    return json({ ok: true, archived: course.archived });
  }

  /** The creator makes the course public or private. Code, holes, attempts and leaderboard are untouched. */
  private async visibility(body: Record<string, unknown>) {
    const course = await this.course();
    if (!course) return json({ error: "Course not found" }, 404);
    const creatorHash = await this.ctx.storage.get<string>("creator");
    if (String(body.playerHash) !== creatorHash) return json({ error: "Only the course creator can do that" }, 403);
    const next = C.setVisibility(course, body.visibility, Date.now());
    await this.ctx.storage.put("course", next);
    await this.syncDirectory(next);
    return json({ ok: true, visibility: C.cleanVisibility(next.visibility) });
  }

  /** The course's holes and settings, for a live multiplayer round on it (asked only by the Worker). */
  private async def() {
    const course = await this.course();
    if (!course) return json({ error: "Course not found" }, 404);
    if (course.archived) return json({ error: "The creator has stopped sharing this course" }, 410);
    return json({ code: course.code, name: course.name, settings: course.settings, holes: course.holes });
  }

  /** Keep the public directory in step: listed while public and not archived, removed otherwise. */
  private async syncDirectory(course: C.CourseDef) {
    try {
      const entry = C.directoryEntry(course, await this.attempts());
      const dir = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName("directory"));
      await dir.fetch(entry ? "https://directory/upsert" : "https://directory/remove", {
        method: "POST",
        body: JSON.stringify(entry ?? { code: course.code }),
      });
    } catch (err) {
      console.error("directory sync failed", err); // the next change retries
    }
  }
}
