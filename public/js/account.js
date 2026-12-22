// Player accounts (optional). Guests play exactly as before; signing in keeps
// progress permanently and across devices. Sign-in talks to Supabase Auth
// directly (no SDK): Google, or e-mail and password, with password recovery.
// Results are recorded by the Worker, which reads them from the game room;
// the browser can only read its own records and edit its own profile.
import { $, api, esc, icon, meta, modal, navigate, setAuthToken, store, toast } from "./core.js";
import { achievements, getDaily, getStats, setAccountAchievements } from "./stats.js";

const cfg = () => meta.accounts ?? { enabled: false };
export const accountsEnabled = () => Boolean(cfg().enabled);
const session = () => store.get("auth", null);
export const signedIn = () => accountsEnabled() && Boolean(session()?.access_token);
export const currentUser = () => session()?.user ?? null;

// ---------- Supabase Auth over HTTP ----------
async function auth(path, { method = "POST", body, token } = {}) {
  const headers = { apikey: cfg().key, "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`${cfg().url}/auth/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(friendly(data)), { status: res.status });
  return data;
}
function friendly(d) {
  const m = String(d.error_description || d.msg || d.message || d.error || "");
  if (/invalid login/i.test(m)) return "That e-mail and password don't match.";
  if (/already registered/i.test(m)) return "There's already an account with that e-mail. Sign in instead.";
  if (/rate limit|too many/i.test(m)) return "Too many attempts. Please wait a few minutes and try again.";
  if (/password should be/i.test(m)) return "Choose a password of at least 8 characters.";
  if (/not confirmed/i.test(m)) return "Please confirm your e-mail first: check your inbox for the link.";
  return m || "Something went wrong. Please try again.";
}
function saveSession(d) {
  store.set("auth", {
    access_token: d.access_token,
    refresh_token: d.refresh_token,
    expires_at: Date.now() + (Number(d.expires_in) || 3600) * 1000,
    user: d.user ? { id: d.user.id, email: d.user.email ?? null } : session()?.user ?? null,
  });
}

let refreshing = null;
/** A valid access token, refreshed shortly before it expires; null when signed out. */
export async function accessToken() {
  const s = session();
  if (!s?.access_token || !accountsEnabled()) return null;
  if (s.expires_at - Date.now() > 60_000) return s.access_token;
  refreshing ??= auth("token?grant_type=refresh_token", { body: { refresh_token: s.refresh_token } })
    .then((d) => (saveSession(d), d.access_token))
    .catch((e) => {
      // A rejected refresh token means the session is over; a network error keeps it for later.
      if (e.status === 400 || e.status === 401) store.del("auth");
      return null;
    })
    .finally(() => (refreshing = null));
  return refreshing;
}
setAuthToken(accessToken);

/** The player's own rows, through Supabase's API (row-level security limits them to this player). */
async function rest(path, { method = "GET", body, prefer, anon = false } = {}) {
  const token = await accessToken();
  if (!token && !anon) throw new Error("Please sign in again");
  const headers = { apikey: cfg().key, "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (prefer) headers.prefer = prefer;
  const res = await fetch(`${cfg().url}/rest/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw Object.assign(new Error(d.code === "23505" ? "That username is taken. Try another." : d.message || "Couldn't save. Please try again."), { status: res.status, code: d.code });
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

// ---------- Sign in / register ----------
const callbackUrl = () => `${location.origin}/auth/callback`;
const back = () => store.set("auth:back", location.pathname + location.search);

export function signInModal(reason = "") {
  if (!accountsEnabled()) return toast("Accounts aren't available yet");
  back();
  const providers = cfg().providers ?? [];
  modal(`<div class="auth-sheet">
    <h2>Save your progress</h2>
    <p class="muted small">${esc(reason || "Keep your XP, trophies, streaks and results safe, and use them on any device.")} You can keep playing as a guest at any time.</p>
    ${providers.includes("google") ? `<button class="block big auth-google" id="au-google">${googleMark()}Continue with Google</button>` : ""}
    ${providers.includes("apple") ? `<button class="block big field" id="au-apple">Continue with Apple</button>` : ""}
    ${providers.length ? `<p class="or"><span>or with e-mail</span></p>` : ""}
    <form id="au-form" class="stack">
      <input id="au-email" type="email" autocomplete="email" placeholder="E-mail" required maxlength="200">
      <input id="au-pass" type="password" autocomplete="current-password" placeholder="Password (8+ characters)" required minlength="8" maxlength="72">
      <div class="row"><button class="grow primary" id="au-in">Sign in</button><button type="button" class="grow" id="au-up">Create account</button></div>
    </form>
    <button class="small-btn ghost block" id="au-forgot">Forgotten your password?</button>
    <button class="ghost block" data-close>Continue as guest</button>
    <p class="tiny muted center">By creating an account you agree to CineLinks storing your profile and results. You can delete your account at any time from My Profile.</p>
  </div>`);
  const oauth = (p) => (location.href = `${cfg().url}/auth/v1/authorize?provider=${p}&redirect_to=${encodeURIComponent(callbackUrl())}`);
  $("#au-google")?.addEventListener("click", () => oauth("google"));
  $("#au-apple")?.addEventListener("click", () => oauth("apple"));
  const creds = () => ({ email: $("#au-email").value.trim(), password: $("#au-pass").value });
  const busy = (on) => ["#au-in", "#au-up"].forEach((s) => ($(s).disabled = on));
  $("#au-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    busy(true);
    try {
      saveSession(await auth("token?grant_type=password", { body: creds() }));
      modal(null);
      await afterSignIn();
    } catch (err) {
      toast(err.message, "error");
      busy(false);
    }
  });
  $("#au-up").addEventListener("click", async () => {
    if (!$("#au-form").reportValidity()) return;
    busy(true);
    try {
      const d = await auth(`signup?redirect_to=${encodeURIComponent(callbackUrl())}`, { body: creds() });
      if (d.access_token) {
        saveSession(d);
        modal(null);
        await afterSignIn();
      } else {
        modal(`<h2>Check your e-mail</h2><p>We've sent a link to <b>${esc(creds().email)}</b>. Open it on this device to finish creating your account.</p><button class="block" data-close>OK</button>`);
      }
    } catch (err) {
      toast(err.message, "error");
      busy(false);
    }
  });
  $("#au-forgot").addEventListener("click", async () => {
    const email = $("#au-email").value.trim();
    if (!email) return toast("Enter your e-mail first", "error");
    try {
      await auth(`recover?redirect_to=${encodeURIComponent(callbackUrl())}`, { body: { email } });
      modal(`<h2>Check your e-mail</h2><p>If there's an account for <b>${esc(email)}</b>, we've sent a link to set a new password.</p><button class="block" data-close>OK</button>`);
    } catch (err) {
      toast(err.message, "error");
    }
  });
}
const googleMark = () =>
  `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z"/></svg>`;

