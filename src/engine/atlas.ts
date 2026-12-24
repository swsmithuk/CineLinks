/**
 * The 6° to the pin connection database ("the atlas"). Every completed route a
 * player submits is kept, and broken into actor–movie credits, so the game
 * learns which actors share which films as people play.
 *
 * Nothing here is treated as fact. Players check each other's routes on an
 * honour system, so every credit carries a status:
 *   unverified    submitted, not independently confirmed
 *   corroborated  submitted by two or more different players
 *   disputed      challenged often enough to be doubted
 *   verified      confirmed by a person or a reliable movie database
 *   rejected      confirmed wrong
 * Corroboration raises confidence but is never called verification.
 * Disputed and rejected credits are left out of records and of the
 * shortest-route search until someone resolves them.
 *
 * The store only needs a SQL connection with SQLite's dialect, so it runs
 * in a Durable Object in production and in plain Node in the tests.
 */
import { CreditGraph, type PathStep } from "./graph";
import { ACTOR_ALIASES, actorKey, movieKey, pairKey } from "./normalize";

export interface Sql {
  exec(query: string, ...params: unknown[]): { toArray(): Record<string, unknown>[] };
}

export type CreditStatus = "unverified" | "corroborated" | "disputed" | "verified" | "rejected";
const STRENGTH: Record<CreditStatus, number> = { rejected: 0, disputed: 1, unverified: 2, corroborated: 3, verified: 4 };
const weakest = (list: CreditStatus[]): CreditStatus =>
  list.reduce<CreditStatus>((w, s) => (STRENGTH[s] < STRENGTH[w] ? s : w), "verified");

export interface RouteSubmission {
  /** Stable id for this exact submission (room, round, hole, player): retries reuse it. */
  id: string;
  /** Pseudonymous player id (a hash of the device key), or null if unknown. */
  player: string | null;
  start: string;
  target: string;
  par: number;
  steps: { movie: string; actor: string }[];
  mode: string;
  timed: boolean;
  /** Which game, course or challenge it came from. */
  ref: string;
  at: number;
}

/** Any finished hole, completed or not: for completion and give-up rates. */
export interface HoleOutcome {
  id: string;
  player: string | null;
  start: string;
  target: string;
  par: number;
  status: "completed" | "incomplete" | "gave-up";
  strokes: number;
  mode: string;
  timed: boolean;
  at: number;
}

export interface Achievements {
  /** Shorter than any earlier eligible route for the pairing (same timing). */
  record: boolean;
  /** Equal to the existing community record. */
  matched: boolean;
  /** Better than the player's own earlier best for the pairing. */
  personalBest: boolean;
  /** The first route anyone has recorded for the pairing. */
  firstRoute: boolean;
  /** Connections (actor–movie–actor) nobody had recorded before. */
  newConnections: number;
}

export interface Benchmarks {
  personalBest: number | null;
  record: { strokes: number; provisional: boolean; timed: boolean } | null;
  shortest: { strokes: number; provisional: boolean } | null;
}

export interface IngestResult {
  routeId: string;
  status: CreditStatus;
  achievements: Achievements;
  benchmarks: Benchmarks;
  duplicate?: boolean;
  limited?: boolean;
}

