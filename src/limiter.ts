/**
 * Basic abuse protection: counts requests per client IP in a sliding
 * window. One small Durable Object per IP, held in memory only; if it is
 * evicted the count simply starts again, which is fine for this purpose.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

export class Limiter extends DurableObject<Env> {
  private hits = new Map<string, number[]>();

  /** Returns true if the action is allowed, and records it. */
  async allow(action: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const recent = (this.hits.get(action) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      this.hits.set(action, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(action, recent);
    return true;
  }
}