/** /auth/callback: where Google, e-mail confirmation and password-reset links return. */
export async function authCallback() {
  const app = $("#app");
  const p = new URLSearchParams(location.hash.slice(1) || location.search.slice(1));
  history.replaceState({}, "", "/auth/callback"); // tokens never stay in the address bar
  if (p.get("error_description") || !p.get("access_token")) {
    app.innerHTML = `<section class="screen"><div class="card center state-card"><h2>Sign-in didn't finish</h2>
      <p class="muted">${esc(p.get("error_description") || "The link may have expired. Please try again.")}</p>
      <a class="btn primary block" href="/profile" data-link>Back to My Profile</a></div></section>`;
    return;
  }
  saveSession({ access_token: p.get("access_token"), refresh_token: p.get("refresh_token"), expires_in: p.get("expires_in") });
  try {
    const u = await auth("user", { method: "GET", token: p.get("access_token") });
    saveSession({ ...session(), expires_in: (session().expires_at - Date.now()) / 1000, user: u });
  } catch {}
  if (p.get("type") === "recovery") return newPasswordScreen();
  await afterSignIn();
}

function newPasswordScreen() {
  $("#app").innerHTML = `<section class="screen"><div class="card stack"><h2>Choose a new password</h2>
    <form id="np" class="stack"><input id="np-pass" type="password" autocomplete="new-password" minlength="8" maxlength="72" required placeholder="New password (8+ characters)">
    <button class="primary block">Save password</button></form></div></section>`;
  $("#np").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await auth("user", { method: "PUT", token: await accessToken(), body: { password: $("#np-pass").value } });
      toast("Password saved", "good");
      await afterSignIn();
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

/**
 * After signing in on this device: link it, bring its guest progress into the
 * account once, sync My Courses and record any results still waiting.
 */
async function afterSignIn() {
  const user = currentUser();
  try {
    await api("/api/account/link", {});
    if (user && !store.get("imported:" + user.id)) {
      const r = await api("/api/account/import", localSummary());
      store.set("imported:" + user.id, true);
      if (!r.duplicate && r.xp) toast(`Your progress on this device is saved to your account (+${r.xp} XP)`, "good");
    }
  } catch (err) {
    toast(err.message, "error");
  }
  await syncCourses().catch(() => {});
  flushClaims();
  const to = store.get("auth:back", "/profile");
  store.del("auth:back");
  navigate(to.startsWith("/auth") ? "/profile" : to, true);
}

/** This device's progress, for the one-time import (the server recomputes and caps it). */
function localSummary() {
  return {
    stats: getStats(),
    daily: getDaily(),
    achievements: achievements().filter((a) => a.got).map((a) => a.key),
    profile: store.get("profile", {}),
  };
}

export async function signOut() {
  const t = session()?.access_token;
  store.del("auth");
  store.del("account:username");
  setAccountAchievements([]);
  if (t) auth("logout", { token: t }).catch(() => {});
  toast("Signed out. You can keep playing as a guest.");
}

export function deleteAccountModal(after) {
  modal(`<h2>Delete your account?</h2>
    <p class="muted">This permanently deletes your profile, results, XP and trophies from CineLinks. Your games on this device stay on this device. This can't be undone.</p>
    <div class="row"><button class="grow" data-close>Keep my account</button><button class="grow danger" id="del-ok">Delete account</button></div>`);
  $("#del-ok").addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    try {
      await api("/api/account", null, "DELETE");
      store.del("auth");
      modal(null);
      toast("Your account has been deleted");
      after?.();
    } catch (err) {
      toast(err.message, "error");
      e.currentTarget.disabled = false;
    }
  });
}

