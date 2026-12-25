// Shared building blocks: storage, preferences, sound, dialogs, the API,
// formatting and small UI pieces used on every screen.
import { ICONS } from "./icons.js";

export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
export const app = $("#app");
export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------- Storage (this device only; there are no accounts) ----------
export const store = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem("cinelinks:" + key);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem("cinelinks:" + key, JSON.stringify(value));
    } catch {}
  },
  del(key) {
    try {
      localStorage.removeItem("cinelinks:" + key);
    } catch {}
  },
  sessions() {
    const out = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("cinelinks:session:")) out.push(JSON.parse(localStorage.getItem(k)));
      }
    } catch {}
    return out.filter((s) => s && s.code).sort((a, b) => (b.at || 0) - (a.at || 0));
  },
};

// ---------- Referrals ----------
// A link carrying ?ref=CODE (a player's referral code) is remembered on a guest's device until they
// create an account, which sends it with the sign-up; the parameter is then tidied from the address.
(() => {
  try {
    const u = new URL(location.href);
    const r = (u.searchParams.get("ref") || "").toUpperCase();
    if (!u.searchParams.has("ref")) return;
    if (/^[A-HJ-NP-Z2-9]{8}$/.test(r) && !store.get("auth") && r !== store.get("ref:mine")) store.set("ref:from", r);
    u.searchParams.delete("ref");
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  } catch {
    /* an odd address: nothing to remember */
  }
})();
/** A link to this site with the signed-in player's referral code added (shared challenges, results and invitations). */
export function withRef(url) {
  const code = store.get("ref:mine");
  if (!url || !code || !store.get("auth")) return url;
  try {
    const u = new URL(url, location.origin);
    if (u.origin !== location.origin) return url;
    u.searchParams.set("ref", code);
    return u.toString();
  } catch {
    return url;
  }
}

// ---------- Preferences: sound and motion ----------
const systemCalm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
export const prefs = {
  get sound() {
    return store.get("pref:sound", true);
  },
  set sound(v) {
    store.set("pref:sound", Boolean(v));
  },
  get calm() {
    return store.get("pref:calm", systemCalm);
  },
  set calm(v) {
    store.set("pref:calm", Boolean(v));
    applyCalm();
  },
};
export function applyCalm() {
  document.documentElement.classList.toggle("calm", prefs.calm);
}
applyCalm();

// ---------- Sound: short original cues (public/sfx, built by scripts/sound-effects.py) ----------
// Played through Web Audio. Mobile browsers only allow sound after the player touches the page,
// so the first touch unlocks audio (a silent buffer for iOS) and fetches the cues (~70 KB).
const SFX = ["connect", "target", "under", "par", "over", "round", "achievement"];
let audio = null;
const buffers = {};
let loading = null;
function ctx() {
  if (!audio) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audio = new AC();
  }
  if (audio.state === "suspended") audio.resume().catch(() => {});
  return audio;
}
const decode = (a, data) => new Promise((ok, fail) => a.decodeAudioData(data, ok, fail));
function loadSfx() {
  const a = ctx();
  if (!a) return Promise.resolve();
  return (loading ??= Promise.all(
    SFX.map((n) =>
      fetch(`/sfx/${n}.mp3`)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
        .then((d) => decode(a, d))
        .then((b) => (buffers[n] = b))
        .catch(() => {}),
    ),
  ));
}
function unlockAudio() {
  if (!prefs.sound) return;
  const a = ctx();
  if (!a) return;
  try {
    const s = a.createBufferSource();
    s.buffer = a.createBuffer(1, 1, 22050);
    s.connect(a.destination);
    s.start(0);
  } catch {}
  loadSfx();
}
document.addEventListener("pointerdown", unlockAudio, { once: true, capture: true });
document.addEventListener("keydown", unlockAudio, { once: true, capture: true });