/** Most routes one player can add in a day; protects against spam. */
export const DAILY_ROUTE_LIMIT = 400;
const DAY = 86_400_000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS actors (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, name TEXT NOT NULL, curated INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS actor_aliases (key TEXT PRIMARY KEY, actor_id INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS movies (id INTEGER PRIMARY KEY, key TEXT NOT NULL, year INTEGER NOT NULL DEFAULT 0, title TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(key, year))`,
  `CREATE TABLE IF NOT EXISTS movie_aliases (key TEXT NOT NULL, year INTEGER NOT NULL, movie_id INTEGER NOT NULL, PRIMARY KEY (key, year))`,
  // Actor appears in movie: the fact a connection rests on.
  `CREATE TABLE IF NOT EXISTS credits (actor_id INTEGER NOT NULL, movie_id INTEGER NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL,
     contributors INTEGER NOT NULL DEFAULT 0, disputes INTEGER NOT NULL DEFAULT 0, review TEXT, PRIMARY KEY (actor_id, movie_id)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS credits_movie ON credits (movie_id)`,
  // One row per player per credit and kind ('c' contributed, 'd' disputed), so nobody counts twice.
  `CREATE TABLE IF NOT EXISTS credit_votes (actor_id INTEGER NOT NULL, movie_id INTEGER NOT NULL, player TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL,
     PRIMARY KEY (actor_id, movie_id, player, kind)) WITHOUT ROWID`,
  // A connection as submitted: two actors and the movie between them (a < b, so either direction).
  `CREATE TABLE IF NOT EXISTS connections (a INTEGER NOT NULL, b INTEGER NOT NULL, movie_id INTEGER NOT NULL, a_text TEXT NOT NULL, movie_text TEXT NOT NULL, b_text TEXT NOT NULL,
     first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, submissions INTEGER NOT NULL DEFAULT 0, contributors INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (a, b, movie_id)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS connection_players (a INTEGER NOT NULL, b INTEGER NOT NULL, movie_id INTEGER NOT NULL, player TEXT NOT NULL, PRIMARY KEY (a, b, movie_id, player)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS routes (id TEXT PRIMARY KEY, player TEXT, start_id INTEGER NOT NULL, target_id INTEGER NOT NULL, pair TEXT NOT NULL,
     strokes INTEGER NOT NULL, par INTEGER NOT NULL, mode TEXT NOT NULL, timed INTEGER NOT NULL, ref TEXT NOT NULL, steps TEXT NOT NULL, at INTEGER NOT NULL,
     rejected INTEGER NOT NULL DEFAULT 0, f_record INTEGER NOT NULL DEFAULT 0, f_matched INTEGER NOT NULL DEFAULT 0, f_pb INTEGER NOT NULL DEFAULT 0,
     f_first INTEGER NOT NULL DEFAULT 0, new_links INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS routes_pair ON routes (pair, timed, strokes)`,
  `CREATE INDEX IF NOT EXISTS routes_player ON routes (player, pair)`,
  `CREATE INDEX IF NOT EXISTS routes_player_at ON routes (player, at)`,
  `CREATE TABLE IF NOT EXISTS outcomes (id TEXT PRIMARY KEY, player TEXT, pair TEXT NOT NULL, par INTEGER NOT NULL, status TEXT NOT NULL, strokes INTEGER NOT NULL,
     mode TEXT NOT NULL, timed INTEGER NOT NULL, at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS outcomes_pair ON outcomes (pair)`,
];

interface CreditRow {
  contributors: number;
  disputes: number;
  review: string | null;
}

export function creditStatus(c: CreditRow): CreditStatus {
  if (c.review === "verified" || c.review === "rejected") return c.review;
  if (c.disputes > 0 && c.disputes * 2 >= Math.max(1, c.contributors)) return "disputed";
  return c.contributors >= 2 ? "corroborated" : "unverified";
}
const usable = (s: CreditStatus) => s !== "disputed" && s !== "rejected";

interface StoredStep {
  movie: string;
  actor: string;
  m: number;
  a: number;
}

export class Atlas {
  private graph: CreditGraph | null = null;
  private curated: Map<string, string>;
  /** Credits the shortest-route search may use (actor key|movie key|year), or null to use every usable credit. */
  private reference: Set<string> | null;

  constructor(
    private sql: Sql,
    curatedNames: string[] = [],
    reference: { actor: string; title: string; year: number }[] | null = null,
  ) {
    this.curated = new Map(curatedNames.map((n) => [actorKey(n), n]));
    this.reference = reference && new Set(reference.flatMap((r) => {
      const a = actorKey(r.actor), m = movieKey(r.title).key;
      return [`${a}|${m}|${r.year}`, `${a}|${m}|0`];
    }));
    for (const q of SCHEMA) sql.exec(q);
  }

  private rows<T = Record<string, unknown>>(q: string, ...p: unknown[]): T[] {
    return this.sql.exec(q, ...p).toArray() as T[];
  }
  private one<T = Record<string, unknown>>(q: string, ...p: unknown[]): T | undefined {
    return this.rows<T>(q, ...p)[0];
  }

  // ---------- Identities ----------

  /** The actor id for a name, created if new. Aliases and the curated list give the canonical spelling. */
  actorId(name: string, now: number, create = true): number | null {
    let key = actorKey(name);
    if (!key) return null;
    const alias = this.one<{ actor_id: number }>(`SELECT actor_id FROM actor_aliases WHERE key = ?`, key);
    if (alias) return alias.actor_id;
    const built = ACTOR_ALIASES[key];
    if (built) key = actorKey(built);
    const found = this.one<{ id: number }>(`SELECT id FROM actors WHERE key = ?`, key);
    if (found) return found.id;
    if (!create) return null;
    const canonical = this.curated.get(key) ?? built ?? name.trim();
    const row = this.one<{ id: number }>(
      `INSERT INTO actors (key, name, curated, created_at) VALUES (?, ?, ?, ?) RETURNING id`,
      key,
      canonical,
      this.curated.has(key) ? 1 : 0,
      now,
    );
    return row!.id;
  }

  /**
   * The movie id for a title. A year ("Heat (1995)") keeps same-titled films
   * apart. A title with no year joins the one film of that title already
   * known, but never guesses between several.
   */
  movieId(raw: string, now: number, create = true): number | null {
    const mk = movieKey(raw);
    if (!mk.key) return null;
    const alias = this.one<{ movie_id: number }>(`SELECT movie_id FROM movie_aliases WHERE key = ? AND year = ?`, mk.key, mk.year);
    if (alias) return alias.movie_id;
    const exact = this.one<{ id: number }>(`SELECT id FROM movies WHERE key = ? AND year = ?`, mk.key, mk.year);
    if (exact) return exact.id;
    if (mk.year === 0) {
      const dated = this.rows<{ id: number }>(`SELECT id FROM movies WHERE key = ? LIMIT 2`, mk.key);
      if (dated.length === 1) return dated[0].id;
    }
    if (!create) return null;
    return this.one<{ id: number }>(
      `INSERT INTO movies (key, year, title, created_at) VALUES (?, ?, ?, ?) RETURNING id`,
      mk.key,
      mk.year,
      mk.title,
      now,
    )!.id;
  }

  // ---------- Recording ----------

  /** Record one finished hole (for completion and give-up rates). Idempotent by id. */
  recordOutcome(o: HoleOutcome) {
    const a = this.actorId(o.start, o.at);
    const b = this.actorId(o.target, o.at);
    if (a === null || b === null) return;
    this.sql.exec(
      `INSERT OR IGNORE INTO outcomes (id, player, pair, par, status, strokes, mode, timed, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      o.id,
      o.player,
      pairKey(a, b),
      o.par,
      o.status,
      o.strokes,
      o.mode,
      o.timed ? 1 : 0,
      o.at,
    );
  }

  /**
   * Record a completed route. Safe to repeat: the same id is only stored
   * once, and a retry gets the original achievements back.
   */
  ingest(r: RouteSubmission): IngestResult | null {
    const now = r.at;
    const steps = r.steps.filter((s) => s && s.movie && s.actor);
    if (!steps.length || steps.length !== r.steps.length) return null;
    const startId = this.actorId(r.start, now);
    const targetId = this.actorId(r.target, now);
    if (startId === null || targetId === null || startId === targetId) return null;
    const pair = pairKey(startId, targetId);

    const existing = this.one<Record<string, number | string>>(`SELECT * FROM routes WHERE id = ?`, r.id);
    if (existing) return this.resultFor(existing, true);

    const limited =
      r.player !== null &&
      (this.one<{ n: number }>(`SELECT count(*) AS n FROM routes WHERE player = ? AND at > ?`, r.player, now - DAY)?.n ?? 0) >=
        DAILY_ROUTE_LIMIT;
    if (limited) {
      const b = this.benchmarks(startId, targetId, r.timed, r.player);
      return { routeId: r.id, status: "unverified", achievements: noAchievements(), benchmarks: b, limited: true };
    }

    // The standing before this route.
    const firstRoute = !this.one(`SELECT 1 FROM routes WHERE pair = ? LIMIT 1`, pair);
    const prevRecord = this.recordRoute(pair, r.timed)?.strokes ?? null;
    const prevBest = r.player ? this.personalBest(pair, r.player) : null;

    // Resolve every name first, so a route that does not reach the target writes nothing.
    const ids = steps.map((s) => ({ a: this.actorId(s.actor, now), m: this.movieId(s.movie, now) }));
    if (ids.some((x) => x.a === null || x.m === null)) return null;
    if (ids[ids.length - 1].a !== targetId) return null;

    // Break the route into connections and credits.
    const chain = [startId];
    const stored: StoredStep[] = [];
    let newConnections = 0;
    let prevText = r.start;
    steps.forEach((s, i) => {
      const a = chain[chain.length - 1];
      const b = ids[i].a!;
      const m = ids[i].m!;
      this.addCredit(a, m, r.player, now);
      this.addCredit(b, m, r.player, now);
      if (a !== b && this.addConnection(a, b, m, prevText, s.movie, s.actor, r.player, now)) newConnections += 1;
      chain.push(b);
      stored.push({ movie: s.movie, actor: s.actor, m, a: b });
      prevText = s.actor;
    });

    const strokes = steps.length;
    const status = this.routeStatus(chain, stored);
    const eligible = usable(status);
    const ach: Achievements = {
      firstRoute,
      record: eligible && !firstRoute && prevRecord !== null && strokes < prevRecord,
      matched: eligible && prevRecord !== null && strokes === prevRecord,
      personalBest: eligible && prevBest !== null && strokes < prevBest,
      newConnections,
    };
    // A first route is also the first record for its timing.
    if (eligible && prevRecord === null && !firstRoute) ach.record = true;
    this.sql.exec(
      `INSERT INTO routes (id, player, start_id, target_id, pair, strokes, par, mode, timed, ref, steps, at, f_record, f_matched, f_pb, f_first, new_links)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.id,
      r.player,
      startId,
      targetId,
      pair,
      strokes,
      r.par,
      r.mode,
      r.timed ? 1 : 0,
      r.ref.slice(0, 64),
      JSON.stringify(stored),
      now,
      ach.record ? 1 : 0,
      ach.matched ? 1 : 0,
      ach.personalBest ? 1 : 0,
      ach.firstRoute ? 1 : 0,
      newConnections,
    );
    return {
      routeId: r.id,
      status,
      achievements: ach,
      benchmarks: this.benchmarks(startId, targetId, r.timed, r.player),
    };
  }

  private resultFor(row: Record<string, number | string>, duplicate: boolean): IngestResult {
    const steps = JSON.parse(String(row.steps)) as StoredStep[];
    const chain = [Number(row.start_id), ...steps.map((s) => s.a)];
    return {
      routeId: String(row.id),
      status: this.routeStatus(chain, steps),
      duplicate,
      achievements: {
        record: Boolean(row.f_record),
        matched: Boolean(row.f_matched),
        personalBest: Boolean(row.f_pb),
        firstRoute: Boolean(row.f_first),
        newConnections: Number(row.new_links),
      },
      benchmarks: this.benchmarks(Number(row.start_id), Number(row.target_id), Boolean(row.timed), (row.player as string) ?? null),
    };
  }

  private addCredit(actor: number, movie: number, player: string | null, now: number) {
    const fresh = this.rows(
      `INSERT INTO credits (actor_id, movie_id, first_at, last_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING actor_id`,
      actor,
      movie,
      now,
      now,
    ).length;
    if (!fresh) this.sql.exec(`UPDATE credits SET last_at = ? WHERE actor_id = ? AND movie_id = ?`, now, actor, movie);
    if (player) {
      const vote = this.rows(
        `INSERT INTO credit_votes (actor_id, movie_id, player, kind, at) VALUES (?, ?, ?, 'c', ?) ON CONFLICT DO NOTHING RETURNING player`,
        actor,
        movie,
        player,
        now,
      ).length;
      if (vote) this.sql.exec(`UPDATE credits SET contributors = contributors + 1 WHERE actor_id = ? AND movie_id = ?`, actor, movie);
    }
    if (fresh) this.refreshGraph(actor, movie);
  }

  /** Returns true when this connection had never been recorded. */
  private addConnection(a: number, b: number, movie: number, aText: string, movieText: string, bText: string, player: string | null, now: number) {
    const [lo, hi, loText, hiText] = a < b ? [a, b, aText, bText] : [b, a, bText, aText];
    const fresh = this.rows(
      `INSERT INTO connections (a, b, movie_id, a_text, movie_text, b_text, first_at, last_at, submissions) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT DO NOTHING RETURNING a`,
      lo,
      hi,
      movie,
      loText,
      movieText,
      hiText,
      now,
      now,
    ).length;
    if (!fresh)
      this.sql.exec(`UPDATE connections SET submissions = submissions + 1, last_at = ? WHERE a = ? AND b = ? AND movie_id = ?`, now, lo, hi, movie);
    if (player) {
      const added = this.rows(
        `INSERT INTO connection_players (a, b, movie_id, player) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING player`,
        lo,
        hi,
        movie,
        player,
      ).length;
      if (added) this.sql.exec(`UPDATE connections SET contributors = contributors + 1 WHERE a = ? AND b = ? AND movie_id = ?`, lo, hi, movie);
    }
    return fresh > 0;
  }

  // ---------- Status ----------

  private credit(actor: number, movie: number): CreditRow {
    return (
      this.one<CreditRow>(`SELECT contributors, disputes, review FROM credits WHERE actor_id = ? AND movie_id = ?`, actor, movie) ?? {
        contributors: 0,
        disputes: 0,
        review: "rejected",
      }
    );
  }

  /** A route is only as reliable as its weakest credit. */
  private routeStatus(chain: number[], steps: { m: number }[]): CreditStatus {
    const list: CreditStatus[] = [];
    steps.forEach((s, i) => {
      list.push(creditStatus(this.credit(chain[i], s.m)));
      list.push(creditStatus(this.credit(chain[i + 1], s.m)));
    });
    return weakest(list);
  }

  private storedStatus(row: { start_id: number; steps: string; rejected: number }): CreditStatus {
    if (row.rejected) return "rejected";
    const steps = JSON.parse(row.steps) as StoredStep[];
    return this.routeStatus([row.start_id, ...steps.map((s) => s.a)], steps);
  }

  // ---------- Records ----------

  /** The shortest eligible route for a pairing (either direction), worked out afresh each time. */
  private recordRoute(pair: string, timed: boolean) {
    const rows = this.rows<{ start_id: number; steps: string; rejected: number; strokes: number }>(
      `SELECT start_id, steps, rejected, strokes FROM routes WHERE pair = ? AND timed = ? ORDER BY strokes, at LIMIT 200`,
      pair,
      timed ? 1 : 0,
    );
    for (const r of rows) {
      const status = this.storedStatus(r);
      if (usable(status)) return { strokes: r.strokes, status };
    }
    return null;
  }

  private personalBest(pair: string, player: string): number | null {
    const rows = this.rows<{ start_id: number; steps: string; rejected: number; strokes: number }>(
      `SELECT start_id, steps, rejected, strokes FROM routes WHERE pair = ? AND player = ? ORDER BY strokes LIMIT 50`,
      pair,
      player,
    );
    for (const r of rows) if (usable(this.storedStatus(r))) return r.strokes;
    return null;
  }

  benchmarks(startId: number, targetId: number, timed: boolean, player: string | null): Benchmarks {
    const pair = pairKey(startId, targetId);
    const rec = this.recordRoute(pair, timed);
    const path = this.shortestIds(startId, targetId);
    return {
      personalBest: player ? this.personalBest(pair, player) : null,
      record: rec ? { strokes: rec.strokes, provisional: rec.status !== "verified", timed } : null,
      shortest: path ? { strokes: path.steps.length, provisional: path.status !== "verified" } : null,
    };
  }

  /** Benchmarks for a pairing by name, without recording anything. */
  benchmarksFor(start: string, target: string, timed: boolean, player: string | null): Benchmarks | null {
    const a = this.actorId(start, 0, false);
    const b = this.actorId(target, 0, false);
    if (a === null || b === null) return { personalBest: null, record: null, shortest: null };
    return this.benchmarks(a, b, timed, player);
  }

  // ---------- Shortest known route ----------

  /**
   * A credit the shortest-route search may show: not disputed or rejected, and genuine:
   * verified by review, or in the reference casts. A credit only one player has typed
   * (a typo, a joke or test traffic) never appears in a route shown to others.
   */
  private searchable(c: CreditRow & { ak: string; mk: string; my: number }) {
    const s = creditStatus(c);
    if (!usable(s)) return false;
    return !this.reference || s === "verified" || this.reference.has(`${c.ak}|${c.mk}|${c.my}`);
  }

  private loadGraph(): CreditGraph {
    if (this.graph) return this.graph;
    const g = new CreditGraph();
    for (const c of this.rows<CreditRow & { actor_id: number; movie_id: number; ak: string; mk: string; my: number }>(
      `SELECT c.actor_id, c.movie_id, c.contributors, c.disputes, c.review, a.key AS ak, m.key AS mk, m.year AS my
       FROM credits c JOIN actors a ON a.id = c.actor_id JOIN movies m ON m.id = c.movie_id`,
    ))
      if (this.searchable(c)) g.add(c.actor_id, c.movie_id);
    this.graph = g;
    return g;
  }

  private refreshGraph(actor: number, movie: number) {
    if (!this.graph) return;
    const keys = this.one<{ ak: string; mk: string; my: number }>(
      `SELECT a.key AS ak, m.key AS mk, m.year AS my FROM actors a, movies m WHERE a.id = ? AND m.id = ?`, actor, movie);
    if (keys && this.searchable({ ...this.credit(actor, movie), ...keys })) this.graph.add(actor, movie);
    else this.graph.remove(actor, movie);
  }

  private shortestIds(a: number, b: number): { steps: PathStep[]; status: CreditStatus } | null {
    const steps = this.loadGraph().shortest(a, b);
    if (!steps || !steps.length) return null;
    const chain = [a, ...steps.map((s) => s.actor)];
    return { steps, status: this.routeStatus(chain, steps.map((s) => ({ m: s.movie }))) };
  }

  /**
   * The shortest route the database knows between two actors, with names
   * as players typed them and each step's reliability.
   */
  shortestRoute(start: string, target: string) {
    const a = this.actorId(start, 0, false);
    const b = this.actorId(target, 0, false);
    if (a === null || b === null || a === b) return null;
    const found = this.shortestIds(a, b);
    if (!found) return null;
    const chain = [a, ...found.steps.map((s) => s.actor)];
    return {
      status: found.status,
      steps: found.steps.map((s, i) => {
        const movie = this.one<{ title: string; year: number }>(`SELECT title, year FROM movies WHERE id = ?`, s.movie)!;
        const actor = this.one<{ name: string }>(`SELECT name FROM actors WHERE id = ?`, s.actor)!;
        const worst = weakest([creditStatus(this.credit(chain[i], s.movie)), creditStatus(this.credit(s.actor, s.movie))]);
        return { movie: movie.year ? `${movie.title} (${movie.year})` : movie.title, actor: actor.name, status: worst };
      }),
    };
  }

  // ---------- Disputes and review ----------

  /**
   * A route was rejected in a game (the host upheld a challenge). The route
   * stops counting for records, and each of its credits gets one dispute
   * vote per challenger. A credit only becomes "disputed" when disputes
   * reach half its contributors, so one player cannot sink a popular credit.
   */
  dispute(routeId: string, players: string[], now: number) {
    const row = this.one<{ start_id: number; steps: string }>(`SELECT start_id, steps FROM routes WHERE id = ?`, routeId);
    if (!row) return false;
    this.sql.exec(`UPDATE routes SET rejected = 1 WHERE id = ?`, routeId);
    const steps = JSON.parse(row.steps) as StoredStep[];
    const chain = [row.start_id, ...steps.map((s) => s.a)];
    const voters = players.filter(Boolean);
    steps.forEach((s, i) => {
      for (const actor of [chain[i], chain[i + 1]]) {
        for (const p of voters) {
          const added = this.rows(
            `INSERT INTO credit_votes (actor_id, movie_id, player, kind, at) VALUES (?, ?, ?, 'd', ?) ON CONFLICT DO NOTHING RETURNING player`,
            actor,
            s.m,
            p,
            now,
          ).length;
          if (added) this.sql.exec(`UPDATE credits SET disputes = disputes + 1 WHERE actor_id = ? AND movie_id = ?`, actor, s.m);
        }
        this.refreshGraph(actor, s.m);
      }
    });
    return true;
  }

  /** A host decision was reversed: the route counts again. Dispute votes stay on record. */
  restore(routeId: string) {
    this.sql.exec(`UPDATE routes SET rejected = 0 WHERE id = ?`, routeId);
  }

  /** Manual review of one credit: verified, rejected, or null to clear. Records follow automatically. */
  review(actor: string, movie: string, verdict: "verified" | "rejected" | null) {
    const a = this.actorId(actor, 0, false);
    const m = this.movieId(movie, 0, false);
    if (a === null || m === null) return false;
    this.sql.exec(`UPDATE credits SET review = ? WHERE actor_id = ? AND movie_id = ?`, verdict, a, m);
    this.refreshGraph(a, m);
    return true;
  }

  /** Point a spelling at an existing actor or movie (maintenance). New submissions use it from then on. */
  alias(kind: "actor" | "movie", from: string, to: string) {
    if (kind === "actor") {
      const id = this.actorId(to, 0, false);
      if (id === null) return false;
      this.sql.exec(`INSERT OR REPLACE INTO actor_aliases (key, actor_id) VALUES (?, ?)`, actorKey(from), id);
      return true;
    }
    const id = this.movieId(to, 0, false);
    if (id === null) return false;
    const mk = movieKey(from);
    this.sql.exec(`INSERT OR REPLACE INTO movie_aliases (key, year, movie_id) VALUES (?, ?, ?)`, mk.key, mk.year, id);
    return true;
  }

  // ---------- Players and analysis ----------

  /** A player's records and contributions (for the stats screen). */
  playerSummary(player: string) {
    const t = this.one<Record<string, number | null>>(
      `SELECT count(*) AS routes, sum(strokes) AS connections, sum(f_pb) AS pbs, sum(f_record) AS records, sum(f_matched) AS matched,
              sum(f_first) AS firsts, sum(new_links) AS discovered FROM routes WHERE player = ?`,
      player,
    )!;
    // Records held right now: the player's best equals the community record.
    let held = 0;
    const pairs = this.rows<{ pair: string; timed: number }>(
      `SELECT DISTINCT pair, timed FROM routes WHERE player = ? AND rejected = 0 LIMIT 500`,
      player,
    );
    for (const p of pairs) {
      const rec = this.recordRoute(p.pair, Boolean(p.timed));
      if (!rec) continue;
      const mine = this.one<{ n: number }>(
        `SELECT min(strokes) AS n FROM routes WHERE pair = ? AND timed = ? AND player = ? AND rejected = 0`,
        p.pair,
        p.timed,
        player,
      );
      if (mine?.n === rec.strokes) held += 1;
    }
    return {
      routes: Number(t.routes ?? 0),
      connections: Number(t.connections ?? 0),
      personalBests: Number(t.pbs ?? 0),
      recordsSet: Number(t.records ?? 0),
      recordsHeld: held,
      recordsMatched: Number(t.matched ?? 0),
      firstRoutes: Number(t.firsts ?? 0),
      newConnections: Number(t.discovered ?? 0),
    };
  }

  /** Database-wide figures for maintenance and par calibration later on. */
  insights() {
    const count = (table: string) => this.one<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)!.n;
    const status = { unverified: 0, corroborated: 0, disputed: 0, verified: 0, rejected: 0 };
    for (const c of this.rows<CreditRow>(`SELECT contributors, disputes, review FROM credits`)) status[creditStatus(c)] += 1;
    const pairs = this.rows(
      `SELECT pair, count(*) AS plays, sum(status = 'completed') AS completed, sum(status = 'gave-up') AS gave_up,
              round(avg(CASE WHEN status = 'completed' THEN strokes END), 2) AS avg_strokes,
              round(avg(CASE WHEN status = 'completed' AND timed = 1 THEN strokes END), 2) AS avg_timed,
              round(avg(CASE WHEN status = 'completed' AND timed = 0 THEN strokes END), 2) AS avg_untimed, max(par) AS par
       FROM outcomes GROUP BY pair HAVING plays >= 3 ORDER BY (completed * 1.0 / plays), avg_strokes DESC LIMIT 25`,
    );
    const movies = this.rows(
      `SELECT m.title, m.year, sum(c.submissions) AS uses FROM connections c JOIN movies m ON m.id = c.movie_id GROUP BY c.movie_id ORDER BY uses DESC LIMIT 25`,
    );
    const actors = this.rows(
      `SELECT a.name, count(*) AS films FROM credits c JOIN actors a ON a.id = c.actor_id GROUP BY c.actor_id ORDER BY films DESC LIMIT 25`,
    );
    const middles = this.rows(
      `SELECT a.name, count(*) AS uses FROM routes r, json_each(r.steps) s JOIN actors a ON a.id = json_extract(s.value, '$.a')
       WHERE json_extract(s.value, '$.a') != r.target_id GROUP BY a.id ORDER BY uses DESC LIMIT 25`,
    );
    return {
      totals: {
        actors: count("actors"),
        movies: count("movies"),
        credits: count("credits"),
        connections: count("connections"),
        routes: count("routes"),
        outcomes: count("outcomes"),
      },
      creditStatus: status,
      hardestPairs: pairs,
      topMovies: movies,
      bestConnectedActors: actors,
      topIntermediaries: middles,
    };
  }
}

const noAchievements = (): Achievements => ({ record: false, matched: false, personalBest: false, firstRoute: false, newConnections: 0 });
