/**
 * Worker entry point. Serves the API under /api/*; everything else is the
 * web app from public/ (see src/static.ts).
 */
import { ACTORS, ACTOR_NAMES } from "./data";
import { normalizeName } from "./engine/actors";
import { RULES, type Difficulty } from "./engine/config";
import { dailyHole, dailyNumber, nextDailyAt, pickActor, secureRng } from "./engine/course";
import { sanitizeSettings } from "./engine/game";
import { cleanName } from "./engine/route";
import type { Env } from "./env";
import { serveStatic } from "./static";

export { GameRoom } from "./room";
export { Limiter } from "./limiter";

// No 0/O or 1/I, so codes are easy to read aloud and type.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_RE = /^[A-HJ-NP-Z2-9]{5}$/;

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

function newCode(): string {
  const rng = secureRng();
  return Array.from({ length: 5 }, () => CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)]).join("");
}

async function allowed(env: Env, req: Request, action: string, limit: number, windowMs: number) {
  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  const stub = env.LIMITER.get(env.LIMITER.idFromName(ip));
  return stub.allow(action, limit, windowMs);
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 4096) throw new Error("Request too large");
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
      { rules: RULES, actors: ACTOR_NAMES },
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
