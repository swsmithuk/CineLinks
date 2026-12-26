// Player accounts (optional). Guests play exactly as before; signing in keeps
// progress permanently and across devices. Sign-in talks to Supabase Auth
// directly (no SDK): Google, or e-mail and password, with password recovery.
// Results are recorded by the Worker, which reads them from the game room;
// the browser can only read its own records and edit its own profile.
import { $, api, esc, icon, meta, modal, navigate, setAccountSlot, setAuthToken, store, toast } from "./core.js";
import { achievements, getDaily, getStats, setAccountAchievements } from "./stats.js";
import { acceptanceData, checkPolicies, policyLinks } from "./legal.js";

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
    user: d.user ? { id: d.user.id, email: d.user.email ?? null, username: d.user.user_metadata?.username ?? null } : session()?.user ?? null,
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
      // Another tab may have refreshed it first: then use that tab's session.
      const now = session();
      if (now?.refresh_token && now.refresh_token !== s.refresh_token) return now.access_token;
      if (e.status === 400 || e.status === 401) {
        store.del("auth");
        toast("You've been signed out. Sign in again to keep saving your progress.");
        signedOutHandlers.forEach((f) => f());
      }
      return null;
    })
    .finally(() => (refreshing = null));
  return refreshing;
}
setAuthToken(accessToken);

/**
 * The account control in every header. Guests: Sign in (an icon in a game's
 * crowded header). Signed in: the player's chosen avatar, linking to their
 * profile. Decided from the stored session, so it never flashes the wrong state.
 */
const AVATAR_ICONS = ["clapperboard", "popcorn", "star", "film", "crown", "flame", "rocket", "ghost", "drama", "trophy", "gem", "music"];
export const accountAvatar = () => [store.get("account:avatar"), store.get("profile", {}).avatar].find((a) => AVATAR_ICONS.includes(a)) ?? "clapperboard";
setAccountSlot((compact) => {
  if (!accountsEnabled()) return `<a class="icon-btn" href="/profile" data-link data-guard aria-label="My Stats">${icon("circle-user")}</a>`;
  if (!signedIn())
    return compact
      ? `<button class="icon-btn signin-icon" data-auth="signin" aria-label="Sign in">${icon("log-in")}</button>`
      : `<button class="small-btn signin-btn" data-auth="signin">Sign in</button>`;
  return `<a class="acc-btn" href="/profile" data-link data-guard aria-label="My profile"><span class="acc-avatar">${icon(accountAvatar())}</span><span class="acc-label">My profile</span></a>`;
});
/** Keeps the header avatar in step with the account (another device may have changed it). */
export function rememberAvatar(a) {
  if (!AVATAR_ICONS.includes(a) || store.get("account:avatar") === a) return;
  store.set("account:avatar", a);
  document.querySelectorAll(".acc-avatar").forEach((el) => (el.innerHTML = icon(a)));
}
const signedOutHandlers = new Set();
/** Run when this device signs in or out (in this tab or another one), so every screen agrees. */
export function onAuthChange(f) {
  signedOutHandlers.add(f);
  addEventListener("storage", (e) => e.key === "cinelinks:auth" && Boolean(e.oldValue) !== Boolean(e.newValue) && f());
}

