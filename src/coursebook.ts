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
        return this.info(url.searchParams.get("viewer"));
      case "/attempt":
        return this.startAttempt(body);
      case "/progress":
        return this.progress(body);
      case "/archive":
        return this.archive(body);
    }
    return json({ error: "Not found" }, 404);
  }

  private course() {
    return this.ctx.storage.get<C.CourseDef>("course");
  }

  private async attempts(): Promise<C.Attempt[]> {
    const map = await this.ctx.storage.list<C.Attempt>({ prefix: "a:" });
    return [...map.values()];
  }

  private async init(body: Record<string, unknown>) {
    if (await this.course()) return json({ error: "Course code already in use" }, 409);
    await this.ctx.storage.put({ course: body.course, creator: String(body.creatorHash) });
    return json({ ok: true });
  }

  /**
   * The course page. Anyone sees the summary and the leaderboard (names and
   * scores only). The holes, every scorecard and every route are only sent
   * to the creator and to players who have finished the course themselves.
   */
  private async info(viewer: string | null) {
    const course = await this.course();
    if (!course) return json({ error: "Course not found" }, 404);
    const creatorHash = (await this.ctx.storage.get<string>("creator")) ?? "";
    const attempts = await this.attempts();
    const isCreator = viewer !== null && viewer === creatorHash;
    const finished = C.hasFinished(attempts, viewer);
    const mine = attempts
      .filter((a) => viewer !== null && a.playerHash === viewer)
      .sort((a, b) => b.startedAt - a.startedAt)
      .map((a) => ({
        id: a.id,
        roomCode: a.roomCode,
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
      board: C.courseBoard(course, attempts, creatorHash, viewer),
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
    const attempts = await this.attempts();
    const now = Date.now();
    const attempt: C.Attempt = {
      id: crypto.randomUUID(),
      playerHash,
      name: String(body.name),
      roomCode: String(body.roomCode),
      competitive: !attempts.some((a) => a.playerHash === playerHash),
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      scores: course.holes.map(() => null),
      statuses: course.holes.map(() => null),
      routes: course.holes.map(() => null),
    };
    if (attempts.length >= MAX_ATTEMPTS) {
      const oldest = attempts.filter((a) => !a.competitive).sort((a, b) => a.updatedAt - b.updatedAt)[0];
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
    attempt.updatedAt = Date.now();
    if (body.finished && !attempt.finishedAt && attempt.scores.every((n) => n !== null)) attempt.finishedAt = attempt.updatedAt;
    await this.ctx.storage.put("a:" + id, attempt);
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
    return json({ ok: true, archived: course.archived });
  }
}
