// A local stand-in for Supabase, for automated tests only (never deployed).
// /rest/v1 is the real PostgREST over a local PostgreSQL with our migrations;
// in front of it, this server plays Supabase's gateway (an API key becomes a
// role, as on Supabase) and a minimal Supabase Auth: e-mail sign-up and
// sign-in, refresh, user, logout, recovery, a pretend Google sign-in and the
// admin delete. Started by test/supabase-local.sh.
import { createServer, request } from "node:http";
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

const PORT = Number(process.env.MOCK_PORT || 54321);
const REST = Number(process.env.PGRST_PORT || 54322);
const SECRET = process.env.JWT_SECRET;
const PUBLISHABLE = "sb_publishable_test";
const SERVICE = "sb_secret_test";
const psql = (sql) => execFileSync("psql", ["-h", process.env.PGHOST, "-p", process.env.PGPORT, "-U", "postgres", "-d", "t", "-tAc", sql]).toString().trim();

const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
function jwt(claims, ttl = 3600) {
  const body = b64({ ...claims, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttl });
  const head = b64({ alg: "HS256", typ: "JWT" });
  return `${head}.${body}.${createHmac("sha256", SECRET).update(`${head}.${body}`).digest("base64url")}`;
}
function verify(t) {
  const [h, b, sig] = String(t).split(".");
  if (!sig || createHmac("sha256", SECRET).update(`${h}.${b}`).digest("base64url") !== sig) return null;
  const c = JSON.parse(Buffer.from(b, "base64url").toString());
  return c.exp * 1000 > Date.now() ? c : null;
}

const users = new Map(); // email -> { id, password, meta, confirmed }
const refresh = new Map(); // token -> email
function session(email) {
  const u = users.get(email);
  const r = randomUUID();
  refresh.set(r, email);
  return { access_token: jwt({ sub: u.id, role: "authenticated", email, amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }] }), token_type: "bearer", expires_in: 3600, refresh_token: r, user: { id: u.id, email, user_metadata: u.meta } };
}
function createUser(email, password, meta = {}, confirmed = true) {
  const id = randomUUID();
  psql(`insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values ('${id}', '${email.replace(/'/g, "''")}', '${JSON.stringify(meta).replace(/'/g, "''")}', ${confirmed ? "now()" : "null"})`);
  users.set(email, { id, password, meta, confirmed });
  return id;
}

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "apikey, authorization, content-type, prefer, x-client-info",
  "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
};
const send = (res, status, data, extra = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...cors, ...extra });
  res.end(data === undefined ? "" : JSON.stringify(data));
};
const readBody = (req) => new Promise((r) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => r(s)); });

createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 204);
  const url = new URL(req.url, "http://x");
  const key = req.headers.apikey;
  if (url.pathname.startsWith("/auth/v1/authorize")) {
    // Pretend Google: signs in a fixed test user and returns like Supabase does.
    const email = "google.user@example.com";
    if (!users.has(email)) createUser(email, randomUUID(), { full_name: "Gail Google" });
    const s = session(email);
    res.writeHead(302, { location: `${url.searchParams.get("redirect_to")}#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&token_type=bearer` });
    return res.end();
  }
  if (key !== PUBLISHABLE && key !== SERVICE) return send(res, 401, { message: "Invalid API key" });

  if (url.pathname.startsWith("/rest/v1/")) {
    // Supabase's gateway: the secret key acts as service_role, the publishable key as anon,
    // unless a signed-in user's token is given.
    const headers = { ...req.headers, host: `127.0.0.1:${REST}` };
    delete headers.apikey;
    if (!headers.authorization) headers.authorization = `Bearer ${jwt({ role: key === SERVICE ? "service_role" : "anon" })}`;
    const up = request({ host: "127.0.0.1", port: REST, path: req.url.slice("/rest/v1".length), method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode, { ...r.headers, ...cors });
      r.pipe(res);
    });
    req.pipe(up);
    return;
  }

  const body = req.method === "GET" || req.method === "DELETE" ? {} : JSON.parse((await readBody(req)) || "{}");
  const p = url.pathname.replace("/auth/v1/", "");
  if (p === "signup") {
    if (users.has(body.email)) return send(res, 422, { msg: "User already registered" });
    createUser(body.email, body.password, body.data ?? {}, !body.email.includes("+confirm"));
    // Addresses with "+confirm" behave like the live project: confirm by e-mail first.
    if (body.email.includes("+confirm")) {
      const u = users.get(body.email);
      u.confirmed = false;
      u.redirect = url.searchParams.get("redirect_to");
      return send(res, 200, { id: u.id, email: body.email, user_metadata: u.meta });
    }
    return send(res, 200, session(body.email));
  }
  if (p === "token" && url.searchParams.get("grant_type") === "password") {
    const u = users.get(body.email);
    if (!u || u.password !== body.password) return send(res, 400, { error_description: "Invalid login credentials" });
    if (!u.confirmed) return send(res, 400, { error_description: "Email not confirmed" });
    return send(res, 200, session(body.email));
  }
  if (p === "token" && url.searchParams.get("grant_type") === "refresh_token") {
    const email = refresh.get(body.refresh_token);
    if (!email || !users.has(email)) return send(res, 400, { error_description: "Invalid Refresh Token" });
    refresh.delete(body.refresh_token);
    return send(res, 200, session(email));
  }
  if (p === "user" && (req.method === "GET" || req.method === "PUT")) {
    const c = verify((req.headers.authorization ?? "").replace(/^Bearer /, ""));
    if (!c?.sub || ![...users.values()].some((u) => u.id === c.sub)) return send(res, 401, { msg: "invalid JWT" });
    const u = [...users.values()].find((x) => x.id === c.sub);
    if (req.method === "PUT" && body.password) u.password = body.password;
    return send(res, 200, { id: c.sub, email: c.email, user_metadata: u.meta });
  }
  if (p === "logout") return send(res, 204);
  // Test helper: the link in the confirmation e-mail.
  if (p === "__confirm_link") {
    const u = users.get(url.searchParams.get("email"));
    if (!u) return send(res, 404, {});
    u.confirmed = true;
    psql(`update auth.users set email_confirmed_at = now() where id = '${u.id}'`);
    const s = session(url.searchParams.get("email"));
    return send(res, 200, { url: `${u.redirect}#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&token_type=bearer&type=signup` });
  }
  if (p === "recover") {
    const u = users.get(body.email);
    if (u) u.recovery = url.searchParams.get("redirect_to");
    return send(res, 200, {});
  }
  // Test helper: the link in the password-reset e-mail (?root=1: as if the callback weren't allowed, so it goes to the Site URL).
  if (p === "__recovery_link") {
    const u = users.get(url.searchParams.get("email"));
    if (!u?.recovery) return send(res, 404, {});
    const s = session(url.searchParams.get("email"));
    const to = url.searchParams.get("root") ? new URL("/", u.recovery).href : u.recovery;
    return send(res, 200, { url: `${to}#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&token_type=bearer&type=recovery` });
  }
  if (p.startsWith("admin/users/") && req.method === "DELETE") {
    if (key !== SERVICE) return send(res, 403, { msg: "not allowed" });
    const id = p.split("/").pop();
    if (!/^[0-9a-f-]{36}$/.test(id)) return send(res, 400, {});
    psql(`delete from auth.users where id = '${id}'`);
    for (const [e, u] of users) if (u.id === id) users.delete(e);
    return send(res, 200, {});
  }
  send(res, 404, { msg: "not found" });
}).listen(PORT, "127.0.0.1", () => console.log(`mock Supabase on http://127.0.0.1:${PORT}`));