/** The player's own rows, through Supabase's API (row-level security limits them to this player). */
export async function rest(path, { method = "GET", body, prefer, anon = false } = {}) {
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

/**
 * The account sheet: "Create account" (username, e-mail, password twice) or
 * "Sign in". Guests pick the mode; Sign in buttons open on Sign in.
 */
export function signInModal(reason = "", mode = "create") {
  if (!accountsEnabled()) return toast("Accounts aren't available yet");
  back();
  const providers = cfg().providers ?? [];
  const create = mode === "create";
  const tab = (m, label) => `<button type="button" data-mode="${m}" aria-pressed="${m === mode}">${label}</button>`;
  modal(`<div class="auth-sheet">
    <div class="segmented auth-tabs" role="group" aria-label="Account">${tab("create", "Create account")}${tab("signin", "Sign in")}</div>
    <h2>${create ? "Create your free account" : "Welcome back"}</h2>
    <p class="muted small">${create ? esc(reason || "Keep your XP, trophies, streaks and results safe, add friends, and play on any device.") : "Sign in to pick up your progress on this device."} You can keep playing as a guest at any time.</p>
    ${providers.includes("google") ? `<button class="block big auth-google" id="au-google">${googleMark()}Continue with Google</button>` : ""}
    ${providers.includes("apple") ? `<button class="block big field" id="au-apple">Continue with Apple</button>` : ""}
    ${providers.length ? `<p class="or"><span>or with e-mail</span></p>` : ""}
    <form id="au-form" class="stack" novalidate>
      ${create ? `<label class="au-field">Username<input id="au-user" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="e.g. film_buff" maxlength="20" required>
        <small class="muted" id="au-user-hint">3–20 letters, numbers or _. This is how friends find you.</small></label>` : ""}
      <label class="au-field">E-mail<input id="au-email" type="email" autocomplete="email" placeholder="you@example.com" required maxlength="200">
        ${create ? `<small class="muted">Never shown to other players.</small>` : ""}</label>
      <label class="au-field">Password<span class="pw"><input id="au-pass" type="password" autocomplete="${create ? "new-password" : "current-password"}" placeholder="${create ? "At least 8 characters" : "Your password"}" required minlength="8" maxlength="72">
        <button type="button" class="icon-btn small" id="au-show" aria-label="Show password" aria-pressed="false">${icon("eye")}</button></span></label>
      ${create ? `<label class="au-field">Confirm password<input id="au-pass2" type="password" autocomplete="new-password" placeholder="Type it again" required minlength="8" maxlength="72"></label>` : ""}
      ${create ? `<label class="check au-agree"><input type="checkbox" id="au-agree" required> <span>I'm 13 or older, and I agree to the ${policyLinks()}.</span></label>` : ""}
      <p class="au-error" id="au-error" role="alert" hidden></p>
      <button class="primary block big" id="au-go">${create ? "Create account" : "Sign in"}</button>
    </form>
    ${create ? `<p class="tiny muted center">We'll e-mail you a link to confirm your address. Please also read our <a href="/guidelines" target="_blank" rel="noopener">Community Guidelines</a>. You can download your data or delete your account at any time from Settings.</p>`
      : `<button class="small-btn ghost block" id="au-forgot">Forgotten your password?</button>`}
    <button class="ghost block" data-close>Continue as guest</button>
  </div>`);
  document.querySelectorAll(".auth-tabs [data-mode]").forEach((b) =>
    b.addEventListener("click", () => {
      const email = $("#au-email").value;
      signInModal(reason, b.dataset.mode);
      $("#au-email").value = email;
    }),
  );
  const oauth = (p) => (location.href = `${cfg().url}/auth/v1/authorize?provider=${p}&redirect_to=${encodeURIComponent(callbackUrl())}`);
  $("#au-google")?.addEventListener("click", () => oauth("google"));
  $("#au-apple")?.addEventListener("click", () => oauth("apple"));
  $("#au-show").addEventListener("click", (e) => {
    const b = e.currentTarget;
    const show = b.getAttribute("aria-pressed") !== "true";
    b.setAttribute("aria-pressed", String(show));
    b.setAttribute("aria-label", show ? "Hide password" : "Show password");
    b.innerHTML = icon(show ? "eye-off" : "eye");
    ["#au-pass", "#au-pass2"].forEach((id) => $(id) && ($(id).type = show ? "text" : "password"));
  });
  const fail = (msg, focus) => {
    const el = $("#au-error");
    el.textContent = msg;
    el.hidden = !msg;
    if (focus) $(focus)?.focus();
    return false;
  };
  $("#au-user")?.addEventListener("input", (e) => (e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "")));
  const check = () => {
    const email = $("#au-email").value.trim();
    const pass = $("#au-pass").value;
    if (create && !/^[a-z0-9_]{3,20}$/.test($("#au-user").value)) return fail("Choose a username of 3–20 letters, numbers or _.", "#au-user");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("Enter a valid e-mail address.", "#au-email");
    if (pass.length < 8) return fail(create ? "Choose a password of at least 8 characters." : "Enter your password.", "#au-pass");
    if (create && pass !== $("#au-pass2").value) return fail("The passwords don't match.", "#au-pass2");
    if (create && !$("#au-agree").checked) return fail("Please confirm you're 13 or older and agree to the Terms of Use and Privacy Policy.", "#au-agree");
    fail("");
    return true;
  };
  $("#au-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (check() === false) return;
    const email = $("#au-email").value.trim();
    const password = $("#au-pass").value;
    $("#au-go").disabled = true;
    try {
      if (!create) {
        saveSession(await auth("token?grant_type=password", { body: { email, password } }));
        modal(null);
        return await afterSignIn();
      }
      const username = $("#au-user").value;
      const d = await auth(`signup?redirect_to=${encodeURIComponent(callbackUrl())}`, { body: { email, password, data: { username, ...acceptanceData(), ...(store.get("ref:from") ? { ref: store.get("ref:from") } : {}) } } });
      store.set("pending:username", username);
      if (d.access_token) {
        saveSession(d);
        modal(null);
        return await afterSignIn();
      }
      modal(`<div class="auth-sheet center"><span class="au-mail">${icon("send")}</span><h2>Check your e-mail</h2>
        <p>We've sent a link to <b>${esc(email)}</b>. Open it to finish creating your account${username ? ` as <b>@${esc(username)}</b>` : ""}.</p>
        <p class="small muted">Open the link on this device to bring your progress here with you. No e-mail after a few minutes? Check your spam folder.</p>
        <button class="block" data-close>OK</button></div>`);
    } catch (err) {
      fail(err.message);
      $("#au-go").disabled = false;
    }
  });
  $("#au-forgot")?.addEventListener("click", async () => {
    const email = $("#au-email").value.trim();
    if (!email) return fail("Enter your e-mail first, then tap this again.", "#au-email");
    try {
      await auth(`recover?redirect_to=${encodeURIComponent(callbackUrl())}`, { body: { email } });
      modal(`<h2>Check your e-mail</h2><p>If there's an account for <b>${esc(email)}</b>, we've sent a link to set a new password.</p><button class="block" data-close>OK</button>`);
    } catch (err) {
      fail(err.message);
    }
  });
  (create ? $("#au-user") : $("#au-email")).focus();
}
const googleMark = () =>
  `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z"/></svg>`;

/** /auth/callback: where Google, e-mail confirmation and password-reset links return. */
export async function authCallback() {
  const app = $("#app");
  const p = new URLSearchParams(location.hash.slice(1) || location.search.slice(1));
  const landed = location.pathname;
  history.replaceState({}, "", "/auth/callback");
  if (landed !== "/auth/callback" && !store.get("auth:back")) store.set("auth:back", "/profile"); // tokens never stay in the address bar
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
  await claimUsername().catch(() => {});
  // Referrals: the code this account was referred with is spent; this player's own code goes on their shared links.
  store.del("ref:from");
  await rpcCall("my_referrals").then((r) => r?.code && store.set("ref:mine", r.code)).catch(() => {});
  await rest(`profiles?select=avatar&id=eq.${currentUser()?.id}`).then((r) => rememberAvatar(r?.[0]?.avatar)).catch(() => {});
  await syncCourses().catch(() => {});
  // Games in progress on this device become available on the player's others, and vice versa.
  for (const s of store.sessions()) syncGame(s.code);
  await pullGames().catch(() => {});
  flushClaims();
  // Signed up from a group invitation: go back to it, where the join completes.
  const join = store.get("groupJoin", null);
  const to = join && /^[A-Z0-9]{6}$/.test(join) ? `/l/${join}` : store.get("auth:back", "/profile");
  store.del("auth:back");
  navigate(to.startsWith("/auth") ? "/profile" : to, true);
  setTimeout(() => checkPolicies(true), 800);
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
  store.del("account:avatar");
  store.del("ref:mine");
  const t = session()?.access_token;
  store.del("auth");
  store.del("account:username");
  // The list stays on this device for guest play; it's no longer tied to the account.
  const lib = store.get("courses", {});
  for (const c of Object.values(lib)) delete c.synced;
  store.set("courses", lib);
  setAccountAchievements([]);
  if (t) auth("logout", { token: t }).catch(() => {});
  toast("Signed out. You can keep playing as a guest.");
}

/**
 * Delete the account: what goes and what stays, typed confirmation, and the password
 * again (the server checks both). Optionally stops sharing the courses this device created.
 */
export function deleteAccountModal(after) {
  const created = Object.entries(store.get("courses", {})).filter(([, c]) => c.role === "created").map(([code]) => code);
  modal(`<h2>Delete your account?</h2>
    <p class="muted">This permanently deletes your profile, results, XP, trophies, friends, challenges and group memberships, and removes you from leaderboards. Groups you own pass to another member. It can't be undone.</p>
    <ul class="small muted del-list"><li>Games on this device stay on this device.</li><li>Connections you added to the community database stay, but are no longer linked to you.</li>
      <li>Want a copy first? <button type="button" class="linkish" data-acc="download">Download my data</button></li></ul>
    <form id="del-f" class="stack">
      ${created.length ? `<label class="check"><input type="checkbox" id="del-courses" checked> Also stop sharing the ${created.length === 1 ? "course" : `${created.length} courses`} I created</label>` : ""}
      <label class="au-field">Your password<input id="del-pass" type="password" autocomplete="current-password" maxlength="72" placeholder="${(meta.accounts?.providers ?? []).length ? "Leave blank if you sign in with Google or Apple" : "To confirm it's you"}"></label>
      <label class="au-field">Type DELETE to confirm<input id="del-word" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="DELETE"></label>
      <p class="au-error" id="del-err" role="alert" hidden></p>
      <div class="row"><button type="button" class="grow" data-close>Keep my account</button><button class="grow danger" id="del-ok" disabled>Delete account</button></div>
    </form>`);
  const word = $("#del-word");
  word.addEventListener("input", () => ($("#del-ok").disabled = word.value.trim().toUpperCase() !== "DELETE"));
  $("#del-f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#del-ok");
    const err = $("#del-err");
    btn.disabled = true;
    err.hidden = true;
    try {
      if ($("#del-courses")?.checked) await Promise.all(created.map((code) => api(`/api/courses/${code}/archive`, { archived: true }).catch(() => {})));
      await api("/api/account", { confirm: "DELETE", password: $("#del-pass").value }, "DELETE");
      store.del("auth");
      store.del("account:username");
      store.del("account:avatar");
      store.del("ref:mine");
      modal(null);
      toast("Your account has been deleted");
      after?.();
    } catch (x) {
      err.textContent = x.status === 403 && !$("#del-pass").value ? "Please enter your password. If you sign in with Google or Apple, sign out and back in, then try again within 10 minutes." : x.message;
      err.hidden = false;
      btn.disabled = false;
    }
  });
}

/** A copy of everything stored about the account (from the database), plus this device's own data. */
export async function downloadMyData() {
  try {
    const account = await rpcCall("export_my_data");
    const device = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!/auth|playerKey/i.test(k)) device[k] = localStorage.getItem(k);
    }
    const blob = new Blob([JSON.stringify({ note: "Your 6° to the pin data. 'account' is stored on our servers; 'device' is stored only in this browser.", account, device }, null, 2)], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `6-to-the-pin-data-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast("Your data is downloading", "good");
  } catch (err) {
    toast(err.message || "Your data couldn't be prepared. Please try again.", "error");
  }
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-acc]");
  if (!b) return;
  if (b.dataset.acc === "download") return downloadMyData();
  if (b.dataset.acc === "delete") return deleteAccountModal(() => navigate("/", true));
});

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

/** Set the username chosen when the account was created, once its e-mail is confirmed. */
async function claimUsername() {
  const want = currentUser()?.username || store.get("pending:username", null);
  if (!want) return;
  const r = await rest(`profiles?select=username&id=eq.${currentUser().id}`);
  if (r?.[0] && !r[0].username) {
    try {
      await saveProfile({ username: want });
      store.set("account:username", want);
      toast(`Welcome to 6° to the pin, @${want}!`, "good");
    } catch (e) {
      if (e.code === "23505") toast(`@${want} was taken just before you. Choose another in My Profile.`, "error");
      else throw e;
    }
  }
  store.del("pending:username");
}

/** My Courses on every device: local list and account list merged both ways. */
/**
 * Keep My Courses in step between this device and the account: the account's
 * list wins for courses removed elsewhere; favourites, plays and roles merge.
 */
export async function syncCourses() {
  const uid = currentUser()?.id;
  if (!uid) return;
  const local = store.get("courses", {});
  const remote = (await rest(`saved_courses?select=course_code,name,role,saved_at,favourite,last_played_at,plays,from_username&user_id=eq.${uid}`)) ?? [];
  const seen = new Set();
  const rank = { played: 0, invited: 1, created: 2 };
  for (const r of remote) {
    seen.add(r.course_code);
    const l = local[r.course_code];
    const last = Math.max(l?.last ?? 0, Date.parse(r.last_played_at ?? "") || 0) || undefined;
    local[r.course_code] = {
      code: r.course_code,
      name: l?.name || r.name,
      role: l && rank[l.role] > rank[r.role] ? l.role : r.role,
      at: Math.min(l?.at ?? Infinity, Date.parse(r.saved_at) || Date.now()),
      // The account's favourite wins, unless it was changed on this device and not sent yet.
      fav: l?.favChanged ? Boolean(l.fav) : r.favourite,
      last,
      plays: Math.max(l?.plays ?? 0, r.plays ?? 0),
      from: l?.from ?? r.from_username ?? undefined,
      synced: true,
    };
  }
  // Removed on another device: drop it here too. Never synced: it's new, so send it.
  for (const [code, c] of Object.entries(local)) if (!seen.has(code) && c.synced) delete local[code];
  store.set("courses", local);
  const rows = Object.values(local).filter((c) => /^[A-HJ-NP-Z2-9]{6}$/.test(c.code)).map((c) => courseRow(uid, c));
  if (rows.length) await rest("saved_courses?on_conflict=user_id,course_code", { method: "POST", body: rows, prefer: "resolution=merge-duplicates,return=minimal" });
  for (const c of Object.values(local)) (c.synced = true), delete c.favChanged;
  store.set("courses", local);
}
const courseRow = (uid, c) => ({
  user_id: uid,
  course_code: c.code,
  name: String(c.name || c.code).slice(0, 60),
  role: ["created", "invited", "played"].includes(c.role) ? c.role : "invited",
  favourite: Boolean(c.fav),
  last_played_at: c.last ? new Date(c.last).toISOString() : null,
  plays: Math.min(Math.max(Number(c.plays) || 0, 0), 100000),
  from_username: /^[a-z0-9_]{3,20}$/.test(c.from ?? "") ? c.from : null,
});
/** A course added or changed on this device: save it to the account too. */
export function saveCourseToAccount(c) {
  if (!signedIn() || !/^[A-HJ-NP-Z2-9]{6}$/.test(c.code)) return;
  rest("saved_courses?on_conflict=user_id,course_code", { method: "POST", body: courseRow(currentUser().id, c), prefer: "resolution=merge-duplicates,return=minimal" })
    .then(() => {
      const all = store.get("courses", {});
      if (all[c.code]) (all[c.code].synced = true), delete all[c.code].favChanged, store.set("courses", all);
    })
    .catch(() => {});
}
// ---------- Games in progress, on every device ----------
/** A game changed on this device: keep the account's copy in step (finished games are removed). */
export function syncGame(code) {
  if (!signedIn()) return;
  const s = store.get("session:" + code);
  if (!s?.pid || !s.token) return;
  const g = s.game ?? {};
  const over = g.phase === "finished" || (g.daily && g.phase === "reveal");
  const uid = currentUser().id;
  (over
    ? rest(`active_games?user_id=eq.${uid}&room_code=eq.${code}`, { method: "DELETE", prefer: "return=minimal" })
    : rest("active_games?on_conflict=user_id,room_code", {
        method: "POST",
        prefer: "resolution=merge-duplicates,return=minimal",
        body: { user_id: uid, room_code: code, player_id: s.pid, token: s.token, name: String(s.name ?? "").slice(0, 40), game: g, updated_at: new Date().toISOString() },
      })
  ).catch(() => {});
}
/** Abandoned or left on this device: not offered on the others either. */
export function dropGame(code) {
  if (!signedIn()) return;
  rest(`active_games?user_id=eq.${currentUser().id}&room_code=eq.${code}`, { method: "DELETE", prefer: "return=minimal" }).catch(() => {});
}
/** Bring in games started on the player's other devices (seat and progress come from the game server). */
export async function pullGames() {
  if (!signedIn()) return 0;
  const rows = (await rest(`active_games?select=room_code,player_id,token,name,game,updated_at&user_id=eq.${currentUser().id}`).catch(() => null)) ?? [];
  let added = 0;
  for (const r of rows) {
    const local = store.get("session:" + r.room_code);
    if (local) continue;
    store.set("session:" + r.room_code, { code: r.room_code, pid: r.player_id, token: r.token, name: r.name, game: r.game, at: Date.parse(r.updated_at) || Date.now(), synced: true });
    added++;
  }
  return added;
}

/** Removed from My Courses: only the library row goes; the course and all results stay. */
export function removeCourseFromAccount(code) {
  if (!signedIn()) return;
  rest(`saved_courses?user_id=eq.${currentUser().id}&course_code=eq.${code}`, { method: "DELETE", prefer: "return=minimal" }).catch(() => {});
}

// ---------- Recording results ----------
/**
 * Ask the Worker to record a finished game (one challenge, or a whole golf
 * round). It reads the result from the room; this only names the game. Kept
 * and retried later if the network or Supabase is unavailable.
 */
const claimed = new Map();
/** Record a finished result on the account; resolves once it's saved (the same promise for redraws; null for guests). */
export function claimResult(code, hole = null) {
  if (!signedIn()) return null;
  const k = `${code}:${hole}`;
  if (claimed.has(k)) return claimed.get(k); // screens redraw; one request per result is enough
  const s = store.get("session:" + code);
  if (!s?.pid) return null;
  const claim = { room: code, playerId: s.pid, token: s.token, hole, at: Date.now() };
  const p = send(claim).catch((e) => {
    const q = store.get("claims", []).filter((c) => !(c.room === code && c.hole === hole));
    store.set("claims", [...q, claim].slice(-30));
    throw e;
  });
  p.catch(() => {});
  claimed.set(k, p);
  return p;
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
  const a = e.target.closest("[data-auth]");
  if (a) signInModal("", a.dataset.auth || "create");
  if (e.target.closest("[data-nudge-x]")) (store.set("nudge:at", Date.now()), $("#nudge")?.remove());
});

// Results waiting from an earlier visit.
setTimeout(() => flushClaims(), 3000);