function play(name) {
  const a = audio;
  const b = buffers[name];
  if (!a || !b) return false;
  const src = a.createBufferSource();
  const g = a.createGain();
  g.gain.value = 0.8;
  src.buffer = b;
  src.connect(g).connect(a.destination);
  src.start();
  return true;
}
// Keys of sounds already played (a result, a finished round), so a reload or a resumed game
// never plays them again. The newest 300 are kept.
const playedKeys = () => store.get("sfx:played", []);
export function alreadyPlayed(key) {
  return playedKeys().includes(key);
}
function markSoundPlayed(key) {
  store.set("sfx:played", [...playedKeys().filter((k) => k !== key), key].slice(-300));
}
/** Play a cue if sound is on. With a key, it plays once ever for that key on this device. */
export function sfx(name, once = null) {
  if (once) {
    if (alreadyPlayed(once)) return;
    markSoundPlayed(once);
  }
  if (!prefs.sound) return;
  try {
    if (play(name)) return;
    // Not loaded yet (the first cue after the page opened): play it if it arrives promptly.
    const asked = Date.now();
    loadSfx()?.then(() => Date.now() - asked < 1200 && play(name));
  } catch {}
}

// ---------- Golf scoring ----------
const SCORE_NAMES = {
  "-4": "Condor",
  "-3": "Albatross",
  "-2": "Eagle",
  "-1": "Birdie",
  0: "Par",
  1: "Bogey",
  2: "Double bogey",
  3: "Triple bogey",
  4: "Quadruple bogey",
};
/** Golf name for a completed score. Same rules as the server. */
export function scoreName(strokes, par) {
  if (strokes === 1) return "Hole in one";
  const d = strokes - par;
  return SCORE_NAMES[d] ?? (d < 0 ? `${-d} under par` : `${d} over par`);
}
/** "great", "good", "par", "over" or "bad": drives colours, marks and sounds. */
export function scoreTier(strokes, par, completed = true) {
  if (!completed) return "bad";
  const d = strokes - par;
  if (strokes === 1 || d <= -2) return "great";
  if (d === -1) return "good";
  if (d === 0) return "par";
  return d === 1 ? "over" : "bad";
}
export const toPar = (n) => (n === 0 ? "E" : n > 0 ? `+${n}` : `−${-n}`);
export const parClass = (n) => (n < 0 ? "under" : n > 0 ? "over" : "even");
/**
 * One set of result colours everywhere (scorecards, profile, history, boards): hole in one champagne
 * gold, under par mint, par silver/cream, over par muted red. A hole or round that wasn't completed
 * (unfinished, conceded, timed out) is "dnf": never coloured as a success. `hole` marks a single hole,
 * where one stroke is a hole in one.
 */
export function resClass(strokes, par, completed = true, hole = false) {
  if (!completed) return "dnf";
  if (hole && strokes === 1) return "under ace";
  return strokes < par ? "under" : strokes === par ? "even" : "over";
}
/** A hole's result bucket for breakdowns: ace, under (holes in one apart), par, over, or not completed. */
export const holeKind = (strokes, par, completed = true) => (!completed ? "dnf" : strokes === 1 ? "ace" : strokes < par ? "under" : strokes === par ? "par" : "over");

/** Daily Challenge #1 was 1 December 2026 (UTC), as on the server. */
export const DAILY_EPOCH = Date.UTC(2026, 11, 1);
export const DAY_MS = 86_400_000;

export const MODE_LABEL = { quick: "Practice", nine: "9 holes", eighteen: "18 holes" };
export const DIFF_LABEL = { easy: "Easy", medium: "Medium", hard: "Hard" };
export const DIFF_HINT = {
  easy: "Well-known, mostly recent stars.",
  medium: "Mostly big names, some older films and a few surprises.",
  hard: "Still mostly big names, plus classic-era stars and deeper cuts.",
};
export const fixDiff = (d) => (d === "standard" ? "medium" : DIFF_LABEL[d] ? d : "medium");
/** Actor categories the server offers (each with enough actors to play). */
export const categories = () => meta.categories ?? [{ id: "all", label: "All actors" }];
export const fixCategory = (c) => (categories().some((x) => x.id === c) ? c : "all");
export const categoryLabel = (c) => categories().find((x) => x.id === c)?.label ?? "All actors";

/**
 * The shared game setup: difficulty, actor category and timer. Used by Quick
 * Play, Golf Mode, live rounds and automatic course creation. `s` is updated
 * in place as the player chooses; categories only affect the random starting
 * and target actors.
 */