// ---------- Profile data ----------
/** Everything My Profile shows for a signed-in player: their own rows only. */
export async function loadAccount() {
  const uid = currentUser()?.id;
  const [profile, progress, ach, games, daily] = await Promise.all([
    rest(`profiles?select=*&id=eq.${uid}`).then((r) => r?.[0] ?? null),
    rest(`player_progress?select=*&user_id=eq.${uid}`).then((r) => r?.[0] ?? null),
    rest(`player_achievements?select=achievement,source,provisional,earned_at&user_id=eq.${uid}`),
    rest(`games?select=mode,strokes,par,completed,hole_count,course_code,daily_number,outcome,verification,finished_at&user_id=eq.${uid}&order=finished_at.desc&limit=12`),
    rest(`daily_results?select=daily_number,strokes,par,completed,verification&user_id=eq.${uid}&order=daily_number.desc&limit=30`),
  ]);
  setAccountAchievements((ach ?? []).map((a) => a.achievement));
  return { profile, progress, achievements: ach ?? [], games: games ?? [], daily: daily ?? [] };
}
export async function bestRounds() {
  const uid = currentUser()?.id;
  const best = (n) => rest(`games?select=strokes,par,course_code,finished_at&user_id=eq.${uid}&hole_count=eq.${n}&completed=is.true&verification=eq.server&order=strokes.asc&limit=1`).then((r) => r?.[0] ?? null);
  return { nine: await best(9), eighteen: await best(18) };
}
/** The signed-in player's username (null until they choose one), remembered for sharing. */
export async function myUsername() {
  const r = await rest(`profiles?select=username&id=eq.${currentUser()?.id}`);
  const u = r?.[0]?.username ?? null;
  if (u) store.set("account:username", u);
  else store.del("account:username");
  return u;
}
/** Call a Clubhouse database function (signed in; visitors only where allowed). */
export const rpcCall = (fn, args = {}, anon = false) => rest(`rpc/${fn}`, { method: "POST", body: args, anon });
export const saveProfile = (fields) => rest(`profiles?id=eq.${currentUser()?.id}`, { method: "PATCH", body: fields, prefer: "return=minimal" });

