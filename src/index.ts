/**
 * Worker entry point. Serves the API under /api/*; everything else is the
 * web app from public/ (see src/static.ts).
 */
import { ACTORS, ACTOR_NAMES } from "./data";
import { normalizeName } from "./engine/actors";
import { COURSE_PARS, RULES, type Difficulty } from "./engine/config";
import { customCourse, generatedCourse } from "./engine/courses";
import { dailyHole, dailyNumber, nextDailyAt, pickActor, secureRng } from "./engine/course";
import { sanitizeSettings } from "./engine/game";
import { cleanName } from "./engine/route";
import type { Env } from "./env";
import { serveStatic } from "./static";

export { GameRoom } from "./room";
export { Limiter } from "./limiter";
export { CourseBook } from "./coursebook";

// No 0/O or 1/I, so codes are easy to read aloud and type.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_RE = /^[A-HJ-NP-Z2-9]{5}$/;
/** Course codes are one character longer, so the two never get mixed up. */
const COURSE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
/** A device's private player key (made by the browser, kept on the device). */
const KEY_RE = /^[A-Za-z0-9_-]{20,64}$/;

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("cinelinks:" + text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "cache-control": "no-store",
};

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...SECURITY_HEADERS, ...extra },
  });

function newCode(length = 5): string {
  const rng = secureRng();
  return Array.from({ length }, () => CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)]).join("");
}

async function allowed(env: Env, req: Request, action: string, limit: number, windowMs: number) {
  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  const stub = env.LIMITER.get(env.LIMITER.idFromName(ip));
  return stub.allow(action, limit, windowMs);
}