export function setupFields(s, { timer = true, per = "hole", timers = meta.rules.timerOptions } = {}) {
  return `<div class="field"><label>Difficulty</label>${segmented("difficulty", ["easy", "medium", "hard"], s.difficulty, (o) => DIFF_LABEL[o])}
      <p class="small muted hint-line" id="diff-hint">${DIFF_HINT[s.difficulty]}</p></div>
    <div class="field"><label for="setup-category">Actors</label>
      <select id="setup-category" class="select">${categories()
        .map((c) => `<option value="${esc(c.id)}" ${c.id === s.category ? "selected" : ""}>${esc(c.label)}</option>`)
        .join("")}</select>
      <p class="small muted hint-line">Chooses the starting and target actors. Anyone can be used in between.</p></div>
    ${timer ? `<div class="field"><label>Timer per ${per}</label>${segmented("timer", timers, s.timer, timerLabel)}
      ${s.timer ? `<p class="small muted hint-line">The clock resets every hole.</p>` : ""}</div>` : ""}`;
}
export function bindSetupFields(root, s, onChange = () => {}) {
  bindSegmented(root, (k, v) => {
    if (k === "difficulty") {
      s.difficulty = v;
      const h = root.querySelector("#diff-hint");
      if (h) h.textContent = DIFF_HINT[v];
    } else if (k === "timer") s.timer = Number(v);
    else return onChange(k, v);
    onChange(k, v);
  });
  root.querySelector("#setup-category")?.addEventListener("change", (e) => {
    s.category = e.target.value;
    onChange("category", s.category);
  });
}

export const timerLabel = (s) => (s === 0 ? "Off" : s % 60 ? `${s}s` : `${s / 60} min`);
export const fmtClock = (ms) => {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};
export function fmtCountdown(ms) {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

// ---------- Toasts, banner and dialogs ----------
let toastTimer;
export function toast(message, kind = "") {
  const el = $("#toast");
  el.textContent = message;
  el.className = "toast " + kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3200);
}

export function banner(text) {
  const el = $("#banner");
  el.textContent = text || "";
  el.hidden = !text;
}

