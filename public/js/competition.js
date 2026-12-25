// Competition: Official Courses, Leaderboards and the Weekly Challenge
// (private leagues became Groups: see groups.js). Rankings come from the database's verified results
// (Supabase); course records, round counts and personal bests come from each
// course's own book, so guests see them too. Nothing here is made up: a board
// with no results says so.
import { $, resClass, api, app, esc, icon, meta, modal, navigate, segmented, bindSegmented, store, toast, topbar, toPar, maxTime, maxTimeTag, clockTime } from "./core.js";
import { accountsEnabled, rpcCall, signedIn } from "./account.js";
import { rank } from "./stats.js";
import { NET_EMPTY, NET_NOTE, grossNetSwitch, levelBadge, playingText } from "./progress.js";
import { shareSheet, track } from "./share.js";
import { openCourseRound, todayNumber } from "./home.js";

const DIFF = { easy: ["Easy", 1], medium: ["Medium", 2], hard: ["Hard", 3] };
const diffDots = (d) => {
  const [label, n] = DIFF[d] ?? DIFF.medium;
  return `<span class="diff" aria-label="Difficulty: ${label}">${[1, 2, 3].map((i) => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}<span>${label}</span></span>`;
};
const families = () => meta.families ?? [];
export const courseByCode = (code) => (meta.official ?? []).find((c) => c.code === code) ?? null;
// Monthly editions: U (Untimed) or R (Ranked) + the course's two letters + month (2) + length (9 or X).
const ED_RE = /^([UR])([A-Z]{2})([A-HJ-NP-Z2-9]{2})([9X])$/;
const prefixOf = (f) => f.edition?.untimed["9"].slice(1, 3);
/** A monthly edition code: its kind, month code and length, if it is one. */
export const editionOf = (f, code) => {
  const m = ED_RE.exec(code ?? "");
  return f && m && m[2] === prefixOf(f) ? { ranked: m[1] === "R", month: m[3], len: m[4] === "9" ? "9" : "18", current: m[3] === f.edition.untimed["9"].slice(3, 5) } : null;
};
export const familyOf = (code) =>
  families().find((f) => f.codes["9"] === code || f.codes["18"] === code || f.timed?.codes?.["9"] === code || f.timed?.codes?.["18"] === code || editionOf(f, code)) ?? null;