/** My Courses on every device: local list and account list merged both ways. */
async function syncCourses() {
  const uid = currentUser()?.id;
  if (!uid) return;
  const local = store.get("courses", {});
  const rows = Object.values(local)
    .filter((c) => /^[A-HJ-NP-Z2-9]{6}$/.test(c.code))
    .map((c) => ({ user_id: uid, course_code: c.code, name: String(c.name || c.code).slice(0, 60), role: c.role === "created" ? "created" : "invited" }));
  if (rows.length) await rest("saved_courses?on_conflict=user_id,course_code", { method: "POST", body: rows, prefer: "resolution=ignore-duplicates,return=minimal" });
  const remote = (await rest(`saved_courses?select=course_code,name,role,saved_at&user_id=eq.${uid}`)) ?? [];
  for (const c of remote) local[c.course_code] ??= { code: c.course_code, name: c.name, role: c.role, at: Date.parse(c.saved_at) || Date.now() };
  store.set("courses", local);
}
/** A course just saved on this device: add it to the account too. */
export function saveCourseToAccount(code, name, role) {
  if (!signedIn()) return;
  rest("saved_courses?on_conflict=user_id,course_code", {
    method: "POST",
    body: { user_id: currentUser().id, course_code: code, name: String(name).slice(0, 60), role: role === "created" ? "created" : "invited" },
    prefer: "resolution=ignore-duplicates,return=minimal",
  }).catch(() => {});
}

// ---------- Recording results ----------
/**
 * Ask the Worker to record a finished game (one challenge, or a whole golf
 * round). It reads the result from the room; this only names the game. Kept
 * and retried later if the network or Supabase is unavailable.
 */
const claimed = new Set();
export function claimResult(code, hole = null) {
  if (!signedIn() || claimed.has(`${code}:${hole}`)) return;
  claimed.add(`${code}:${hole}`); // screens redraw; one request per result is enough
  const s = store.get("session:" + code);
  if (!s?.pid) return;
  const claim = { room: code, playerId: s.pid, token: s.token, hole, at: Date.now() };
  send(claim).catch(() => {
    const q = store.get("claims", []).filter((c) => !(c.room === code && c.hole === hole));
    store.set("claims", [...q, claim].slice(-30));
  });
}
async function send(c) {
  const r = await api("/api/account/claim", { room: c.room, playerId: c.playerId, token: c.token, hole: c.hole });
  if (r.achievements?.length) setAccountAchievements([...achievements().filter((a) => a.got).map((a) => a.key), ...r.achievements]);
  return r;
}
/** Retry results that couldn't be recorded (rooms are kept for a few hours). */
export async function flushClaims() {
  if (!signedIn()) return;
  const q = store.get("claims", []).filter((c) => Date.now() - c.at < 5 * 3600_000);
  const left = [];
  for (const c of q) {
    try {
      await send(c);
    } catch (e) {
      if (!e.status || e.status >= 500 || e.status === 429) left.push(c); // try again later; drop games that are gone
    }
  }
  store.set("claims", left);
}

/** A gentle, dismissable invitation at natural moments (never more than weekly). */
export function saveNudge(text) {
  if (!accountsEnabled() || signedIn() || Date.now() - store.get("nudge:at", 0) < 7 * 86400_000) return "";
  return `<div class="card nudge" id="nudge">${icon("shield-check")}<span>${esc(text)}</span>
    <button class="small-btn primary" data-auth>Save</button><button class="icon-btn" data-nudge-x aria-label="Not now">${icon("x")}</button></div>`;
}
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-auth]")) signInModal();
  if (e.target.closest("[data-nudge-x]")) (store.set("nudge:at", Date.now()), $("#nudge")?.remove());
});

// Results waiting from an earlier visit.
setTimeout(() => flushClaims(), 3000);
