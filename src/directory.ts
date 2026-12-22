/**
 * CourseDirectory: the public course listing, in one SQLite-backed Durable
 * Object (named "directory"). Only course Durable Objects write to it.
 */
import { DurableObject } from "cloudflare:workers";
import { Directory, type DirEntry } from "./engine/directory";
import type { Env } from "./env";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

export class CourseDirectory extends DurableObject<Env> {
  private dir: Directory;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.dir = new Directory(ctx.storage.sql);
    // Anonymous usage counters: a day, an event and where it came from. No ids, no personal data.
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS events (day TEXT NOT NULL, type TEXT NOT NULL, src TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, type, src)) WITHOUT ROWID`);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/upsert" && req.method === "POST") {
      this.dir.upsert((await req.json()) as DirEntry);
      return json({ ok: true });
    }
    if (url.pathname === "/remove" && req.method === "POST") {
      this.dir.remove(String(((await req.json()) as { code?: string }).code));
      return json({ ok: true });
    }
    if (url.pathname === "/event" && req.method === "POST") {
      const { type, src } = (await req.json()) as { type: string; src: string };
      const day = new Date().toISOString().slice(0, 10);
      this.ctx.storage.sql.exec(`INSERT INTO events (day, type, src, n) VALUES (?, ?, ?, 1) ON CONFLICT (day, type, src) DO UPDATE SET n = n + 1`, day, type, src);
      // Keep 90 days.
      this.ctx.storage.sql.exec(`DELETE FROM events WHERE day < ?`, new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10));
      return json({ ok: true });
    }
    if (url.pathname === "/events") {
      const rows = this.ctx.storage.sql.exec(`SELECT type, src, sum(n) AS n FROM events GROUP BY type, src ORDER BY n DESC`).toArray();
      const days = this.ctx.storage.sql.exec(`SELECT day, type, src, n FROM events ORDER BY day DESC LIMIT 300`).toArray();
      return json({ totals: rows, days });
    }
    if (url.pathname === "/list") {
      const p = url.searchParams;
      return json(
        this.dir.list({
          q: p.get("q") ?? "",
          holes: Number(p.get("holes")) || undefined,
          sort: p.get("sort") === "recent" ? "recent" : "popular",
          offset: Number(p.get("offset")) || 0,
        }),
      );
    }
    return json({ error: "Not found" }, 404);
  }
}