/** The code to play now for a length: this month's Untimed or Ranked edition (the launch courses if no edition). */
export const famCode = (f, len, ranked) => (f.edition ? f.edition[ranked ? "ranked" : "untimed"][len] : (ranked && f.timed?.codes?.[len]) || f.codes[len]);
export const isTimedCode = (f, code) => (!!f?.timed?.codes && Object.values(f.timed.codes).includes(code)) || !!editionOf(f, code)?.ranked;
/** The label of the month an edition code belongs to ("December 2026"), from the live edition and the archive. */
export const editionLabel = (f, code) => {
  const e = editionOf(f, code);
  if (!e) return null;
  if (e.current) return f.edition.label;
  return f.edition.past.find((p) => p.ranked["9"].slice(3, 5) === e.month)?.label ?? null;
};
const dateWords = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
/** "1 January 2027 (in 8 days)": when the next monthly editions go live. */
export const nextRefreshWords = () => {
  if (!meta.nextRefresh) return "";
  const days = Math.max(0, Math.ceil((meta.nextRefresh - Date.now()) / 86_400_000));
  return `${dateWords(meta.nextRefresh)} (${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`})`;
};
const DIFF_ORDER = { easy: 0, medium: 1, hard: 2 };
/** Official Courses easiest first (the curated order within each level). */
const byDifficulty = () => families().map((f, i) => [f, i]).sort((a, b) => (DIFF_ORDER[a[0].difficulty] ?? 1) - (DIFF_ORDER[b[0].difficulty] ?? 1) || a[1] - b[1]).map(([f]) => f);
/** A clock length in words: "60 seconds", "2 minutes". */
export const clockWords = (sec) => (sec % 60 ? `${sec} seconds` : `${sec / 60} minute${sec === 60 ? "" : "s"}`);
/** Short form: "90s", "3 min". */
export const clockShort = (sec) => (sec % 60 ? `${sec}s` : `${sec / 60} min`);
/** The longest a timed round can take: every hole's clock run out (the clock resets each hole). */
export const maxPlayWords = (sec) => (sec ? `${maxTime(sec, 9)} for 9 holes, ${maxTime(sec, 18)} for 18. Each hole has its own clock: unused time never carries over.` : "");
const nameOf = (r) => r.display_name || r.username || "Player";
// The Leaderboards course picker: this month's Ranked board, earlier months, and the launch boards (kept as they were).
const edOptions = (f) => [
  ["cur", `${f.edition.label} (this month)`],
  ...f.edition.past.map((p) => [String(p.index), p.label]),
  ["launch", "Launch edition"],
  ...(f.timed ? [["launch-timed", "Launch edition, timed"]] : []),
];
const edBoardCode = (f, len, ed) => {
  if (!f.edition) return famCode(f, len, ed === "launch-timed");
  if (ed === "launch") return f.codes[len];
  if (ed === "launch-timed") return f.timed?.codes?.[len] ?? f.codes[len];
  const p = f.edition.past.find((x) => String(x.index) === ed);
  return p ? p.ranked[len] : f.edition.ranked[len];
};
const edKey = (f, code) => {
  const e = editionOf(f, code);
  if (!e) return f.timed && Object.values(f.timed.codes).includes(code) ? "launch-timed" : f.codes["9"] === code || f.codes["18"] === code ? "launch" : "cur";
  return e.current ? "cur" : String(f.edition.past.find((p) => p.ranked["9"].slice(3, 5) === e.month)?.index ?? "cur");
};

// ---------- The Weekly Challenge ----------
const WEEK_EPOCH = Date.UTC(2026, 11, 21);
const WEEK_MS = 7 * 86_400_000;
export const weekNumber = (now = Date.now()) => Math.floor((now - WEEK_EPOCH) / WEEK_MS) + 1;
const weekEnds = (w) => WEEK_EPOCH + w * WEEK_MS;
/** This week's course (name, theme and par only), or null when none is scheduled. */
export const thisWeek = () => (meta.weekly ?? []).find((w) => w.week === weekNumber()) ?? null;
export const weeklyFor = (w) => (meta.weekly ?? []).find((x) => x.week === w) ?? null;

function countdown(to) {
  const ms = Math.max(0, to - Date.now());
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
let ticker = 0;
function tick() {
  clearInterval(ticker);
  ticker = setInterval(() => {
    const els = document.querySelectorAll("[data-ends]");
    if (!els.length) return clearInterval(ticker);
    els.forEach((el) => (el.textContent = countdown(Number(el.dataset.ends))));
  }, 30_000);
}

/** The Weekly Challenge card (Clubhouse and Official Courses). */
export function weeklyCard({ compact = false } = {}) {
  const w = thisWeek();
  if (!w) return "";
  const fam = families().find((f) => f.id === w.family);
  const open = openCourseRound(w.code);
  return `<div class="card weekly-card" id="weekly-card">
    <div class="row between"><p class="eyebrow">${icon("calendar-check")}Week ${w.week}</p>
      <span class="tag gold">${icon("timer")}<span data-ends="${weekEnds(w.week)}">${countdown(weekEnds(w.week))}</span> left</span></div>
    <div class="row wk-head"><span class="course-ico">${icon(w.icon)}</span><div class="grow"><h3>${esc(w.name)}</h3>
      <p class="small muted">${w.holes} holes · par ${w.par}${fam ? ` · ${esc(fam.name)} theme` : ""}</p>${maxTimeTag(w.timer, w.holes)}</div></div>
    ${compact ? "" : `<p class="small muted">New holes every Monday. Your first finished round counts. The winner earns the Weekly Champion trophy.</p>`}
    <p class="small" id="wk-standing"></p>
    ${open ? `<a class="btn primary block big" href="/room/${esc(open.code)}" data-link id="wk-continue">${icon("circle-play")}Continue your round${open.game?.hole ? ` · Hole ${open.game.hole} of ${w.holes}` : ""}</a>` : ""}
    <div class="row"><a class="btn ${open ? "" : "primary "}grow" href="/c/${esc(w.code)}" data-link>${icon(open ? "info" : "play")}${open ? "Course" : "Play"}</a>
      <a class="btn grow" href="/leaderboards?board=weekly" data-link>${icon("list-ordered")}Standings</a></div>
  </div>`;
}
/** Fill in the weekly card's line about entrants and your place. */
export async function loadWeeklyStanding() {
  const el = $("#wk-standing");
  const w = thisWeek();
  if (!el || !w || !accountsEnabled()) return;
  tick();
  try {
    const b = await rpcCall("leaderboard", { p_board: "weekly", p_key: String(w.week) }, true);
    if (!$("#wk-standing")) return;
    el.textContent = b.me
      ? `You're ${ordinal(b.me.rank)} of ${b.total} (${toPar(b.me.score - b.me.par)}).`
      : b.total
        ? `${b.total} ${b.total === 1 ? "player has" : "players have"} played so far.${signedIn() ? "" : " Sign in to be ranked."}`
        : `No rounds yet this week. ${signedIn() ? "Set the target!" : "Sign in to be ranked."}`;
  } catch {}
}
const ordinal = (n) => `${n}${["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;

// ---------- Official Courses ----------
export async function officialScreen() {
  track("view", "official");
  // Permanent courses, in mint: always open, unlike the limited-time Tour championships.
  app.innerHTML = `<section class="screen official">
    ${topbar({ center: '<span class="tb-title">Official Courses</span>' })}
    <p class="muted small intro">Twelve permanent courses, easiest first, with a fresh edition every month: new pairings at 9 and 18 holes, the same for everyone. Play Casual (untimed) for fun, or Competitive against the clock for the monthly leaderboards. Limited-time championships are on <a href="/tour" data-link>The 6° Tour</a>.</p>
    ${families()[0]?.edition ? `<p class="notice small refresh-note">${icon("calendar-days")}<span><b>${esc(families()[0].edition.label)} editions.</b> Next refresh: ${esc(nextRefreshWords())}.</span></p>` : ""}
    <div class="off-filters">
      <div>${segmented("ostatus", ["all", "played", "new"], offFilter.status, (o) => ({ all: "All courses", played: "Previously played", new: "Not yet played" })[o])}</div>
      <div>${segmented("odiff", ["any", "easy", "medium", "hard"], offFilter.diff, (o) => ({ any: "All levels", easy: "Easy", medium: "Medium", hard: "Hard" })[o])}</div>
    </div>
    <h2 class="section-h" id="fam-h">All courses</h2>
    <ul class="family-list" id="fam-list"></ul>
  </section>`;
  bindSegmented(app.querySelector(".off-filters"), (k, v) => ((offFilter[k === "ostatus" ? "status" : "diff"] = v), drawFamilies()));
  drawFamilies();
  loadOfficialStats();
}
// Filters: played status and difficulty combine; the order stays easiest first.
const offFilter = { status: "all", diff: "any" };
/** Every code a course has had: the launch courses and each monthly edition (Untimed and Ranked). */
const famCodes = (f) => [
  f.codes["9"], f.codes["18"], ...Object.values(f.timed?.codes ?? {}),
  ...(f.edition ? [f.edition.untimed, f.edition.ranked, ...f.edition.past.map((p) => p.ranked)].flatMap((c) => [c["9"], c["18"]]) : []),
  ...(f.edition?.past ?? []).flatMap((p) => [p.ranked["9"], p.ranked["18"]].map((c) => "U" + c.slice(1))),
];
const playedCodes = new Set();
/** Played on this device or account: the library, plus the course summaries once they load. */
function hasPlayed(f) {
  const lib = store.get("courses", {});
  return famCodes(f).some((c) => playedCodes.has(c) || lib[c]?.plays > 0 || lib[c]?.last);
}
function drawFamilies() {
  const list = $("#fam-list");
  if (!list) return;
  const shown = byDifficulty().filter((f) => (offFilter.diff === "any" || f.difficulty === offFilter.diff) && (offFilter.status === "all" || hasPlayed(f) === (offFilter.status === "played")));
  const label = [{ all: "", played: "Previously played", new: "Not yet played" }[offFilter.status], { any: "", easy: "Easy", medium: "Medium", hard: "Hard" }[offFilter.diff]].filter(Boolean).join(" · ");
  $("#fam-h").textContent = label ? `${label} (${shown.length})` : "All courses";
  list.innerHTML = shown.length
    ? shown.map((f) => familyCard(f)).join("")
    : `<li class="card center empty-card">${icon("flag")}<p class="muted">No courses match these filters.</p><button class="small-btn" id="off-reset">Show all courses</button></li>`;
  $("#off-reset")?.addEventListener("click", () => {
    Object.assign(offFilter, { status: "all", diff: "any" });
    officialScreen();
  });
  fillStats();
}
let officialStats = {};
async function loadOfficialStats() {
  // This month's editions (records and your best) and the launch courses (played before).
  const codes = families().flatMap((f) => [f.codes["9"], f.codes["18"], ...["9", "18"].flatMap((n) => [famCode(f, n), famCode(f, n, true)])]);
  try {
    const parts = await Promise.all([0, 1, 2].map((i) => codes.slice(i * 24, i * 24 + 24)).filter((x) => x.length).map((cs) => api(`/api/courses/summary?codes=${[...new Set(cs)].join(",")}`)));
    officialStats = Object.assign({}, ...parts.map((r) => r.courses ?? {}));
    for (const [code, s] of Object.entries(officialStats)) if (s.mine) playedCodes.add(code);
    if (offFilter.status !== "all") drawFamilies();
    else fillStats();
  } catch {}
}
function fillStats() {
  for (const [code, s] of Object.entries(officialStats)) {
    const el = document.querySelector(`[data-stat="${code}"]`);
    if (!el) continue;
    const bits = [];
    if (s.leader) bits.push(`${icon("trophy")}Record ${toPar(s.leader.toPar)}`);
    if (s.mine?.finished) bits.push(`${icon("user")}Best ${toPar(s.mine.toPar)}${s.mine.rounds > 1 ? ` · ${s.mine.rounds} rounds` : ""}`);
    else if (s.completed) bits.push(`${s.completed} finished`);
    el.innerHTML = bits.length ? `<b>${el.dataset.label}</b> ${bits.join(" · ")}` : "";
  }
}
/** The course length the player last chose (9 or 18): carried from Official Courses to the course page and leaderboards. */
export const lenNow = () => (store.get("officialLength") === "18" ? "18" : "9");
export const setLen = (n) => store.set("officialLength", n === "18" ? "18" : "9");
/** One card per permanent course; its page offers the 9-hole and 18-hole courses. */
function familyCard(f, isFeatured = false) {
  const c9 = courseByCode(famCode(f, "9"));
  const c18 = courseByCode(famCode(f, "18"));
  const sel = lenNow();
  // Records and your best are from this month's Ranked leaderboards.
  const stat = (n) => (f.edition || f.timed ? `<span class="len-stat" data-stat="${esc(famCode(f, n, true))}" data-label="${n} holes"></span>` : "");
  // Each length in its own labelled pill, then the Ranked option with its clock.
  const pill = (label, value, cls = "") => `<span class="len-pill${cls}"><small>${label}</small><b>${value}</b></span>`;
  const secs = f.edition?.seconds ?? f.timed?.seconds;
  const pills = [c9 && pill("9 holes", `Par ${c9.par}`), c18 && pill("18 holes", `Par ${c18.par}`), secs && pill(`${icon("timer")}Competitive`, `${clockShort(secs)} a hole`, " timed")].filter(Boolean).join("");
  return `<li class="family-card${isFeatured ? " is-featured" : ""}"><a class="row fam-head" href="/c/${esc(famCode(f, sel))}" data-link data-family="${esc(f.id)}"><span class="course-ico">${icon(f.icon)}</span>
    <div class="grow"><h3>${esc(f.name)}</h3><span class="anytime">${icon("calendar-days")}${f.edition ? `${esc(f.edition.label)} edition` : "Play anytime"}</span><p class="small muted">${esc(f.description)}</p></div>${icon("chevron-right", "chev")}</a>
    <div class="fam-lens">${pills}</div>
    <p class="fam-time">${maxTimeTag(0)}${secs ? `<span class="max-time">${icon("clock")}Competitive · ${maxTime(secs, 9)} (9) · ${maxTime(secs, 18).replace("Max ", "")} (18)</span>` : ""}</p>
    <div class="fam-stats">${stat("9")}${stat("18")}</div>
    <div class="row between fam-meta">${diffDots(f.difficulty)}<a class="small-btn ghost" href="/leaderboards?board=course&code=${esc(famCode(f, sel, true))}" data-link>${icon("list-ordered")}Leaderboard</a></div></li>`;
}

// ---------- Leaderboards ----------
const lb = { board: "weekly", scope: "global", period: "all", family: null, length: null, day: null, week: null };

export function leaderboardsScreen() {
  track("view", "leaderboards");
  const q = new URLSearchParams(location.search);
  if (q.get("board")) lb.board = q.get("board");
  if (q.get("family")) lb.family = q.get("family");
  if (/^\d{1,5}$/.test(q.get("day") ?? "")) lb.day = Number(q.get("day"));
  if (/^\d{1,5}$/.test(q.get("week") ?? "")) lb.week = Number(q.get("week"));
  lb.length = lenNow();
  lb.ed = "cur";
  if (q.get("code")) {
    const f = familyOf(q.get("code").toUpperCase());
    const qc = q.get("code").toUpperCase();
    if (f) (lb.family = f.id), (lb.length = f.codes["18"] === qc || f.timed?.codes?.["18"] === qc || editionOf(f, qc)?.len === "18" ? "18" : "9"), (lb.ed = edKey(f, qc)), setLen(lb.length);
  }
  if (!["daily", "weekly", "course", "xp"].includes(lb.board)) lb.board = "weekly";
  lb.family ??= families()[0]?.id ?? null;
  if (!signedIn()) lb.scope = "global";
  if (signedIn() && !myGroups) loadGroups().then((g) => g.length && $("#lb-filters") && filters());
  app.innerHTML = `<section class="screen leaderboards">
    ${topbar({ center: '<span class="tb-title">Leaderboards</span>' })}
    <div class="chips-scroll">${segmented("board", ["weekly", "daily", "course", "xp"], lb.board, (o) => ({ weekly: "Weekly", daily: "Daily", course: "Courses", xp: "Rankings" })[o])}</div>
    <div id="lb-filters"></div>
    <div id="lb-body"><p class="muted center">Loading…</p></div>
    ${signedIn() ? "" : `<div class="card nudge">${icon("trophy")}<span>Sign in to be ranked and to see how your friends are doing.</span><button class="small-btn primary" data-auth="create">Join</button></div>`}
    <p class="tiny muted center lb-rules">Only verified results count. Daily and Weekly: your first round. Official Courses: each month's Competitive edition ranks your best Competitive round, one place per player; 9 and 18 holes separately. Casual rounds don't rank. Equal scores are split by the faster active playing time; equal on both share a place.</p>
  </section>`;
  bindSegmented(app.querySelector(".chips-scroll"), (k, v) => {
    lb[k] = v;
    history.replaceState({}, "", `/leaderboards?board=${v}`);
    filters();
    load();
  });
  filters();
  if (!accountsEnabled()) return ($("#lb-body").innerHTML = `<p class="notice">Leaderboards aren't available right now.</p>`);
  load();
}