async function readJson(req: Request, max = 4096): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > max) throw new Error("Request too large");
  try {
    const v = JSON.parse(text || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]

  // GET /api/meta: rules and actor names for the browser.
  if (parts[1] === "meta" && req.method === "GET") {
    return json(
      { rules: RULES, actors: ACTOR_NAMES, coursePars: COURSE_PARS },
      200,
      { "cache-control": "public, max-age=3600" },
    );
  }

  // GET /api/random-actor?difficulty=easy&not=Name: one actor drawn with the
  // difficulty's odds, for the Quick Play dice. Never the actor named in "not".
  if (parts[1] === "random-actor" && req.method === "GET") {
    const d = url.searchParams.get("difficulty");
    const difficulty: Difficulty = d === "easy" || d === "hard" ? d : "medium";
    const not = normalizeName(url.searchParams.get("not") ?? "");
    const exclude = new Set(ACTORS.filter((a) => normalizeName(a.name) === not).map((a) => a.name));
    const actor = pickActor(ACTORS, difficulty, secureRng(), { exclude });
    return json({ name: actor.name }, 200, { "cache-control": "no-store" });
  }

  // GET /api/daily: today's Daily Challenge (the same for everyone).
  if (parts[1] === "daily" && req.method === "GET") {
    const now = Date.now();
    const number = dailyNumber(now);
    const hole = dailyHole(ACTORS, number);
    return json(
      { number, par: hole.par, start: hole.start, target: hole.target, nextAt: nextDailyAt(now) },
      200,
      { "cache-control": "public, max-age=60" },
    );
  }

  // POST /api/rooms: create a room and join it as host.
  if (parts[1] === "rooms" && parts.length === 2 && req.method === "POST") {
    if (!(await allowed(env, req, "create", 20, 10 * 60_000)))
      return json({ error: "Too many games created. Try again in a few minutes." }, 429);
    const body = await readJson(req);
    const daily = body.daily === true ? dailyNumber(Date.now()) : undefined;
    const solo = Boolean(body.solo) || Boolean(daily);
    // Solo players don't need to give a name.
    const name = cleanName(body.name) || (solo ? "You" : "");
    if (!name) return json({ error: "Please enter your name" }, 400);
    const settings = daily
      ? sanitizeSettings({ mode: "quick", difficulty: "medium", timer: 0 })
      : sanitizeSettings(body.settings);
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = newCode();
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      const init = await stub.fetch("https://room/init", {
        method: "POST",
        body: JSON.stringify({ code, settings, solo, daily }),
      });
      if (init.status === 409) continue;
      if (!init.ok) return json({ error: "Could not create the room" }, 500);
      const join = await stub.fetch("https://room/join", { method: "POST", body: JSON.stringify({ name }) });
      const data = (await join.json()) as Record<string, unknown>;
      return json({ code, ...data }, join.status);
    }
    return json({ error: "Could not find a free room code. Please try again." }, 503);
  }

  // POST /api/courses: publish a course (random or custom). Courses never change once published.
  if (parts[1] === "courses" && parts.length === 2 && req.method === "POST") {
    if (!(await allowed(env, req, "course", 20, 10 * 60_000)))
      return json({ error: "Too many courses created. Try again in a few minutes." }, 429);
    const body = await readJson(req, 16_384);
    const key = req.headers.get("x-player-key") ?? "";
    if (!KEY_RE.test(key)) return json({ error: "Missing player key" }, 400);
    const creatorHash = await sha256(key);
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = newCode(6);
      const def =
        body.kind === "custom"
          ? customCourse(body, ACTORS, code, Date.now())
          : generatedCourse(body, ACTORS, secureRng(), code, Date.now());
      if (!def.ok) return json({ error: def.error }, 400);
      const stub = env.COURSES.get(env.COURSES.idFromName(code));
      const init = await stub.fetch("https://course/init", {
        method: "POST",
        body: JSON.stringify({ course: def.value, creatorHash }),
      });
      if (init.status === 409) continue;
      if (!init.ok) return json({ error: "Could not save the course" }, 500);
      return json({ code, name: def.value.name });
    }
    return json({ error: "Could not find a free course code. Please try again." }, 503);
  }

  // /api/courses/:code/...
  if (parts[1] === "courses" && parts[2]) {
    const code = parts[2].toUpperCase();
    if (!COURSE_RE.test(code)) return json({ error: "Course codes are 6 letters and numbers" }, 400);
    const stub = env.COURSES.get(env.COURSES.idFromName(code));
    const keyHeader = req.headers.get("x-player-key") ?? "";
    const viewer = KEY_RE.test(keyHeader) ? await sha256(keyHeader) : "";

    // GET: summary and leaderboard; holes and routes only once you've finished it.
    if (parts.length === 3 && req.method === "GET")
      return withHeaders(await stub.fetch(`https://course/info${viewer ? `?viewer=${viewer}` : ""}`));

    // POST .../attempts: start an attempt, played in a solo room of its own.
    if (parts[3] === "attempts" && req.method === "POST") {
      if (!(await allowed(env, req, "create", 20, 10 * 60_000)))
        return json({ error: "Too many games started. Try again in a few minutes." }, 429);
      if (!viewer) return json({ error: "Missing player key" }, 400);
      const body = await readJson(req);
      const name = cleanName(body.name) || "Player";
      for (let attempt = 0; attempt < 6; attempt++) {
        const roomCode = newCode();
        const room = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
        const info = await room.fetch("https://room/info");
        if (info.status !== 404) continue; // room code taken
        const started = await stub.fetch("https://course/attempt", {
          method: "POST",
          body: JSON.stringify({ playerHash: viewer, name, roomCode }),
        });
        if (!started.ok) return withHeaders(started);
        const { attemptId, competitive, course } = (await started.json()) as {
          attemptId: string;
          competitive: boolean;
          course: { name: string; holes: unknown[]; settings: { holes: number; timer: number } };
        };
        const settings = { mode: course.settings.holes === 18 ? "eighteen" : "nine", difficulty: "medium", timer: course.settings.timer };
        const init = await room.fetch("https://room/init", {
          method: "POST",
          body: JSON.stringify({ code: roomCode, settings, solo: true, fixed: course.holes, courseRef: { code, name: course.name, attemptId } }),
        });
        if (!init.ok) return json({ error: "Could not start the course" }, 500);
        const join = await room.fetch("https://room/join", { method: "POST", body: JSON.stringify({ name }) });
        const data = (await join.json()) as Record<string, unknown>;
        return json({ code: roomCode, competitive, ...data }, join.status);
      }
      return json({ error: "Could not find a free room. Please try again." }, 503);
    }

    // POST .../archive: the creator stops (or resumes) sharing the course.
    if (parts[3] === "archive" && req.method === "POST") {
      if (!viewer) return json({ error: "Missing player key" }, 400);
      const body = await readJson(req);
      return withHeaders(
        await stub.fetch("https://course/archive", {
          method: "POST",
          body: JSON.stringify({ playerHash: viewer, archived: body.archived !== false }),
        }),
      );
    }
  }

  // /api/rooms/:code/...
  if (parts[1] === "rooms" && parts[2]) {
    const code = parts[2].toUpperCase();
    if (!CODE_RE.test(code)) return json({ error: "Room codes are 5 letters and numbers" }, 400);
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code));

    if (parts.length === 3 && req.method === "GET") return withHeaders(await stub.fetch("https://room/info"));

    if (parts[3] === "join" && req.method === "POST") {
      if (!(await allowed(env, req, "join", 40, 10 * 60_000)))
        return json({ error: "Too many attempts. Try again in a few minutes." }, 429);
      const body = await readJson(req);
      return withHeaders(
        await stub.fetch("https://room/join", { method: "POST", body: JSON.stringify({ name: body.name }) }),
      );
    }

    if (parts[3] === "ws") {
      if (!(await allowed(env, req, "connect", 120, 60_000))) return json({ error: "Too many connections" }, 429);
      const target = new URL("https://room/ws");
      target.search = url.search;
      return stub.fetch(new Request(target.toString(), req));
    }
  }

  return json({ error: "Not found" }, 404);
}

function withHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(req, env, url);
      } catch (err) {
        console.error(err);
        return json({ error: "Something went wrong" }, 500);
      }
    }
    return serveStatic(req, url);
  },
} satisfies ExportedHandler<Env>;