export function modal(html, cls = "") {
  const el = $("#modal");
  if (!html) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<div class="modal-body ${cls}" role="dialog" aria-modal="true">${html}</div>`;
  el.hidden = false;
  el.querySelector("[autofocus], button, input")?.focus({ preventScroll: true });
}
$("#modal").addEventListener("click", (e) => {
  if (e.target.id === "modal" || e.target.closest("[data-close]")) modal(null);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#modal").hidden) modal(null);
});

export function confirmModal(title, text, okLabel, onOk, danger = false) {
  modal(`<h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
    <div class="row"><button class="grow" data-close>Cancel</button><button class="grow ${danger ? "danger" : "primary"}" id="m-ok">${esc(okLabel)}</button></div>`);
  $("#m-ok").addEventListener("click", () => {
    modal(null);
    onOk();
  });
}

export function settingsModal() {
  modal(`<div class="row between"><h2>Settings</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <label class="switch"><span><b>Sound effects</b><small>Short cues for links, scores and trophies</small></span>
      <input type="checkbox" id="s-sound" ${prefs.sound ? "checked" : ""}><i aria-hidden="true"></i></label>
    <label class="switch"><span><b>Reduce animations</b><small>Calmer screens, no celebrations</small></span>
      <input type="checkbox" id="s-calm" ${prefs.calm ? "checked" : ""}><i aria-hidden="true"></i></label>
    <a class="nav-bar settings-link" href="/profile" data-link data-guard>${icon("chart-column")}<span>My Stats<small>Scores, records and trophies</small></span>${icon("chevron-right", "chev")}</a>
    <h3 class="small-h field">${icon("shield-check")} Account and privacy</h3>
    ${store.get("auth")?.access_token ? `<button class="nav-bar settings-link" data-acc="download">${icon("download")}<span>Download my data<small>A copy of everything stored about your account</small></span>${icon("chevron-right", "chev")}</button>
    <button class="nav-bar settings-link danger-text" data-acc="delete" id="s-delete">${icon("trash-2")}<span>Delete account<small>Permanently remove your account and its data</small></span>${icon("chevron-right", "chev")}</button>` : ""}
    <nav class="settings-legal" aria-label="Policies and support"><a href="/privacy" data-link data-close>Privacy Policy</a><a href="/terms" data-link data-close>Terms of Use</a><a href="/guidelines" data-link data-close>Community Guidelines</a><a href="/support" data-link data-close>Contact &amp; Support</a></nav>
    <div class="field"><button class="block" data-close>Done</button></div>`);
  $("#s-sound").addEventListener("change", (e) => {
    prefs.sound = e.target.checked;
    if (e.target.checked) (unlockAudio(), sfx("connect"));
  });
  $("#s-calm").addEventListener("change", (e) => (prefs.calm = e.target.checked));
}

// ---------- API ----------
/**
 * This device's private player key. It identifies the device's attempts on
 * shared courses (there are no accounts). The server only stores a hash.
 */
export function playerKey() {
  let k = store.get("playerKey");
  if (!k) {
    const b = new Uint8Array(24);
    crypto.getRandomValues(b);
    k = btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    store.set("playerKey", k);
  }
  return k;
}

/** Set by account.js: the signed-in player's access token (refreshed when needed), or null. */
let authToken = async () => null;
export const setAuthToken = (fn) => (authToken = fn);

export async function api(path, body, method) {
  const headers = body ? { "content-type": "application/json" } : {};
  // Every API call carries the device key, so personal records follow the player,
  // and the account token when signed in (only the Worker reads it).
  if (path.startsWith("/api/")) {
    headers["x-player-key"] = playerKey();
    const t = await authToken().catch(() => null);
    if (t) headers["x-auth"] = t;
  }
  const res = await fetch(path, {
    method: method ?? (body ? "POST" : "GET"),
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong"), { status: res.status });
  return data;
}

export let meta = {
  rules: { maxConnections: 10, incompletePenalty: 11, timerOptions: [0, 30, 60, 120, 180, 300], practiceTimers: [0, 60, 120, 180, 300], standardTimer: 180, maxPlayers: 12 },
  actors: [],
};
/** A course's display name: an Official Course always shows its current name, whatever name was saved with it. */
export const courseTitle = (code, saved) => (meta.official ?? []).find((c) => c.code === code)?.name ?? saved ?? code;
export async function loadMeta() {
  try {
    meta = await api("/api/meta");
    const list = document.createElement("datalist");
    list.id = "actor-list";
    list.innerHTML = meta.actors.map((n) => `<option value="${esc(n)}">`).join("");
    document.body.appendChild(list);
  } catch {}
}

// ---------- Navigation (the router itself lives in app.js) ----------
let onRoute = () => {};
export const setRouter = (fn) => (onRoute = fn);
export function navigate(path, replace = false) {
  history[replace ? "replaceState" : "pushState"]({}, "", path);
  onRoute();
}

export const norm = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// ---------- Icons (Lucide line icons, one size and stroke everywhere) ----------
/** The longest a round can take, from its settings: holes × the per-hole limit. */
export function maxTime(timer, holes = 1) {
  const secs = (Number(timer) || 0) * (Number(holes) || 1);
  if (secs <= 0) return "No time limit";
  const mins = secs / 60;
  return `Max ${Number.isInteger(mins) ? mins : mins.toFixed(1)} min${mins === 1 ? "" : "s"}`;
}
/** Holes in a round from its settings (a Practice challenge is one hole). */
export const holesOf = (s) => (s?.mode === "eighteen" ? 18 : s?.mode === "nine" ? 9 : 1);
/** The maximum playing time as a subtle pill with a clock. */
export const maxTimeTag = (timer, holes = 1) => `<span class="max-time">${icon("clock")}${maxTime(timer, holes)}</span>`;
/** Seconds as m:ss (h:mm:ss past an hour). */
export function clockTime(secs) {
  const s = Math.max(0, Math.round(secs));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${r}` : `${m}:${r}`;
}

export function icon(name, cls = "") {
  return `<svg class="i ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name] ?? ""}</svg>`;
}

// ---------- Header: Home on the left, context in the middle, settings on the right ----------
export const gearButton = () => `<button class="icon-btn" data-ui="settings" aria-label="Settings">${icon("settings")}</button>`;

/** Set by the room screens: asked before Home leaves a game in progress. */
let homeGuard = null;
export const setHomeGuard = (fn) => (homeGuard = fn);
export const runHomeGuard = (to = "/") => (homeGuard ? homeGuard(to) : false);
/** Set by account.js: the account control in every header (Sign in, or the player's avatar). */
let accountSlot = () => "";
export const setAccountSlot = (fn) => (accountSlot = fn);

export function topbar({ center = "", right = "", left: leftSlot = "", home = true, mark: showMark = true, compact = false } = {}) {
  // The logo mark sits beside the Home button on every screen but Home itself,
  // where the main logo is right below.
  const mark = showMark ? `<span class="brand-mark"><img src="/img/mark.webp" alt="6° to the pin" width="36" height="36"></span>` : "";
  const left = leftSlot || (home ? `${mark}<a href="/" data-link data-home class="home-btn" aria-label="Home">${icon("house")}<span>Home</span></a>` : mark);
  return `<header class="topbar"><div class="tb-left">${left}</div><div class="tb-center">${center}</div><div class="tb-right">${right}${accountSlot(compact)}${gearButton()}</div></header>`;
}