function filters() {
  const f = families().find((x) => x.id === lb.family);
  const el = $("#lb-filters");
  el.innerHTML = `
    ${scopeHtml(lb.scope)}
    ${lb.board === "course" ? `<div class="row lb-course"><select id="lb-family" class="select grow" aria-label="Course">${families().map((x) => `<option value="${esc(x.id)}" ${x.id === lb.family ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
      ${segmented("length", ["9", "18"], lb.length, (o) => `${o} holes`)}</div>
      ${f?.edition ? `<select id="lb-edition" class="select" aria-label="Edition">${edOptions(f).map(([v, label]) => `<option value="${esc(v)}" ${v === lb.ed ? "selected" : ""}>${esc(label)}</option>`).join("")}</select>` : ""}` : ""}
    ${lb.board === "course" || lb.board === "xp" ? `<div class="chips-scroll">${segmented("period", ["all", "month", "week"], lb.period, (o) => ({ all: "All time", month: "30 days", week: "7 days" })[o])}</div>` : ""}
    ${lb.board === "daily" ? dayPicker() : ""}
    ${lb.board === "weekly" ? weekPicker() : ""}
    ${lb.board === "course" && f ? `<a class="small-btn ghost" href="/c/${esc(famCode(f, lb.length, true))}" data-link>${icon("play")}Play ${esc(f.name)} (${lb.length} holes, Competitive)</a>` : ""}`;
  bindSegmented(el, (k, v) => (k === "scope" ? (lb.scope = scopeFrom(v, lb.scope)) : (lb[k] = v), k === "length" && setLen(v), filters(), load()));
  bindScope(el, (v) => ((lb.scope = v), filters(), load()));
  $("#lb-family")?.addEventListener("change", (e) => ((lb.family = e.target.value), (lb.ed = "cur"), filters(), load()));
  $("#lb-edition")?.addEventListener("change", (e) => ((lb.ed = e.target.value), filters(), load()));
  el.querySelectorAll("[data-step]").forEach((b) =>
    b.addEventListener("click", () => {
      const k = lb.board === "daily" ? "day" : "week";
      lb[k] = (lb[k] ?? (k === "day" ? todayNumber() : weekNumber())) + Number(b.dataset.step);
      filters();
      load();
    }),
  );
}
function dayPicker() {
  const today = todayNumber();
  lb.day = Math.min(lb.day ?? today, today);
  return `<div class="row between stepper"><button class="icon-btn" data-step="-1" ${lb.day <= 1 ? "disabled" : ""} aria-label="Previous day">${icon("chevron-left")}</button>
    <b>${lb.day === today ? "Today" : "Daily"} #${lb.day}</b>
    <button class="icon-btn" data-step="1" ${lb.day >= today ? "disabled" : ""} aria-label="Next day">${icon("chevron-right")}</button></div>`;
}
function weekPicker() {
  const cur = weekNumber();
  lb.week = Math.max(1, Math.min(lb.week ?? cur, cur));
  const w = weeklyFor(lb.week);
  return `<div class="row between stepper"><button class="icon-btn" data-step="-1" ${lb.week <= 1 ? "disabled" : ""} aria-label="Previous week">${icon("chevron-left")}</button>
    <div class="center"><b>Week ${lb.week}${lb.week === cur ? " (now)" : ""}</b>${w ? `<small class="muted block">${esc(w.name)}</small>` : ""}
      ${lb.week === cur ? `<small class="muted block">Closes in <span data-ends="${weekEnds(cur)}">${countdown(weekEnds(cur))}</span></small>` : ""}</div>
    <button class="icon-btn" data-step="1" ${lb.week >= cur ? "disabled" : ""} aria-label="Next week">${icon("chevron-right")}</button></div>`;
}

// ---------- Who to compare with: Everyone, Friends or one of your Groups (the same on every board) ----------
let myGroups = null;
/** Your groups, loaded once (signed-in players only); boards re-render when they arrive. */
export async function loadGroups() {
  if (!signedIn()) return [];
  myGroups ??= await rpcCall("my_groups").then((g) => g.groups ?? []).catch(() => []);
  return myGroups;
}
const groupsNow = () => (signedIn() ? myGroups ?? [] : []);
/** Choosing "Groups" picks your first group; a group is kept while it's still yours. */
const scopeFrom = (v, cur) => (v === "groups" ? (cur.startsWith("league:") ? cur : `league:${groupsNow()[0]?.id}`) : v);
export function scopeHtml(scope) {
  if (!signedIn()) return "";
  const gs = groupsNow();
  const seg = scope.startsWith("league:") ? "groups" : scope;
  return `<div class="chips-scroll lb-scope">${segmented("scope", gs.length ? ["global", "friends", "groups"] : ["global", "friends"], seg, (o) => ({ global: "Everyone", friends: "Friends", groups: "Groups" })[o])}</div>
    ${seg === "groups" && gs.length ? `<select class="select" data-scope-group aria-label="Group">${gs.map((g) => `<option value="league:${esc(g.id)}" ${scope === `league:${g.id}` ? "selected" : ""}>${esc(g.name)}</option>`).join("")}</select>` : ""}`;
}
export const bindScope = (root, f) => root.querySelector("[data-scope-group]")?.addEventListener("change", (e) => f(e.target.value));

/**
 * A board with its scope control, for any competition: Daily, Weekly, Official Courses or Tour.
 * onLoad receives the global board's answer (your rank, the total, the best score).
 */
export function boardPanel(el, { board, key, empty = "No results yet.", onLoad }) {
  if (!el) return;
  if (!accountsEnabled()) return (el.innerHTML = "");
  let scope = "global";
  let seq = 0;
  const draw = async () => {
    const n = ++seq;
    el.innerHTML = `${scopeHtml(scope)}<div class="bp-body"><p class="muted center small">Loading…</p></div>`;
    bindSegmented(el, (k, v) => k === "scope" && ((scope = scopeFrom(v, scope)), draw()));
    bindScope(el, (v) => ((scope = v), draw()));
    try {
      const b = await rpcCall("leaderboard", { p_board: board, p_key: key, p_scope: scope, p_period: "all", p_limit: 50 }, true);
      if (n !== seq || !el.isConnected) return;
      el.querySelector(".bp-body").innerHTML = boardHtml(b, { empty: scope === "global" ? empty : "Nobody here has played this one yet." });
      if (scope === "global") onLoad?.(b);
    } catch (e) {
      if (n === seq && el.isConnected) el.querySelector(".bp-body").innerHTML = `<p class="notice">${esc(e.message || "Couldn't load this leaderboard.")}</p>`;
    }
  };
  draw();
  if (signedIn() && !myGroups) loadGroups().then((g) => g.length && el.isConnected && draw());
}

/** What happened to a challenge you shared: each player's verified score (privacy permitting). Never routes. */
export async function sharedResults(el, kind, ref) {
  if (!el || !signedIn()) return;
  const all = await rpcCall("my_shared_results", { p_kind: kind, p_ref: ref }).catch(() => []);
  const s = all[0];
  if (!s || !el.isConnected) return;
  el.innerHTML = sharedCard(s);
}
export function sharedCard(s, title = "Players you sent this to") {
  const row = (p) => `<li><a class="lb-who" href="/u/${esc(p.player.username)}" data-link><span class="pl-av sm">${icon(p.player.avatar || "clapperboard")}</span>
      <span class="grow"><b>${esc(p.player.display_name || p.player.username)}</b><small class="muted">@${esc(p.player.username)}</small></span></a>
      <span class="lb-score">${p.finished ? `<b class="${resClass(p.strokes, p.par, p.completed)}">${p.completed ? toPar(p.strokes - p.par) : "DNF"}</b><small>${p.completed ? p.strokes : "gave up"}${s.mine?.completed && p.completed && p.strokes < s.mine.strokes ? " · beat you" : ""}</small>` : `<small class="muted">Not finished yet</small>`}</span></li>`;
  return `<div class="card shared-results"><h3>${icon("send")}${esc(title)}</h3>
    <p class="small muted">${s.opened} opened your link · ${s.finished} finished${s.mine ? ` · you: ${s.mine.completed ? `${s.mine.strokes} (${toPar(s.mine.strokes - s.mine.par)})` : "didn't finish"}` : ""}</p>
    ${s.players.length ? `<ol class="lb">${s.players.map(row).join("")}</ol>` : ""}
    ${s.hidden ? `<p class="tiny muted">${s.hidden} more ${s.hidden === 1 ? "player keeps" : "players keep"} their results private.</p>` : ""}</div>`;
}

let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  const body = $("#lb-body");
  if (!body) return;
  body.innerHTML = `<p class="muted center">Loading…</p>`;
  const f = families().find((x) => x.id === lb.family);
  const key = lb.board === "daily" ? String(lb.day ?? todayNumber()) : lb.board === "weekly" ? String(lb.week ?? weekNumber()) : lb.board === "course" ? f && edBoardCode(f, lb.length, lb.ed) : null;
  let b;
  try {
    b = await rpcCall("leaderboard", { p_board: lb.board, p_key: key, p_scope: lb.scope, p_period: lb.board === "course" || lb.board === "xp" ? lb.period : "all", p_limit: 50, ...(lb.board === "course" && lb.net ? { p_net: true } : {}) }, true);
  } catch (e) {
    if (seq === loadSeq) body.innerHTML = `<p class="notice">${esc(e.message || "Couldn't load this leaderboard.")}</p>`;
    return;
  }
  if (seq !== loadSeq || !$("#lb-body")) return;
  tick();
  // Official courses: Gross (the default) or Net. Daily and Weekly Challenges are gross only.
  body.innerHTML = (lb.board === "course" ? grossNetSwitch(lb.net) : "") + boardHtml(b, { xp: lb.board === "xp", empty: emptyText() }) + (lb.board === "weekly" ? `<div id="wk-archive"></div>` : "");
  const gn = body.querySelector(".gn-switch");
  if (gn) bindSegmented(gn, (k, v) => k === "score" && ((lb.net = v === "net"), load()));
  if (lb.board === "weekly") loadArchive();
}
function emptyText() {
  const friends = lb.scope === "friends";
  if (lb.board === "weekly") return friends ? "None of your friends has played this week's course yet." : "No rounds yet this week. Be the first on the board.";
  if (lb.board === "daily") return friends ? "None of your friends has played this Daily yet." : "No results for this Daily yet.";
  if (lb.board === "course") return friends ? "None of your friends has a ranked round on this course yet." : "Nobody has a ranked round on this course yet. Yours could be the course record.";
  return friends ? "Add friends in the Clubhouse to compare XP." : "No ranked players yet.";
}

/** A leaderboard table: rank, player, score to par (or XP); your row highlighted and pinned. */
export function boardHtml(b, { xp = false, empty = "No results yet." } = {}) {
  if (!b.rows.length) return `<div class="card center empty-card">${icon("trophy")}<p class="muted">${esc(b.net ? NET_EMPTY : empty)}</p></div>`;
  const time = (r) => (r.secs != null ? ` · <span class="play-time" title="Active playing time">${clockTime(r.secs)}</span>` : "");
  const cell = (r) =>
    xp ? `<b>${r.score.toLocaleString()} XP</b>` : b.net ? `<b class="${resClass(r.score, r.par, r.completed)}">${toPar(r.score - r.par)}</b><small>Net ${r.score} · Gross ${r.gross} · Hcp ${playingText(r.hcp)}${time(r)}</small>` : `<b class="${resClass(r.score, r.par, r.completed)}">${toPar(r.score - r.par)}</b><small>${r.score}${r.completed ? "" : " · gave up a hole"}${r.secs != null ? ` · <span class="play-time" title="Active playing time">${clockTime(r.secs)}</span>` : ""}</small>`;
  const row = (r) => `<li class="${r.me ? "me" : ""}"><span class="lb-rank">${r.rank}</span>
    ${r.username ? `<a class="lb-who" href="/u/${esc(r.username)}" data-link>` : `<span class="lb-who">`}<span class="pl-av sm">${icon(r.avatar || "clapperboard")}</span>
    <span class="grow"><b>${r.level ? levelBadge(r.level, 16) : ""}${esc(nameOf(r))}${r.me ? " (you)" : ""}</b>${r.username ? `<small class="muted">@${esc(r.username)}</small>` : ""}</span>${r.username ? "</a>" : "</span>"}
    <span class="lb-score">${cell(r)}</span></li>`;
  const mineShown = b.rows.some((r) => r.me);
  return `<div class="card lb-card${b.net ? " net" : ""}"><div class="row between"><span class="small muted">${b.total} ranked${b.net ? " on net" : ""}</span>${b.me ? `<span class="small">You: <b>${ordinal(b.me.rank)}</b></span>` : ""}</div>
    <ol class="lb">${b.rows.map(row).join("")}</ol>
    ${b.me && !mineShown ? `<ol class="lb mine">${row({ ...b.me, me: true, username: null, display_name: "You", avatar: null })}</ol>` : ""}
    ${b.net ? `<p class="tiny muted net-note">${esc(NET_NOTE)}</p>` : ""}</div>`;
}

async function loadArchive() {
  let o;
  try {
    o = await rpcCall("weekly_overview", { p_archive: 8 }, true);
  } catch {
    return;
  }
  const el = $("#wk-archive");
  if (!el || !o.archive.length) return;
  el.innerHTML = `<h3 class="section-title">${icon("archive")} Past winners</h3><ul class="game-list archive">${o.archive
    .map((a) => {
      const w = weeklyFor(a.week);
      const who = a.winners.length ? a.winners.map((x) => (x.username ? `@${esc(x.username)}` : "a private player")).join(", ") : "No finished rounds";
      const s = a.winners[0];
      return `<li><button class="row grow arch" data-week="${a.week}"><span class="grow"><b>Week ${a.week}${w ? ` · ${esc(w.name)}` : ""}</b><small class="muted">${icon("award")} ${who}${s ? ` (${toPar(s.strokes - s.par)})` : ""} · ${a.entrants} played</small></span>${icon("chevron-right")}</button></li>`;
    })
    .join("")}</ul>`;
  el.querySelectorAll("[data-week]").forEach((b) => b.addEventListener("click", () => ((lb.week = Number(b.dataset.week)), filters(), load(), scrollTo(0, 0))));
}

// ---------- Friends activity ----------
const ACT = {
  achievement: (e, a) => `earned the <b>${esc(a?.name ?? e.data.key.replace(/_/g, " "))}</b> trophy`,
  weekly_win: (e) => `won Weekly Challenge ${e.data.week} (${toPar(e.data.strokes - e.data.par)})`,
  course_record: (e) => `set the course record on <b>${esc(courseByCode(e.data.code)?.name ?? e.data.code)}</b> (${toPar(e.data.strokes - e.data.par)})`,
  challenge_done: (e) => `finished a challenge${e.data.with ? ` with <b>${esc(e.data.with.display_name || e.data.with.username)}</b>` : ""}`,
};
/** The Clubhouse's activity card: highlights only, never routes. */
export async function activityCard(el, achievementsByKey) {
  let list;
  try {
    list = await rpcCall("friends_activity", { p_limit: 30 });
  } catch {
    return;
  }
  if (!el.isConnected || !list.length) return el.remove();
  // A player's trophies from the same day become one line, so one big round doesn't fill the feed.
  const rows = [];
  for (const e of list) {
    const prev = rows.find((r) => r.kind === "achievement" && e.kind === "achievement" && r.who.username === e.who.username && r.at.slice(0, 10) === e.at.slice(0, 10));
    if (prev) prev.keys.push(e.data.key);
    else rows.push({ ...e, keys: e.kind === "achievement" ? [e.data.key] : [] });
  }
  const line = (e) => {
    if (e.kind !== "achievement" || e.keys.length === 1) return ACT[e.kind]?.(e, achievementsByKey.get(e.data.key)) ?? "";
    const names = e.keys.map((k) => achievementsByKey.get(k)?.name ?? k.replace(/_/g, " "));
    return `earned ${names.length} trophies: <b>${esc(names.slice(0, 3).join(", "))}</b>${names.length > 3 ? ` and ${names.length - 3} more` : ""}`;
  };
  el.innerHTML = `<h3>${icon("sparkles")} Friends' highlights</h3><ul class="notes">${rows
    .slice(0, 8)
    .map((e) => `<li><a href="/u/${esc(e.who.username ?? "")}" data-link><b>${esc(e.who.display_name || e.who.username)}</b> ${line(e)}</a><span class="tiny muted">${esc(ago(e.at))}</span></li>`)
    .join("")}</ul>`;
}
function ago(at) {
  const m = Math.round((Date.now() - Date.parse(at)) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

/** Once a day: count a returning visit (anonymous, no identifiers). */
export function countReturn() {
  const last = store.get("lastVisit", 0);
  const now = Date.now();
  if (last && now - last > 20 * 3_600_000) track("return", now - last > 28 * 86_400_000 ? "month" : now - last > 6 * 86_400_000 ? "week" : "day");
  if (!last || now - last > 3_600_000) store.set("lastVisit", now);
}
