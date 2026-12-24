/**
 * ConnectionAtlas: the community connection database, in one SQLite-backed
 * Durable Object. Game rooms send it every finished hole; it records the
 * routes and connections and answers with records and achievements.
 *
 * One object (named "atlas") holds everything: SQLite gives indexes and
 * transactions, writes are naturally serialised (so retries can never
 * double-count), and the actor–movie graph is cached in memory between
 * requests for fast shortest-route searches. It is on the Workers free
 * plan like the rest of the game. If it is ever unavailable, rooms carry
 * on without records.
 */
import { DurableObject } from "cloudflare:workers";
import { ACTOR_NAMES, REFERENCE_CREDITS } from "./data";
import { Atlas, type HoleOutcome, type RouteSubmission } from "./engine/atlas";
import type { Env } from "./env";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

export class ConnectionAtlas extends DurableObject<Env> {
  private atlas: Atlas;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.atlas = new Atlas(ctx.storage.sql, ACTOR_NAMES, REFERENCE_CREDITS);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const body = req.method === "POST" ? ((await req.json().catch(() => ({}))) as Record<string, unknown>) : {};
    const tx = <T>(fn: () => T) => this.ctx.storage.transactionSync(fn);
    const now = Date.now();
    switch (url.pathname) {
      case "/hole": {
        const routes = (Array.isArray(body.routes) ? body.routes : []).slice(0, 20) as RouteSubmission[];
        const outcomes = (Array.isArray(body.outcomes) ? body.outcomes : []).slice(0, 20) as HoleOutcome[];
        const results = tx(() => {
          for (const o of outcomes) this.atlas.recordOutcome(o);
          const out: Record<string, unknown> = {};
          for (const r of routes) {
            const res = this.atlas.ingest(r);
            if (res) out[r.id] = res;
          }
          return out;
        });
        const pair = body.pair as { start?: string; target?: string; timed?: boolean } | undefined;
        const benchmarks = pair ? this.atlas.benchmarksFor(String(pair.start), String(pair.target), Boolean(pair.timed), null) : null;
        return json({ results, pair: benchmarks });
      }
      case "/benchmarks":
        return json(this.atlas.benchmarksFor(String(body.start), String(body.target), Boolean(body.timed), (body.player as string) ?? null));
      case "/path":
        return json({ route: this.atlas.shortestRoute(String(body.start), String(body.target)) });
      case "/dispute":
        return json({ ok: tx(() => this.atlas.dispute(String(body.routeId), (body.players as string[]) ?? [], now)) });
      case "/restore":
        tx(() => this.atlas.restore(String(body.routeId)));
        return json({ ok: true });
      case "/player":
        return json(this.atlas.playerSummary(url.searchParams.get("p") ?? ""));
      case "/insights":
        return json(this.atlas.insights());
      case "/review": {
        const v = body.verdict === "verified" || body.verdict === "rejected" ? body.verdict : null;
        return json({ ok: tx(() => this.atlas.review(String(body.actor), String(body.movie), v)) });
      }
      // Account deletion: each device key is replaced by a fresh random one, so routes and
      // confirmations still count (records stay true) but no longer link to the player.
      case "/forget": {
        const players = (Array.isArray(body.players) ? body.players : []).filter((p): p is string => typeof p === "string" && /^[0-9a-f]{64}$/.test(p)).slice(0, 50);
        const sql = this.ctx.storage.sql;
        tx(() => {
          for (const p of players) {
            const anon = "gone-" + crypto.randomUUID().replace(/-/g, "");
            for (const t of ["credit_votes", "connection_players"]) {
              sql.exec(`UPDATE OR IGNORE ${t} SET player = ? WHERE player = ?`, anon, p);
              sql.exec(`DELETE FROM ${t} WHERE player = ?`, p);
            }
            for (const t of ["routes", "outcomes"]) sql.exec(`UPDATE ${t} SET player = ? WHERE player = ?`, anon, p);
          }
        });
        return json({ ok: true, forgotten: players.length });
      }
      case "/alias":
        return json({ ok: tx(() => this.atlas.alias(body.kind === "movie" ? "movie" : "actor", String(body.from), String(body.to))) });
    }
    return json({ error: "Not found" }, 404);
  }
}