export function segmented(name, options, value, labels) {
  return `<div class="segmented" role="group" data-seg="${name}">${options
    .map((o) => `<button type="button" data-value="${esc(o)}" aria-pressed="${String(o) === String(value)}">${esc(labels(o))}</button>`)
    .join("")}</div>`;
}

export function bindSegmented(root, onChange) {
  root.querySelectorAll("[data-seg]").forEach((group) => {
    group.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-value]");
      if (!b) return;
      group.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      onChange(group.dataset.seg, b.dataset.value);
    });
  });
}

// ---------- Actor pictures ----------
/**
 * Licensed actor photos (a pilot set from Wikimedia Commons, with credits in
 * /img/actors/credits.json). Loaded in the background; until then, and for
 * every actor without a photo, cards show initials, so play never waits on
 * or depends on an image.
 */
let photos = {};
export const photosReady = fetch("/img/actors/credits.json")
  .then((r) => (r.ok ? r.json() : {}))
  .then((c) => {
    photos = c && typeof c === "object" ? c : {};
    // Cards drawn before the list arrived get their photo now.
    document.querySelectorAll(".avatar[data-photo]").forEach((el) => {
      const cls = el.className.replace(/\b(avatar|mono)\b/g, "").trim();
      if (actorPhoto(el.dataset.photo)) el.outerHTML = avatar(el.dataset.photo, cls, true);
    });
    document.querySelectorAll(".photo-credit[data-start]").forEach((el) => (el.innerHTML = creditText(el.dataset.start, el.dataset.target)));
  })
  .catch(() => (photos = {}));
