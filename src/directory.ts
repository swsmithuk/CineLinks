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
