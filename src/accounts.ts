/**
 * Player accounts (Supabase). Off until SUPABASE_SECRET_KEY is set as a
 * Worker secret, so the live game never depends on it: guests play as before,
 * and if Supabase is unreachable only account features pause.
 *
 * The browser signs in with Supabase Auth directly (publishable key). Anything
 * that changes a player's record goes through these endpoints instead: the
 * Worker checks who the player is with Supabase, reads the result from the
 * game room itself, and records it with the secret key.
 */
import type { Env } from "./env";

export const accountsOn = (env: Env) => Boolean(env.SUPABASE_URL && env.SUPABASE_PUBLISHABLE_KEY && env.SUPABASE_SECRET_KEY);

/** What the browser needs to sign in: public values only. */
export const accountsConfig = (env: Env) =>
  accountsOn(env)
    ? { enabled: true, url: env.SUPABASE_URL, key: env.SUPABASE_PUBLISHABLE_KEY, providers: (env.AUTH_PROVIDERS ?? "").split(",").map((p) => p.trim()).filter((p) => ["google", "apple"].includes(p)) }
    : { enabled: false, missing: (["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY"] as const).filter((k) => !env[k]) };

export interface AuthUser {
  id: string;
  email: string | null;
}

/** The signed-in player, checked with Supabase Auth; null when not signed in (or the token is bad or expired). */
export async function authUser(env: Env, req: Request): Promise<AuthUser | null> {
  const token = (req.headers.get("x-auth") ?? "").trim();
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token) || token.length > 4096) return null;
  const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY!, authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const u = (await res.json()) as { id?: string; email?: string };
  return u.id && /^[0-9a-f-]{36}$/.test(u.id) ? { id: u.id, email: u.email ?? null } : null;
}

/** Call a database function with the secret key (service role). */
export async function rpc<T>(env: Env, fn: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: env.SUPABASE_SECRET_KEY!, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${fn} failed (${res.status})`);
  return (await res.json()) as T;
}

/** Insert a row with the secret key, ignoring one that is already there. */
export async function insertIgnore(env: Env, table: string, row: Record<string, unknown>) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}`, {
    method: "POST",
    headers: { apikey: env.SUPABASE_SECRET_KEY!, "content-type": "application/json", prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify(row),
  });
  if (!res.ok) throw new Error(`${table} insert failed (${res.status})`);
}

/** Read rows with the secret key (a PostgREST query string). */
export async function select<T>(env: Env, table: string, query: string): Promise<T[]> {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?${query}`, { headers: { apikey: env.SUPABASE_SECRET_KEY! } });
  if (!res.ok) throw new Error(`${table} read failed (${res.status})`);
  return (await res.json()) as T[];
}

/**
 * Re-authentication before an irreversible action: the account's password, checked
 * with Supabase Auth; or, for an account without one (signed in with Google), a
 * sign-in in the last ten minutes (the token's own sign-in time, already verified
 * by authUser).
 */
export async function reauthenticated(env: Env, req: Request, user: AuthUser, password: string): Promise<boolean> {
  if (password) {
    if (!user.email || password.length > 72) return false;
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY!, "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password }),
    });
    if (!res.ok) return false;
    const d = (await res.json()) as { user?: { id?: string } };
    return d.user?.id === user.id;
  }
  try {
    const token = (req.headers.get("x-auth") ?? "").split(".")[1] ?? "";
    const claims = JSON.parse(atob(token.replace(/-/g, "+").replace(/_/g, "/"))) as { amr?: { timestamp?: number }[] };
    const latest = Math.max(0, ...(claims.amr ?? []).map((a) => Number(a.timestamp) || 0));
    return Date.now() / 1000 - latest < 600;
  } catch {
    return false;
  }
}

/** Delete an account and (by cascade) everything stored for it. */
export async function deleteUser(env: Env, id: string) {
  const res = await fetch(`${env.SUPABASE_URL}/auth/v1/admin/users/${id}`, { method: "DELETE", headers: { apikey: env.SUPABASE_SECRET_KEY! } });
  if (!res.ok && res.status !== 404) throw new Error(`delete failed (${res.status})`);
}

/**
 * Device-local progress, reduced to the bounded counters the database
 * recomputes XP from. Anything unexpected is dropped here and checked again
 * in the database.
 */
export function cleanImport(raw: unknown) {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const n = (v: unknown, max: number) => Math.min(Math.max(Math.floor(Number(v) || 0), 0), max);
  const s = (r.stats && typeof r.stats === "object" ? r.stats : {}) as Record<string, unknown>;
  const d = (r.daily && typeof r.daily === "object" ? r.daily : {}) as Record<string, unknown>;
  const results: Record<string, { strokes: number; par: number; completed: boolean }> = {};
  const raws = (d.results && typeof d.results === "object" ? d.results : {}) as Record<string, Record<string, unknown>>;
  for (const [k, v] of Object.entries(raws).slice(0, 400)) {
    if (/^\d{1,5}$/.test(k) && v && typeof v === "object") results[k] = { strokes: n(v.strokes, 11), par: n(v.par, 8), completed: v.completed === true };
  }
  return {
    stats: {
      completed: n(s.completed, 20000),
      birdies: n(s.birdies, 20000),
      eagles: n(n(s.eagles, 20000) + n(s.albatrosses, 20000) + n(s.condors, 20000), 20000),
      aces: n(s.aces, 20000),
      rounds: n(s.rounds, 5000),
      wins: n(s.wins, 5000),
      games: n(s.games, 5000),
      dailies: Object.keys(results).length,
      best: s.best && typeof s.best === "object" ? s.best : {},
    },
    daily: { maxStreak: n(d.maxStreak, 3650), results },
    achievements: (Array.isArray(r.achievements) ? r.achievements : []).filter((a) => typeof a === "string" && /^[a-z_]{2,40}$/.test(a)).slice(0, 40),
    profile: { nickname: String((r.profile as { nickname?: unknown } | undefined)?.nickname ?? "").slice(0, 30) },
  };
}