export function actorPhoto(name) {
  return photos[name] ?? null;
}
export const allPhotoCredits = () => photos;
// A photo that fails to load turns back into initials.
document.addEventListener(
  "error",
  (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.parentElement?.classList.contains("avatar")) return;
    const box = img.parentElement;
    box.classList.add("mono");
    box.textContent = initials(box.dataset.name ?? "");
  },
  true,
);
export function initials(name) {
  const parts = String(name).replace(/[^\p{L}\p{N} '-]/gu, "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
/** A round actor picture: initials (a monogram); `photo` uses a licensed headshot when there is one. */
export function avatar(name, cls = "", photo = false) {
  const p = photo ? actorPhoto(name) : null;
  if (p) return `<span class="avatar photo ${cls}" data-name="${esc(name)}"><img src="/img/actors/${esc(p.file)}" alt="" width="58" height="58" decoding="async"></span>`;
  // One branded treatment: start actors green, targets champagne gold, everyone else neutral.
  return `<span class="avatar mono ${cls}" aria-hidden="true"${photo ? ` data-photo="${esc(name)}"` : ""}>${esc(initials(name))}</span>`;
}

/** Start and target cards, used in play, results and the tutorial. */
const PARTICLES = new Set(["de", "da", "del", "della", "der", "di", "du", "dos", "van", "von", "la", "le", "st.", "bin", "al", "ten", "ter"]);
const SUFFIXES = /^(jr\.?|sr\.?|ii|iii|iv)$/i;
/**
 * A name as [given names, surname] for two-line actor cards: "Samuel L." / "Jackson",
 * "Robert" / "De Niro", "Robert" / "Downey Jr."; a single name ("Zendaya") stays on one line.
 */
export function splitName(full) {
  const t = String(full).trim().split(/\s+/);
  if (t.length < 2) return [t.join(" "), ""];
  let end = t.length - 1;
  while (end > 1 && SUFFIXES.test(t[end].replace(/,$/, ""))) end--; // "Downey Jr." keeps Jr. with the surname
  let i = end;
  while (i > 1 && PARTICLES.has(t[i - 1].toLowerCase())) i--; // "De Niro", "van der Beek"
  return [t.slice(0, i).join(" "), t.slice(i).join(" ")];
}
const nameLines = (n) => {
  const [given, family] = splitName(n);
  return `<span class="name"><span class="given">${esc(given)}</span>${family ? ` <span class="family">${esc(family)}</span>` : ""}</span>`;
};
/** A concealed actor: the initials in the photo circle, dashes for the name (same size, so nothing moves on reveal). */
const hiddenCard = (kind, ini) =>
  `<div class="actor-card ${kind} concealed">${`<span class="avatar mono lg ${kind}" aria-hidden="true">${esc(ini || "?")}</span>`}<span class="label">${icon(kind === "start" ? "tee" : "flag")}${kind === "start" ? "Start" : "Target"}</span><span class="name" aria-label="Revealed when you press Play"><span class="given">— — —</span><span class="family">— — — —</span></span></div>`;
/**
 * The two ticket cards. `concealed` ({ start, target } initials, from the server) shows them before
 * Play: the names and photos are never sent until then.
 */
export function matchup(start, target, par, concealed = null) {
  if (concealed)
    return `<div class="matchup concealed" id="matchup">${hiddenCard("start", concealed.start)}
    <div class="vs"><span class="vs-line" aria-hidden="true"></span>${par ? `<span class="par-chip" aria-label="Par ${par}"><small>Par</small><b>${par}</b></span>` : ""}</div>
    ${hiddenCard("target", concealed.target)}</div><p class="photo-credit"></p>`;
  return `<div class="matchup" id="matchup">
    <div class="actor-card start">${avatar(start, "lg start", true)}<span class="label">${icon("tee")}Start</span>${nameLines(start)}</div>
    <div class="vs"><span class="vs-line" aria-hidden="true"></span>${par ? `<span class="par-chip" aria-label="Par ${par}"><small>Par</small><b>${par}</b></span>` : ""}</div>
    <div class="actor-card target">${avatar(target, "lg target", true)}<span class="label">${icon("flag")}Target</span>${nameLines(target)}</div>
  </div>${photoCredit(start, target)}`;
}
/** One small line crediting the photos on a matchup, linking to the full credits (empty without photos). */
function photoCredit(start, target) {
  return `<p class="photo-credit" data-start="${esc(start)}" data-target="${esc(target)}">${creditText(start, target)}</p>`;
}
function creditText(start, target) {
  const shown = [start, target].map(actorPhoto).filter(Boolean);
  if (!shown.length) return "";
  const who = [...new Set(shown.map((p) => p.photographer))].join(", ");
  return `Photos: ${esc(who)} · <a href="/credits" data-link>Wikimedia Commons credits</a>`;
}

/** One link of a route: the movie, then the actor it leads to. */
export function linkBody(movie, actor, goal = false) {
  return `<span class="lk-movie">${icon("clapperboard")}<span>${esc(movie)}</span></span>
    <span class="lk-actor${goal ? " goal" : ""}">${icon(goal ? "flag" : "user")}<span>${esc(actor)}</span></span>`;
}

/**
 * A route as numbered rows, exactly as it looks while playing. Used on
 * results, the waiting screen, the Daily page and in the tutorial.
 */
/** The start of a route: the Start card's tee, in the same round slot as the target's flag. */
export const startTee = () => `<span class="start-tee" aria-hidden="true">${icon("tee")}</span>`;

export function routeList(start, steps, { complete = true, summary = "", label = "Route as entered by the player" } = {}) {
  const list = steps || [];
  const n = list.length;
  return `<ol class="route static" aria-label="${esc(label)}">
    <li class="r-node r-start">${startTee()}<span class="r-who"><small>Start</small><b>${esc(start)}</b></span></li>
    ${list
      .map(
        (s, i) => `<li class="r-link${complete && i === n - 1 ? " goal" : ""}"><span class="r-num" aria-hidden="true">${i + 1}</span>
          <div class="r-body"><div class="r-chips">${linkBody(s.movie, s.actor, complete && i === n - 1)}</div></div></li>`,
      )
      .join("")}
    ${complete ? `<li class="r-node r-end reached"><span class="end-flag">${icon("flag")}</span>${summary ? `<span class="r-who"><b>${summary}</b></span>` : ""}</li>` : ""}
  </ol>`;
}

/** Burst of confetti in the brand colours (skipped in calm mode). */
export function celebrate(anchor) {
  if (prefs.calm || !anchor) return;
  const box = document.createElement("div");
  box.className = "confetti";
  box.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 16; i++) {
    const p = document.createElement("i");
    p.className = `c${i % 4} d${i % 7}`;
    box.appendChild(p);
  }
  anchor.appendChild(box);
  setTimeout(() => box.remove(), 1800);
}
