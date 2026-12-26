/**
 * Worker entry point. Serves the API under /api/*; everything else is the
 * web app from public/ (see src/static.ts).
 */
import { ACTORS, ACTOR_NAMES, CATEGORY_OPTIONS, VERIFIER, MOVIE_LIST } from "./data";
import { inCategory } from "./engine/categories";
import { normalizeName } from "./engine/actors";
import { COURSE_PARS, REVEALS, revealAllowance, RULES, type Difficulty } from "./engine/config";
import { pairKey } from "./protect";
import { COURSE_ICONS, cleanVisibility, courseFromRound, customCourse, generatedCourse } from "./engine/courses";
import { dailyHole, dailyNumber, generateCourse, nextDailyAt, pickActor, secureRng } from "./engine/course";
import { DUEL_STYLES, initialsOf, sanitizeSettings, type DuelStyle, type Settings } from "./engine/game";
import { cleanEntry, cleanName, type Step } from "./engine/route";
import type { Env } from "./env";
import { serveStatic, type Preview } from "./static";
import { accountsConfig, accountsOn, authUser, cleanImport, deleteUser, insertIgnore, reauthenticated, rpc, select } from "./accounts";
import { courseStub, familiesNow, featured, isOpen, legacyTimed, nextRefresh, OFFICIAL, officialList, weekNumber, weekStart, weeklyList } from "./official";
import { parseEdition, rankedNow } from "./editions";
import { screenTestApi } from "./screentest";
/** The Daily Challenge is timed at the standard 3 minutes from 25 December 2026; earlier days keep
 *  the rules they were played under (untimed). Set by the server, so it can't be changed. */
const DAILY_TIMED_FROM = dailyNumber(Date.UTC(2026, 11, 25));
// Daily #25 (played under three minutes) keeps its clock; five minutes from Daily #26 (26 December 2026).
const DAILY_FIVE_FROM = dailyNumber(Date.UTC(2026, 11, 26));
const dailyTimer = (n: number) => (n >= DAILY_FIVE_FROM ? RULES.dailyTimer : n >= DAILY_TIMED_FROM ? RULES.standardTimer : 0);
import { editionOf, syncTour, tourCalendar, tourLive } from "./tour";

export { GameRoom } from "./room";
export { Limiter } from "./limiter";
export { CourseBook } from "./coursebook";
export { ConnectionAtlas } from "./atlas";
export { CourseDirectory } from "./directory";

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

/** Who a reveal counts against: the account when signed in, otherwise this device (when accounts are on). */
async function revealer(env: Env, req: Request) {
  const account = await accountOf(env, req);
  const device = await playerHash(req);
  return { account, device, server: accountsOn(env) && Boolean(account || device) };
}
/** Allowance and reset time, from the server clock (weeks start Monday 00:00 UTC, as the Weekly Challenge). */
function revealBase(account: string | null) {
  const now = Date.now();
  const week = weekNumber(now);
  return { limit: revealAllowance(account ? "registered" : "guest"), signedIn: Boolean(account), week, resetsAt: weekStart(week + 1), now };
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

/** The device's pseudonymous player id: a hash of its private key, or "" if it sent none. */
/** The signed-in account behind a request (verified with Supabase, remembered briefly per token). */
const authSeen = new Map<string, { id: string | null; at: number }>();
async function accountOf(env: Env, req: Request): Promise<string | null> {
  const t = req.headers.get("x-auth") ?? "";
  if (!t || !accountsOn(env)) return null;
  const hit = authSeen.get(t);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.id;
  const id = (await authUser(env, req).catch(() => null))?.id ?? null;
  if (authSeen.size > 500) authSeen.clear();
  authSeen.set(t, { id, at: Date.now() });
  return id;
}
const withAccount = (viewer: string, account: string | null) =>
  viewer ? `?viewer=${viewer}${account ? `&account=${account}` : ""}` : "";

async function playerHash(req: Request): Promise<string> {
  const key = req.headers.get("x-player-key") ?? "";
  return KEY_RE.test(key) ? sha256(key) : "";
}

const atlasStub = (env: Env) => env.ATLAS.get(env.ATLAS.idFromName("atlas"));

async function handleApi(req: Request, env: Env, url: URL): Promise<Response> {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]

  // GET /api/me/records: this device's records and contributions to the connection database.
  if (parts[1] === "me" && parts[2] === "records" && req.method === "GET") {
    const hash = await playerHash(req);
    if (!hash) return json({ error: "Missing player key" }, 400);
    try {
      // Signed in: contributions from every device linked to the account.
      const user = accountsOn(env) ? await authUser(env, req).catch(() => null) : null;
      const linked = user ? (await select<{ device_hash: string }>(env, "player_devices", `select=device_hash&user_id=eq.${user.id}&limit=20`).catch(() => [])).map((d) => d.device_hash) : [];
      const hashes = [...new Set([hash, ...linked])];
      if (hashes.length === 1) return withHeaders(await atlasStub(env).fetch(`https://atlas/player?p=${hash}`));
      const all = await Promise.all(hashes.map((h) => atlasStub(env).fetch(`https://atlas/player?p=${h}`).then((r) => r.json() as Promise<Record<string, number>>)));
      const sum: Record<string, number> = {};
      for (const r of all) for (const [k, v] of Object.entries(r)) if (typeof v === "number") sum[k] = (sum[k] ?? 0) + v;
      return json({ ...sum, devices: hashes.length });
    } catch {
      return json({ error: "Records are unavailable right now" }, 503);
    }
  }

  // /api/account/*: permanent player records (Supabase). Off until configured.
  if (parts[1] === "account") return account(req, env, parts[2] ?? "");

  // POST /api/event: an anonymous counter (shared link opened, game started or finished
  // from a shared link, official course played, game completed by mode, friend
  // invitation sent, returning visit). Nothing about the player is stored.
  if (parts[1] === "event" && req.method === "POST") {
    const body = await readJson(req, 256);
    const type = String(body.type);
    const src = String(body.src);
    const official = src.startsWith("official:") && OFFICIAL.has(src.slice(9));
    const okSrc =
      ["open", "start", "finish"].includes(type)
        ? src === "challenge" || src === "daily" || src === "course" || src === "tour" || official
        : type === "complete"
          ? ["quick", "daily", "golf", "duel", "live_golf", "match", "course", "weekly"].includes(src) || official
          : type === "invite"
            ? ["quick", "course", "room", "league", "friend", "link"].includes(src)
            : type === "return"
              ? ["day", "week", "month"].includes(src)
              : type === "view"
                ? ["leaderboards", "official", "clubhouse", "league", "tour"].includes(src)
                : false;
    if (!okSrc) return json({ error: "Unknown event" }, 400);
    if (!(await allowed(env, req, "event", 120, 3600_000))) return json({ ok: true });
    await env.DIRECTORY.get(env.DIRECTORY.idFromName("directory")).fetch("https://dir/event", { method: "POST", body: JSON.stringify({ type, src }) });
    return json({ ok: true });
  }

  // /api/admin/*: database maintenance, only when an ADMIN_TOKEN secret is set.
  if (parts[1] === "admin") return admin(req, env, parts[2] ?? "");

  // GET /api/courses/summary?codes=A,B: short summaries for the My Courses list.
  if (parts[1] === "courses" && parts[2] === "summary" && req.method === "GET") {
    const viewer = await playerHash(req);
    const account = await accountOf(env, req);
    const codes = [...new Set((url.searchParams.get("codes") ?? "").toUpperCase().split(","))].filter((c) => COURSE_RE.test(c) && isOpen(c)).slice(0, 40);
    const out: Record<string, unknown> = {};
    await Promise.all(
      codes.map(async (c) => {
        const res = await (await courseStub(env, c)).fetch(`https://course/summary${withAccount(viewer, account)}`);
        out[c] = res.ok ? await res.json() : { missing: true };
      }),
    );
    return json({ courses: out });
  }

  // GET /api/courses/generate?holes=9|18&difficulty=: a random course to edit before publishing (nothing is saved).
  if (parts[1] === "courses" && parts[2] === "generate" && parts.length === 3 && req.method === "GET") {
    const d = url.searchParams.get("difficulty");
    const difficulty: Difficulty = d === "easy" || d === "hard" ? d : "medium";
    const mode = url.searchParams.get("holes") === "18" ? "eighteen" : "nine";
    const category = url.searchParams.get("category") ?? "all";
    const holes = generateCourse(inCategory(ACTORS, category), mode, difficulty, secureRng());
    return json({ difficulty, category, holes }, 200, { "cache-control": "no-store" });
  }

  // GET /api/courses/public?q=&holes=9|18&sort=popular|recent&offset=: the public course directory.
  if (parts[1] === "courses" && parts[2] === "public" && parts.length === 3 && req.method === "GET") {
    const q = new URLSearchParams();
    for (const k of ["q", "holes", "sort", "offset"]) {
      const v = url.searchParams.get(k);
      if (v) q.set(k, v.slice(0, 40));
    }
    try {
      const dir = env.DIRECTORY.get(env.DIRECTORY.idFromName("directory"));
      return withHeaders(await dir.fetch(`https://directory/list?${q}`));
    } catch {
      return json({ error: "The course directory is unavailable right now" }, 503);
    }
  }

  // GET /api/tour?year=: The 6° Tour calendar, the live championship and the next (never any actors).
  if (parts[1] === "tour" && !parts[2] && req.method === "GET") {
    const y = Number(url.searchParams.get("year"));
    if (accountsOn(env)) await syncTour(env).catch((err) => console.error("tour sync", err));
    return json(tourCalendar(Number.isInteger(y) && y > 2000 ? y : null), 200, { "cache-control": "public, max-age=60" });
  }

  // GET /api/reveals: this week's shortest-route reveals (allowance, used, reset time from the
  // server clock: the Weekly Challenge boundary). Signed in: the account, across devices. Guests:
  // this device when accounts are on; otherwise the browser keeps count (server: false).
  if (parts[1] === "reveals" && !parts[2] && req.method === "GET") {
    const who = await revealer(env, req);
    const base = revealBase(who.account);
    if (!who.server) return json({ ...base, server: false }, 200, { "cache-control": "private, no-store" });
    try {
      const st = await rpc<{ used: number; pairs: string[] }>(env, "cl_reveal_status", { p_user: who.account, p_device: who.device || null, p_week: base.week });
      return json({ ...base, server: true, used: st.used, revealed: st.pairs ?? [] }, 200, { "cache-control": "private, no-store" });
    } catch {
      return json({ error: "Reveals are unavailable right now. Try again shortly." }, 503);
    }
  }

  // POST /api/reveal { room, playerId, token, hole }: a closed hole's shortest verified route.
  // Order: the room's competitive protection (never overridden by any allowance), then the route
  // (none known: nothing used), then the allowance, used once per pairing (revisiting is free).
  if (parts[1] === "reveal" && req.method === "POST") {
    if (!(await allowed(env, req, "reveal", 60, 10 * 60_000))) return json({ error: "Too many requests. Wait a moment and try again." }, 429);
    const body = await readJson(req);
    const code = String(body.room ?? "").toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{5}$/.test(code)) return json({ error: "Unknown game" }, 400);
    const res = await env.ROOMS.get(env.ROOMS.idFromName(code)).fetch("https://room/reveal", {
      method: "POST",
      body: JSON.stringify({ playerId: body.playerId, token: body.token, hole: body.hole }),
    });
    if (!res.ok) return withHeaders(res);
    const info = (await res.json()) as { locked: boolean; reason?: string; until?: number | null; start?: string; target?: string };
    if (info.locked) return json({ locked: true, reason: info.reason, until: info.until ?? null });
    const start = info.start!;
    const target = info.target!;
    const steps = VERIFIER.shortest(start, target, RULES.maxConnections);
    if (!steps) return json({ start, target, route: null });
    const who = await revealer(env, req);
    const base = revealBase(who.account);
    const pair = pairKey(start, target);
    if (!who.server) return json({ ...base, server: false, start, target, pair, route: { status: "verified", steps } });
    try {
      const r = await rpc<{ ok: boolean; free: boolean; used: number }>(env, "cl_reveal", {
        p_user: who.account, p_device: who.device || null, p_pair: pair, p_limit: base.limit, p_week: base.week,
      });
      if (!r.ok) return json({ ...base, server: true, used: r.used, limitReached: true });
      return json({ ...base, server: true, used: r.used, free: r.free, start, target, pair, route: { status: "verified", steps } });
    } catch {
      return json({ error: "Reveals are unavailable right now, so nothing was used. Try again shortly." }, 503);
    }
  }

  // POST /api/check-route { start, steps: [{ movie, actor }] }: each connection checked against
  // the film records (verified, invalid or unknown, with a reason). Nothing is stored.
  if (parts[1] === "check-route" && req.method === "POST") {
    if (!(await allowed(env, req, "check", 600, 10 * 60_000))) return json({ error: "Too many checks. Wait a moment and try again." }, 429);
    const body = await readJson(req, 8192);
    const start = cleanEntry(body.start);
    const raw = Array.isArray(body.steps) ? body.steps.slice(0, RULES.maxConnections) : [];
    const steps = raw.map((x) => ({ movie: cleanEntry((x as Step)?.movie), actor: cleanEntry((x as Step)?.actor) }));
    if (!start || steps.some((x) => !x.movie || !x.actor)) return json({ error: "Each connection needs a movie and an actor" }, 400);
    return json({ checks: VERIFIER.route(start, steps) });
  }

  // GET /api/meta: rules and actor names for the browser.
  if (parts[1] === "meta" && req.method === "GET") {
    return json(
      {
        rules: RULES, actors: ACTOR_NAMES, movies: MOVIE_LIST, reveals: REVEALS, coursePars: COURSE_PARS, courseIcons: COURSE_ICONS, categories: CATEGORY_OPTIONS,
        official: officialList(), families: familiesNow(), nextRefresh: nextRefresh(), featured: featured(), weekly: weeklyList(), accounts: accountsConfig(env),
        legal: { operator: env.LEGAL_OPERATOR || null, support: env.SUPPORT_EMAIL || null, privacy: env.PRIVACY_EMAIL || env.SUPPORT_EMAIL || null, region: env.DATA_REGION || null, jurisdiction: env.LEGAL_JURISDICTION || null },
        moveTo: moveTarget(env, url),
      },
      200,
      { "cache-control": "public, max-age=1800" },
    );
  }

  // GET /api/random-actor?difficulty=easy&not=Name: one actor drawn with the
  // difficulty's odds, for the Quick Play dice. Never the actor named in "not".
  if (parts[1] === "random-actor" && req.method === "GET") {
    const d = url.searchParams.get("difficulty");
    const difficulty: Difficulty = d === "easy" || d === "hard" ? d : "medium";
    const not = normalizeName(url.searchParams.get("not") ?? "");
    const exclude = new Set(ACTORS.filter((a) => normalizeName(a.name) === not).map((a) => a.name));
    const actor = pickActor(inCategory(ACTORS, url.searchParams.get("category")), difficulty, secureRng(), { exclude });
    return json({ name: actor.name }, 200, { "cache-control": "no-store" });
  }

  // The Daily Screen Test: GET today's puzzle; POST solve or guess (src/screentest.ts).
  if (parts[1] === "screen-test") return screenTestApi(req, env, parts[2]);

  // GET /api/daily: today's Daily Challenge (the same for everyone), with its clock.
  if (parts[1] === "daily" && req.method === "GET") {
    const now = Date.now();
    const today = dailyNumber(now);
    // ?n= asks for a past Daily (a shared link): never a future one, and never a different day instead.
    const asked = url.searchParams.get("n");
    const number = asked === null ? today : Number(asked);
    if (!Number.isInteger(number) || number < 1 || number > today)
      return json({ error: number > today ? `Daily #${number} hasn't happened yet. Today is #${today}.` : "Daily Challenges are numbered from #1." }, 404);
    const hole = dailyHole(ACTORS, number);
    if (number !== today)
      return json({ number, today, par: hole.par, start: hole.start, target: hole.target, nextAt: nextDailyAt(now), timer: dailyTimer(number) }, 200, { "cache-control": "public, max-age=60" });
    // Today's actors stay on the server until the player starts: only initials are sent. A player who
    // has started (this device or account opened today's Daily room) sees the names on any device,
    // and a signed-in player's verified result comes back with them, so a finished Daily stays revealed.
    // Started means any of: a Daily room for this device, the account or any device linked to it; the
    // account's result (verified, or imported from a device it played on); or a Daily room this device
    // holds the code of and played in (rooms opened before per-player rooms were recorded).
    const account = await accountOf(env, req);
    const hash = await playerHash(req);
    const [mine, devices] = account
      ? await Promise.all([
          select<{ strokes: number; par: number; completed: boolean }>(env, "daily_results", `select=strokes,par,completed&user_id=eq.${account}&daily_number=eq.${number}`).then((r) => r[0]).catch(() => undefined),
          select<{ device_hash: string }>(env, "player_devices", `select=device_hash&user_id=eq.${account}&limit=10`).catch(() => []),
        ])
      : [undefined, []];
    const keys = [...new Set([hash, ...devices.map((x) => x.device_hash)].filter(Boolean))].map((h) => `d:${h}`);
    if (account) keys.splice(1, 0, `u:${account}`);
    const slots = env.COURSES.get(env.COURSES.idFromName(`daily-slots:${number}`));
    const { slot } = (await (await slots.fetch("https://course/slot", { method: "POST", body: JSON.stringify({ keys: keys.slice(0, 12) }) })).json().catch(() => ({ slot: null }))) as {
      slot: { code: string } | null;
    };
    let held = false;
    const room = (url.searchParams.get("room") ?? "").toUpperCase();
    if (!slot && !mine && hash && /^[A-HJ-NP-Z2-9]{5}$/.test(room)) {
      const r = (await (await env.ROOMS.get(env.ROOMS.idFromName(room)).fetch("https://room/played", { method: "POST", body: JSON.stringify({ hash }) })).json().catch(() => ({}))) as { played?: boolean; daily?: number | null };
      held = r.played === true && r.daily === number;
    }
    const started = Boolean(slot || mine || held);
    return json(
      {
        number, today, par: hole.par, nextAt: nextDailyAt(now), timer: dailyTimer(number),
        ...(started ? { start: hole.start, target: hole.target, started: true } : { initials: { start: initialsOf(hole.start), target: initialsOf(hole.target) } }),
        ...(slot ? { room: slot.code } : {}),
        ...(mine ? { mine: { strokes: mine.strokes, par: mine.par, completed: mine.completed } } : {}),
      },
      200,
      { "cache-control": "private, no-store" },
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
    // Pass & Play has no separate host name: the first player named starts the room.
    const firstPassName = Array.isArray((body.duel as { names?: unknown[] } | undefined)?.names)
      ? cleanName((body.duel as { names: unknown[] }).names[0])
      : "";
    const name = cleanName(body.name) || (solo ? "You" : "") || firstPassName;
    if (!name) return json({ error: "Please enter your name" }, 400);
    // Today's Daily: one room per player (device, and account when signed in). Opening it again
    // returns the same room, on the same clock; once it's over, a new room is practice.
    let dailyReplay = false;
    let slotKeys: string[] = [];
    const slots = daily ? env.COURSES.get(env.COURSES.idFromName(`daily-slots:${daily}`)) : null;
    if (slots) {
      const account = await accountOf(env, req);
      slotKeys = [`d:${await playerHash(req)}`, ...(account ? [`u:${account}`] : [])];
      const { slot } = (await (await slots.fetch("https://course/slot", { method: "POST", body: JSON.stringify({ keys: slotKeys }) })).json()) as {
        slot: { code: string; playerId: string; token: string; name: string } | null;
      };
      if (slot) {
        const info = await env.ROOMS.get(env.ROOMS.idFromName(slot.code)).fetch("https://room/info");
        const phase = info.ok ? ((await info.json()) as { phase?: string }).phase : null;
        if (phase === "lobby" || phase === "playing") return json({ ...slot, resumed: true });
        dailyReplay = true;
      }
    }
    let settings = daily
      ? sanitizeSettings({ mode: "quick", difficulty: "medium", timer: dailyTimer(daily) })
      : sanitizeSettings(body.settings);
    // Quick Duel: one pairing. Pass & Play names every player up front (one device).
    const duelRaw = (body.duel && typeof body.duel === "object" ? body.duel : null) as { style?: unknown; players?: unknown; names?: unknown } | null;
    let duel: { style: DuelStyle; players: number } | undefined;
    let passNames: string[] = [];
    if (duelRaw && !solo && !daily) {
      const style = DUEL_STYLES.includes(duelRaw.style as DuelStyle) ? (duelRaw.style as DuelStyle) : "live";
      if (style === "pass") {
        passNames = (Array.isArray(duelRaw.names) ? duelRaw.names : []).map(cleanName).filter(Boolean).slice(0, RULES.maxPlayers);
        if (passNames.length < 2) return json({ error: "Enter at least two players' names" }, 400);
      }
      const players = style === "pass" ? passNames.length : Math.min(RULES.maxPlayers, Math.max(2, Math.round(Number(duelRaw.players)) || 2));
      duel = { style, players };
      settings = { ...settings, mode: "quick" };
    }
    // A live round on a saved course: its holes, pars, order and timer, exactly as published.
    let fixed: unknown;
    let courseRef: unknown;
    const courseCode = typeof body.course === "string" ? body.course.toUpperCase() : "";
    if (courseCode && !solo) {
      if (!COURSE_RE.test(courseCode)) return json({ error: "Course codes are 6 letters and numbers" }, 400);
      if (!isOpen(courseCode)) return json({ error: "This course isn't open yet" }, 404);
      // A live championship is played solo, so nobody sees its holes before their own ranked round.
      if (tourLive(courseCode)) return json({ error: "Championships on The 6° Tour are played solo while they're live" }, 403);
      const res = await (await courseStub(env, courseCode)).fetch("https://course/def");
      if (!res.ok) return withHeaders(res);
      const c = (await res.json()) as { code: string; name: string; settings: { holes: number; timer: number }; holes: unknown[] };
      const { format, handicap } = (body.settings as { format?: unknown; handicap?: unknown } | undefined) ?? {};
      settings = sanitizeSettings({ mode: c.settings.holes === 18 ? "eighteen" : "nine", difficulty: "medium", timer: c.settings.timer, format, handicap } as Partial<Settings>);
      fixed = c.holes;
      courseRef = { code: c.code, name: c.name, attemptId: "", live: true };
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = newCode();
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      const init = await stub.fetch("https://room/init", {
        method: "POST",
        body: JSON.stringify({ code, settings, solo, daily, dailyReplay, fixed, courseRef, duel }),
      });
      if (init.status === 409) continue;
      if (!init.ok) return json({ error: "Could not create the room" }, 500);
      if (passNames.length) {
        // Pass & Play: every player joins now, on this device; it plays each turn in order.
        const seats: Record<string, unknown>[] = [];
        for (const n of passNames) {
          const j = await stub.fetch("https://room/join", { method: "POST", body: JSON.stringify({ name: n, playerHash: await playerHash(req) }) });
          if (!j.ok) return withHeaders(j);
          seats.push((await j.json()) as Record<string, unknown>);
        }
        return json({ code, ...seats[0], seats });
      }
      const join = await stub.fetch("https://room/join", { method: "POST", body: JSON.stringify({ name, playerHash: await playerHash(req) }) });
      const data = (await join.json()) as Record<string, unknown>;
      if (slots && join.ok && !dailyReplay)
        await slots.fetch("https://course/slot", { method: "POST", body: JSON.stringify({ keys: slotKeys, claim: { code, playerId: data.playerId, token: data.token, name: data.name } }) });
      return json({ code, ...data, ...(dailyReplay ? { practice: true } : {}) }, join.status);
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
    if (body.kind === "round") return shareRound(env, body, creatorHash);
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = newCode(6);
      if (OFFICIAL.has(code)) continue;
      const def =
        body.kind === "custom"
          ? customCourse(body, ACTORS, code, Date.now())
          : generatedCourse(body, ACTORS, secureRng(), code, Date.now());
      if (!def.ok) return json({ error: def.error }, 400);
      def.value.visibility = cleanVisibility(body.visibility);
      const stub = (await courseStub(env, code));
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
    // A Weekly Challenge course stays closed (unseen and unplayed) until its week starts.
    if (!isOpen(code)) return json({ error: "This course isn't open yet" }, 404);
    const stub = (await courseStub(env, code));
    const keyHeader = req.headers.get("x-player-key") ?? "";
    const viewer = KEY_RE.test(keyHeader) ? await sha256(keyHeader) : "";

    // GET: summary and leaderboard; holes and routes only once you've finished it.
    if (parts.length === 3 && req.method === "GET")
      return withHeaders(await stub.fetch(`https://course/info${withAccount(viewer, await accountOf(env, req))}`));

    // POST .../attempts: start an attempt, played in a solo room of its own.
    if (parts[3] === "attempts" && req.method === "POST") {
      if (!(await allowed(env, req, "create", 20, 10 * 60_000)))
        return json({ error: "Too many games started. Try again in a few minutes." }, 429);
      if (!viewer) return json({ error: "Missing player key" }, 400);
      const body = await readJson(req);
      const name = cleanName(body.name) || "Player";
      const tour = editionOf(code);
      for (let attempt = 0; attempt < 6; attempt++) {
        const roomCode = newCode();
        const room = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
        const info = await room.fetch("https://room/info");
        if (info.status !== 404) continue; // room code taken
        // The 6° Tour: a signed-in player's first round of a live championship course is their one
        // ranked entry, registered before the round starts. Guests, replays and rounds after this
        // device has already played the course are unranked.
        let ranked: { ranked: boolean; reason?: string; room?: string } | null = null;
        // A monthly edition: only a Ranked round of the edition live now counts on its leaderboard.
        const edition = parseEdition(code);
        if (tour) {
          ranked = { ranked: false, reason: tourLive(code) ? "guest" : "closed" };
          const user = tourLive(code) && accountsOn(env) ? await authUser(env, req).catch(() => null) : null;
          if (user) {
            const mine = ((await (await stub.fetch(`https://course/info?viewer=${viewer}`)).json()) as { mine?: unknown[] }).mine ?? [];
            await syncTour(env).catch((err) => console.error("tour sync", err));
            ranked = mine.length
              ? { ranked: false, reason: "played" }
              : await rpc<{ ranked: boolean; reason?: string; room?: string }>(env, "tour_enter", { p_user: user.id, p_code: code, p_room: roomCode }).catch(() => ({ ranked: false, reason: "unavailable" }));
          }
        }
        const started = await stub.fetch("https://course/attempt", {
          method: "POST",
          body: JSON.stringify({ playerHash: viewer, account: await accountOf(env, req), name, roomCode, ...(ranked ? { allowCompetitive: ranked.ranked } : edition ? { allowCompetitive: rankedNow(edition) } : legacyTimed(code) ? { allowCompetitive: false } : {}) }),
        });
        if (!started.ok) return withHeaders(started);
        const { attemptId, competitive, course } = (await started.json()) as {
          attemptId: string;
          competitive: boolean;
          course: { name: string; createdAt: number; holes: unknown[]; settings: { holes: number; timer: number } };
        };
        const settings = { mode: course.settings.holes === 18 ? "eighteen" : "nine", difficulty: "medium", timer: course.settings.timer };
        const init = await room.fetch("https://room/init", {
          method: "POST",
          // Timed rounds hold hole 1 until Play, so the actors and the clock are revealed together.
          body: JSON.stringify({ code: roomCode, settings, solo: true, hold: settings.timer > 0, fixed: course.holes, courseRef: { code, name: course.name, attemptId, competitive, version: `${code}@${course.createdAt}` } }),
        });
        if (!init.ok) return json({ error: "Could not start the course" }, 500);
        const join = await room.fetch("https://room/join", { method: "POST", body: JSON.stringify({ name, playerHash: viewer }) });
        const data = (await join.json()) as Record<string, unknown>;
        return json({ code: roomCode, competitive, ...(ranked ? { tour: ranked } : {}), ...data }, join.status);
      }
      return json({ error: "Could not find a free room. Please try again." }, 503);
    }

    // POST .../rename: the creator changes the name or description (nothing else).
    if (parts[3] === "rename" && req.method === "POST") {
      if (!viewer) return json({ error: "Missing player key" }, 400);
      const body = await readJson(req);
      return withHeaders(
        await stub.fetch("https://course/rename", {
          method: "POST",
          body: JSON.stringify({ playerHash: viewer, name: body.name, description: body.description, icon: body.icon }),
        }),
      );
    }

    // POST .../visibility: the creator makes the course public (listed) or private (code and link only).
    if (parts[3] === "visibility" && req.method === "POST") {
      if (!viewer) return json({ error: "Missing player key" }, 400);
      const body = await readJson(req);
      return withHeaders(
        await stub.fetch("https://course/visibility", {
          method: "POST",
          body: JSON.stringify({ playerHash: viewer, visibility: cleanVisibility(body.visibility) }),
        }),
      );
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
        await stub.fetch("https://room/join", { method: "POST", body: JSON.stringify({ name: body.name, playerHash: await playerHash(req) }) }),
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

/**
 * Publish a finished solo golf round as a course, exactly as it was played,
 * with the round as the first leaderboard result. Asking twice returns the
 * same course.
 */
async function shareRound(env: Env, body: Record<string, unknown>, creatorHash: string): Promise<Response> {
  const roomCode = String(body.room ?? "").toUpperCase();
  if (!CODE_RE.test(roomCode)) return json({ error: "Room codes are 5 letters and numbers" }, 400);
  const room = env.ROOMS.get(env.ROOMS.idFromName(roomCode));
  const exp = await room.fetch("https://room/export", { method: "POST", body: JSON.stringify({ playerId: body.playerId, token: body.token }) });
  if (!exp.ok) return withHeaders(exp);
  const round = (await exp.json()) as {
    sharedAs: string | null;
    name: string;
    keyHash: string | null;
    settings: { mode: string; timer: number; difficulty: string };
    holes: { number: number; par: 4 | 5 | 6 | 7; start: string; target: string }[];
    report: { scores: (number | null)[]; statuses: unknown[]; routes: unknown[] };
  };
  if (round.sharedAs) return json({ code: round.sharedAs, existing: true });
  if (round.keyHash && round.keyHash !== creatorHash) return json({ error: "Only the player who played this round can share it" }, 403);
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = newCode(6);
    const def = courseFromRound(body, round, cleanName(body.creator) || round.name, code, Date.now());
    if (!def.ok) return json({ error: def.error }, 400);
    def.value.visibility = cleanVisibility(body.visibility);
    const stub = (await courseStub(env, code));
    const init = await stub.fetch("https://course/init", { method: "POST", body: JSON.stringify({ course: def.value, creatorHash }) });
    if (init.status === 409) continue;
    if (!init.ok) return json({ error: "Could not save the course" }, 500);
    // The round itself is the first result: same holes, same pars, same settings.
    await stub.fetch("https://course/import", {
      method: "POST",
      body: JSON.stringify({ playerHash: creatorHash, name: def.value.creator, roomCode, ...round.report }),
    });
    await room.fetch("https://room/shared", { method: "POST", body: JSON.stringify({ code }) });
    return json({ code, name: def.value.name });
  }
  return json({ error: "Could not find a free course code. Please try again." }, 503);
}

/**
 * Maintenance for the connection database: figures for calibration, manual
 * review of a credit, and aliases for misspellings. Off unless the
 * ADMIN_TOKEN secret is set (it is never in the code or the repository).
 */
async function admin(req: Request, env: Env, action: string): Promise<Response> {
  const auth = req.headers.get("authorization") ?? "";
  if (!env.ADMIN_TOKEN || auth.length !== env.ADMIN_TOKEN.length + 7 || !timingSafe(auth, `Bearer ${env.ADMIN_TOKEN}`))
    return json({ error: "Not found" }, 404);
  const stub = atlasStub(env);
  if (action === "insights" && req.method === "GET") return withHeaders(await stub.fetch("https://atlas/insights"));
  if (action === "events" && req.method === "GET")
    return withHeaders(await env.DIRECTORY.get(env.DIRECTORY.idFromName("directory")).fetch("https://dir/events"));
  if ((action === "review" || action === "alias") && req.method === "POST")
    return withHeaders(await stub.fetch(`https://atlas/${action}`, { method: "POST", body: JSON.stringify(await readJson(req)) }));
  return json({ error: "Not found" }, 404);
}

/**
 * Account actions. Every one checks the player with Supabase Auth first, and
 * everything that changes their record is read or computed here, never taken
 * from the device as is.
 */
async function account(req: Request, env: Env, action: string): Promise<Response> {
  if (!accountsOn(env)) return json({ error: "Accounts aren't available yet" }, 503);
  if (!(await allowed(env, req, "account", 240, 3600_000))) return json({ error: "Too many requests. Try again later." }, 429);
  let user;
  try {
    user = await authUser(env, req);
  } catch {
    return json({ error: "Accounts are unavailable right now. Your games still count on this device." }, 503);
  }
  if (!user) return json({ error: "Please sign in again" }, 401);
  const device = await playerHash(req);
  try {
    // Link this device: its community contributions then count for the account.
    if (action === "link" && req.method === "POST") {
      if (device) await insertIgnore(env, "player_devices", { user_id: user.id, device_hash: device });
      return json({ ok: true });
    }
    // One-time import of this device's progress (marked imported; capped in the database).
    if (action === "import" && req.method === "POST") {
      if (!device) return json({ error: "Missing player key" }, 400);
      if (!(await allowed(env, req, "import", 10, 3600_000))) return json({ error: "Too many imports. Try again later." }, 429);
      const body = await readJson(req, 65_536);
      return json(await rpc(env, "import_local", { p_user: user.id, p_device: device, p_summary: cleanImport(body) }));
    }
    // Record a finished game, read from the game room itself.
    if (action === "claim" && req.method === "POST") {
      const body = await readJson(req);
      const code = String(body.room ?? "").toUpperCase();
      if (!/^[A-HJ-NP-Z2-9]{5}$/.test(code)) return json({ error: "Unknown game" }, 400);
      const res = await env.ROOMS.get(env.ROOMS.idFromName(code)).fetch("https://room/result", {
        method: "POST",
        body: JSON.stringify({ playerId: body.playerId, token: body.token, hole: body.hole }),
      });
      if (!res.ok) return withHeaders(res);
      const { record, perfect } = (await res.json()) as { record: Record<string, unknown>; perfect?: { pair: string; perfect: boolean; n: number }[] };
      const out = await rpc<Record<string, unknown>>(env, "record_game", { p_user: user.id, p_game: record });
      // Perfect Connections: each pairing counts once, on its first eligible result (no farming).
      if (perfect?.length) {
        const p = await rpc<{ achievements?: string[] }>(env, "cl_record_perfect", { p_user: user.id, p_holes: perfect }).catch(() => null);
        if (p?.achievements?.length) out.achievements = [...((out.achievements as string[]) ?? []), ...p.achievements];
      }
      return json(out);
    }
    // Delete the account: typed confirmation and re-authentication first. Groups the player
    // owns are handed over, their device keys are unlinked from community routes, then the
    // account and (by cascade) everything stored for it is deleted.
    if (action === "" && req.method === "DELETE") {
      if (!(await allowed(env, req, "delete", 6, 3600_000))) return json({ error: "Too many attempts. Please try again later." }, 429);
      const body = await readJson(req, 1024);
      if (body.confirm !== "DELETE") return json({ error: "Type DELETE to confirm" }, 400);
      if (!(await reauthenticated(env, req, user, typeof body.password === "string" ? body.password : "")))
        return json({ error: body.password ? "That password isn't right" : "Please enter your password", reauth: true }, 403);
      const prep = await rpc<{ devices?: string[] }>(env, "cl_prepare_delete", { p_user: user.id });
      const devices = (prep.devices ?? []).filter((d) => /^[0-9a-f]{64}$/.test(d));
      if (devices.length) await atlasStub(env).fetch("https://atlas/forget", { method: "POST", body: JSON.stringify({ players: devices }) });
      await deleteUser(env, user.id);
      return json({ ok: true });
    }
  } catch {
    return json({ error: "Accounts are unavailable right now. Your games still count on this device." }, 503);
  }
  return json({ error: "Not found" }, 404);
}

/** Link previews for shared links. Actor names are only used when they are real 6° to the pin actors. */
const BY_NAME = new Map(ACTOR_NAMES.map((n) => [normalizeName(n), n]));
function previewFor(url: URL): Preview | null {
  const p = url.pathname;
  if (p === "/q") {
    const s = BY_NAME.get(normalizeName(url.searchParams.get("s") ?? ""));
    const t = BY_NAME.get(normalizeName(url.searchParams.get("t") ?? ""));
    const par = Number(url.searchParams.get("p"));
    if (!s || !t || ![4, 5, 6, 7].includes(par)) return null;
    return { title: `Can you link ${s} to ${t}?`, description: `A 6° to the pin challenge. Par ${par}: link the two actors through their films in as few strokes as you can.` };
  }
  let m = p.match(/^\/daily(?:\/(\d{1,5}))?\/?$/);
  if (m) {
    const today = dailyNumber(Date.now());
    const n = m[1] ? Number(m[1]) : today;
    if (n < 1 || n > today) return null;
    return { title: `6° to the pin Daily Challenge #${n}`, description: n === today ? "Everyone gets the same two actors today. Can you link them under par?" : "A past Daily Challenge, playable for practice." };
  }
  if ((m = p.match(/^\/c\/([A-Za-z0-9]{6})\/?$/))) {
    const c = OFFICIAL.get(m[1].toUpperCase());
    return c
      ? { title: `${c.name} · 6° to the pin`, description: `An official 6° to the pin course: ${c.holes.length} holes, par ${c.holes.reduce((n, h) => n + h.par, 0)}. ${c.description}` }
      : { title: "A 6° to the pin course challenge", description: "Same holes, same pars, one leaderboard. Can you beat your friends?" };
  }
  if (/^\/join\/[A-Za-z0-9]{5}\/?$/.test(p)) return { title: "Join my 6° to the pin game", description: "Connect the stars. Beat the par. Tap to join the room and play together." };
  return null;
}

function timingSafe(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function withHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  return out;
}

export default {
  /** Hourly (wrangler.jsonc triggers): copy the Tour calendar to Supabase, settle closed championships and apply weekly PP adjustments. */
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    if (!accountsOn(env)) return;
    await syncTour(env, true);
    console.log("tour tick", JSON.stringify(await rpc(env, "tour_tick", {})));
    // Weekly Player Points adjustments for completed weeks (idempotent; usually nothing to do).
    console.log("pp tick", JSON.stringify(await rpc(env, "pp_tick", {})));
  },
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
    return serveStatic(req, url, previewFor(url), accountsOn(env) ? new URL(env.SUPABASE_URL!).origin : "");
  },
} satisfies ExportedHandler<Env>;

/** On an old address, where the browser should move to (the app itself still answers on both). */
function moveTarget(env: Env, url: URL): string | null {
  const to = (env.MOVE_TO ?? "").trim().replace(/\/$/, "");
  // https only (plain http just for local testing on localhost).
  if (!/^(https:\/\/[a-z0-9.-]+|http:\/\/localhost(:\d+)?)$/.test(to) || new URL(to).host === url.host) return null;
  const from = (env.MOVE_FROM ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return from.includes(url.host.toLowerCase()) ? to : null;
}
