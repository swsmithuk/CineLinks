// Competition: Official Courses, Leaderboards, the Weekly Challenge and
// private leagues. Rankings come from the database's verified results
// (Supabase); course records, round counts and personal bests come from each
// course's own book, so guests see them too. Nothing here is made up: a board
// with no results says so.
import { $, api, app, esc, icon, meta, modal, navigate, segmented, bindSegmented, store, toast, topbar, toPar } from "./core.js";
import { accountsEnabled, rpcCall, signedIn } from "./account.js";
import { rank } from "./stats.js";
import { shareSheet, track } from "./share.js";
import { openCourseRound, todayNumber } from "./home.js";

const DIFF = { easy: ["Easy", 1], medium: ["Medium", 2], hard: ["Hard", 3] };
const diffDots = (d) => {
  const [label, n] = DIFF[d] ?? DIFF.medium;
  return `<span class="diff" aria-label="Difficulty: ${label}">${[1, 2, 3].map((i) => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}<span>${label}</span></span>`;
};
const families = () => meta.families ?? [];
export const courseByCode = (code) => (meta.official ?? []).find((c) => c.code === code) ?? null;
export const familyOf = (code) => families().find((f) => f.codes["9"] === code || f.codes["18"] === code || f.timed?.code === code) ?? null;
const DIFF_ORDER = { easy: 0, medium: 1, hard: 2 };
/** Championships easiest first (the curated order within each level). */
const byDifficulty = () => families().map((f, i) => [f, i]).sort((a, b) => (DIFF_ORDER[a[0].difficulty] ?? 1) - (DIFF_ORDER[b[0].difficulty] ?? 1) || a[1] - b[1]).map(([f]) => f);
/** A clock length in words: "60 seconds", "2 minutes". */
export const clockWords = (sec) => (sec % 60 ? `${sec} seconds` : `${sec / 60} minute${sec === 60 ? "" : "s"}`);
const nameOf = (r) => r.display_name || r.username || "Player";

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
      <p class="small muted">${w.holes} holes · par ${w.par}${fam ? ` · ${esc(fam.name)} theme` : ""}</p></div></div>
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
  // The Featured championship (a seasonal pick from the server) is shown once, above the list.
  const featuredInfo = meta.featured ?? null;
  const feat = featuredInfo ? families().find((f) => f.id === featuredInfo.family) ?? null : null;
  app.innerHTML = `<section class="screen official">
    ${topbar({ center: '<span class="tb-title">Official Courses</span>' })}
    <p class="muted small intro">Twelve curated championships, easiest first. Each has a 9-hole and an 18-hole course with its own records and leaderboard. Everyone plays the same holes.</p>
    ${feat ? `<section class="featured" aria-labelledby="feat-h"><h2 class="section-h" id="feat-h">${icon("sparkles")}Featured Course <small>${esc(featuredInfo.label)}</small></h2>
      <ul class="family-list">${familyCard(feat, true)}</ul></section>` : ""}
    ${feat ? `<h2 class="section-h">All championships</h2>` : ""}
    <ul class="family-list" id="fam-list">${byDifficulty().filter((f) => f !== feat).map((f) => familyCard(f)).join("")}</ul>
  </section>`;
  loadOfficialStats();
}
async function loadOfficialStats() {
  const codes = families().flatMap((f) => [f.codes["9"], f.codes["18"]]);
  try {
    const r = await api(`/api/courses/summary?codes=${codes.join(",")}`);
    for (const [code, s] of Object.entries(r.courses ?? {})) {
      const el = document.querySelector(`[data-stat="${code}"]`);
      if (!el) continue;
      const bits = [];
      if (s.leader) bits.push(`${icon("trophy")}Record ${toPar(s.leader.toPar)}`);
      if (s.mine?.finished) bits.push(`${icon("user")}Best ${toPar(s.mine.toPar)}${s.mine.rounds > 1 ? ` · ${s.mine.rounds} rounds` : ""}`);
      else if (s.completed) bits.push(`${s.completed} finished`);
      el.innerHTML = bits.length ? `<b>${el.dataset.label}</b> ${bits.join(" · ")}` : "";
    }
  } catch {}
}
/** The course length the player last chose (9 or 18): carried from Official Courses to the course page and leaderboards. */
export const lenNow = () => (store.get("officialLength") === "18" ? "18" : "9");
export const setLen = (n) => store.set("officialLength", n === "18" ? "18" : "9");
/** One card per championship; its page offers the 9-hole and 18-hole courses. */
function familyCard(f, isFeatured = false) {
  const c9 = courseByCode(f.codes["9"]);
  const c18 = courseByCode(f.codes["18"]);
  const sel = lenNow();
  const stat = (c, n) => (c ? `<span class="len-stat" data-stat="${esc(c.code)}" data-label="${n} holes"></span>` : "");
  // Each length in its own labelled pill; a timed version gets one too, with its clock.
  const pill = (label, value, cls = "") => `<span class="len-pill${cls}"><small>${label}</small><b>${value}</b></span>`;
  const pills = [c9 && pill("9 holes", `Par ${c9.par}`), c18 && pill("18 holes", `Par ${c18.par}`), f.timed && pill(`${icon("timer")}Timed`, `${f.timed.seconds}s a hole`, " timed")].filter(Boolean).join("");
  return `<li class="family-card${isFeatured ? " is-featured" : ""}"><a class="row fam-head" href="/c/${esc(f.codes[sel])}" data-link data-family="${esc(f.id)}"><span class="course-ico">${icon(f.icon)}</span>
    <div class="grow"><h3>${esc(f.name)}</h3><p class="small muted">${esc(f.description)}</p></div>${icon("chevron-right", "chev")}</a>
    <div class="fam-lens">${pills}</div>
    <div class="fam-stats">${stat(c9, 9)}${stat(c18, 18)}</div>
    <div class="row between fam-meta">${diffDots(f.difficulty)}<a class="small-btn ghost" href="/leaderboards?board=course&code=${esc(f.codes[sel])}" data-link>${icon("list-ordered")}Leaderboard</a></div></li>`;
}

// ---------- Leaderboards ----------
const lb = { board: "weekly", scope: "global", period: "all", family: null, length: null, day: null, week: null };

export function leaderboardsScreen() {
  track("view", "leaderboards");
  const q = new URLSearchParams(location.search);
  if (q.get("board")) lb.board = q.get("board");
  if (q.get("family")) lb.family = q.get("family");
  lb.length = lenNow();
  if (q.get("code")) {
    const f = familyOf(q.get("code").toUpperCase());
    if (f) (lb.family = f.id), (lb.length = f.codes["18"] === q.get("code").toUpperCase() ? "18" : "9"), setLen(lb.length);
  }
  if (!["daily", "weekly", "course", "xp"].includes(lb.board)) lb.board = "weekly";
  lb.family ??= families()[0]?.id ?? null;
  if (!signedIn()) lb.scope = "global";
  app.innerHTML = `<section class="screen leaderboards">
    ${topbar({ center: '<span class="tb-title">Leaderboards</span>' })}
    <div class="chips-scroll">${segmented("board", ["weekly", "daily", "course", "xp"], lb.board, (o) => ({ weekly: "Weekly", daily: "Daily", course: "Courses", xp: "Rankings" })[o])}</div>
    <div id="lb-filters"></div>
    <div id="lb-body"><p class="muted center">Loading…</p></div>
    ${signedIn() ? "" : `<div class="card nudge">${icon("trophy")}<span>Sign in to be ranked and to see how your friends are doing.</span><button class="small-btn primary" data-auth="create">Join</button></div>`}
    <p class="tiny muted center lb-rules">Only verified results count. Daily and Weekly: your first round. Official courses: your best round on each course, one place per player; 9 and 18 holes are ranked separately. Ties share a place.</p>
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
    ${signedIn() ? `<div class="chips-scroll">${segmented("scope", ["global", "friends"], lb.scope, (o) => (o === "global" ? "Everyone" : "Friends"))}</div>` : ""}
    ${lb.board === "course" ? `<div class="row lb-course"><select id="lb-family" class="select grow" aria-label="Course">${families().map((x) => `<option value="${esc(x.id)}" ${x.id === lb.family ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
      ${segmented("length", ["9", "18"], lb.length, (o) => `${o} holes`)}</div>` : ""}
    ${lb.board === "course" || lb.board === "xp" ? `<div class="chips-scroll">${segmented("period", ["all", "month", "week"], lb.period, (o) => ({ all: "All time", month: "30 days", week: "7 days" })[o])}</div>` : ""}
    ${lb.board === "daily" ? dayPicker() : ""}
    ${lb.board === "weekly" ? weekPicker() : ""}
    ${lb.board === "course" && f ? `<a class="small-btn ghost" href="/c/${esc(f.codes[lb.length])}" data-link>${icon("play")}Play ${esc(f.name)} (${lb.length} holes)</a>` : ""}`;
  bindSegmented(el, (k, v) => ((lb[k] = v), k === "length" && setLen(v), filters(), load()));
  $("#lb-family")?.addEventListener("change", (e) => ((lb.family = e.target.value), filters(), load()));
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

let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  const body = $("#lb-body");
  if (!body) return;
  body.innerHTML = `<p class="muted center">Loading…</p>`;
  const f = families().find((x) => x.id === lb.family);
  const key = lb.board === "daily" ? String(lb.day ?? todayNumber()) : lb.board === "weekly" ? String(lb.week ?? weekNumber()) : lb.board === "course" ? f?.codes[lb.length] : null;
  let b;
  try {
    b = await rpcCall("leaderboard", { p_board: lb.board, p_key: key, p_scope: lb.scope, p_period: lb.board === "course" || lb.board === "xp" ? lb.period : "all", p_limit: 50 }, true);
  } catch (e) {
    if (seq === loadSeq) body.innerHTML = `<p class="notice">${esc(e.message || "Couldn't load this leaderboard.")}</p>`;
    return;
  }
  if (seq !== loadSeq || !$("#lb-body")) return;
  tick();
  body.innerHTML = boardHtml(b, { xp: lb.board === "xp", empty: emptyText() }) + (lb.board === "weekly" ? `<div id="wk-archive"></div>` : "");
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
  if (!b.rows.length) return `<div class="card center empty-card">${icon("trophy")}<p class="muted">${esc(empty)}</p></div>`;
  const cell = (r) =>
    xp ? `<b>${r.score.toLocaleString()} XP</b>` : `<b class="${r.score < r.par ? "under" : r.score === r.par ? "even" : "over"}">${toPar(r.score - r.par)}</b><small>${r.score}${r.completed ? "" : " · gave up a hole"}</small>`;
  const row = (r) => `<li class="${r.me ? "me" : ""}"><span class="lb-rank">${r.rank}</span>
    ${r.username ? `<a class="lb-who" href="/u/${esc(r.username)}" data-link>` : `<span class="lb-who">`}<span class="pl-av sm">${icon(r.avatar || "clapperboard")}</span>
    <span class="grow"><b>${esc(nameOf(r))}${r.me ? " (you)" : ""}</b>${r.username ? `<small class="muted">@${esc(r.username)}</small>` : ""}</span>${r.username ? "</a>" : "</span>"}
    <span class="lb-score">${cell(r)}</span></li>`;
  const mineShown = b.rows.some((r) => r.me);
  return `<div class="card lb-card"><div class="row between"><span class="small muted">${b.total} ranked</span>${b.me ? `<span class="small">You: <b>${ordinal(b.me.rank)}</b></span>` : ""}</div>
    <ol class="lb">${b.rows.map(row).join("")}</ol>
    ${b.me && !mineShown ? `<ol class="lb mine">${row({ ...b.me, me: true, username: null, display_name: "You", avatar: null })}</ol>` : ""}</div>`;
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

// ---------- Leagues ----------
/** The Clubhouse's leagues card. */
export async function leaguesCard(el) {
  let list;
  try {
    list = await rpcCall("my_leagues");
  } catch {
    return;
  }
  if (!el.isConnected) return;
  el.innerHTML = `<div class="row between"><h3>${icon("medal")} Leagues</h3><span class="small muted">${list.length}</span></div>
    ${list.length
      ? `<ul class="pl-list">${list.map((l) => `<li class="pl-row"><span class="pl-av">${icon("medal")}</span><a class="grow pl-info" href="/leagues/${l.id}" data-link><b>${esc(l.name)}</b><span class="small muted">${l.members} ${l.members === 1 ? "member" : "members"}${l.owner ? " · you run it" : ""}</span></a>${icon("chevron-right")}</li>`).join("")}</ul>`
      : `<p class="small muted">A private table for you and your friends. Everyone's Weekly Challenge round earns league points.</p>`}
    <div class="row field"><button class="grow" id="lg-new">${icon("plus")}Create a league</button><button class="grow" id="lg-join">${icon("ticket")}Join with a code</button></div>`;
  $("#lg-new").addEventListener("click", createLeagueModal);
  $("#lg-join").addEventListener("click", joinLeagueModal);
}

function createLeagueModal() {
  modal(`<h2>Create a league</h2><form id="lg-f" class="stack">
    <label class="au-field">League name<input id="lg-name" maxlength="40" required placeholder="e.g. Friday Film Club"></label>
    <p class="small muted">You'll get a code and a link to invite friends. Members are ranked on each week's Weekly Challenge.</p>
    <div class="row"><button type="button" class="grow ghost" data-close>Cancel</button><button class="grow primary">Create</button></div></form>`);
  $("#lg-name").focus();
  $("#lg-f").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const l = await rpcCall("create_league", { p_name: $("#lg-name").value });
      modal(null);
      navigate(`/leagues/${l.id}`);
      setTimeout(() => inviteToLeague(l), 300);
    } catch (err) {
      toast(err.message, "error");
    }
  });
}
function joinLeagueModal() {
  modal(`<h2>Join a league</h2><form id="lj-f" class="stack">
    <label class="au-field">League code<input id="lj-code" maxlength="40" required autocapitalize="characters" placeholder="6-letter code or invite link"></label>
    <div class="row"><button type="button" class="grow ghost" data-close>Cancel</button><button class="grow primary">Join</button></div></form>`);
  $("#lj-code").focus();
  $("#lj-f").addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = $("#lj-code").value.trim().toUpperCase();
    const code = (raw.match(/\/L\/([A-Z0-9]{6})/) || raw.match(/^([A-Z0-9]{6})$/))?.[1];
    if (!code) return toast("League codes are 6 letters and numbers", "error");
    try {
      const l = await rpcCall("join_league", { p_code: code });
      modal(null);
      toast(`You've joined ${l.name}`, "good");
      navigate(`/leagues/${l.id}`);
    } catch (err) {
      toast(err.message, "error");
    }
  });
}
function inviteToLeague(l) {
  track("invite", "league");
  shareSheet({ title: `Join ${l.name}`, text: `Join my 6° to the pin league "${l.name}". Code: ${l.code}`, url: `${location.origin}/l/${l.code}`, note: `League code ${l.code}` });
}

/** /l/CODE: an invitation to a league. */
export async function leagueInviteScreen(code) {
  app.innerHTML = `<section class="screen">${topbar({ center: '<span class="tb-title">League invite</span>' })}<div id="li"><p class="muted center">Loading…</p></div></section>`;
  let p = null;
  try {
    p = await rpcCall("league_preview", { p_code: code }, true);
  } catch {}
  const el = $("#li");
  if (!el) return;
  if (!p) return (el.innerHTML = `<div class="card center state-card"><h2>League not found</h2><p class="muted">Check the code and try again.</p><a class="btn primary block" href="/clubhouse" data-link>Clubhouse</a></div>`);
  if (p.member) return navigate(`/leagues/${p.id}`, true);
  el.innerHTML = `<div class="card center state-card">${icon("medal")}<h2>${esc(p.name)}</h2><p class="muted">A private 6° to the pin league · ${p.members} ${p.members === 1 ? "member" : "members"}</p>
    <p class="small muted">Members are ranked on each Weekly Challenge and collect league points across the weeks.</p>
    ${signedIn() ? `<button class="primary block big" id="li-join">Join the league</button>` : `<button class="primary block big" data-auth="create">Create a free account to join</button><button class="block" data-auth="signin">I already have an account</button>`}
    <a class="btn ghost block" href="/" data-link>Not now</a></div>`;
  $("#li-join")?.addEventListener("click", async () => {
    try {
      const l = await rpcCall("join_league", { p_code: code });
      navigate(`/leagues/${l.id}`, true);
    } catch (err) {
      toast(err.message, "error");
    }
  });
}

/** /leagues/:id: the league table, this week's standings, invite and leave. */
export async function leagueScreen(id) {
  track("view", "league");
  app.innerHTML = `<section class="screen league">${topbar({ center: '<span class="tb-title">League</span>' })}<div id="lg"><p class="muted center">Loading…</p></div></section>`;
  if (!signedIn()) return navigate("/clubhouse", true);
  let d;
  try {
    d = await rpcCall("league_detail", { p_id: id });
  } catch (err) {
    $("#lg").innerHTML = `<div class="card center state-card"><h2>League not available</h2><p class="muted">${esc(err.message)}</p><a class="btn primary block" href="/clubhouse" data-link>Clubhouse</a></div>`;
    return;
  }
  const el = $("#lg");
  if (!el) return;
  const w = thisWeek();
  el.innerHTML = `<div class="card"><p class="eyebrow">${icon("medal")}Private league · code <span class="league-code">${esc(d.code)}</span></p><h2>${esc(d.name)}</h2>
      <p class="small muted">${d.table.length} ${d.table.length === 1 ? "member" : "members"}. Points each week: one for every member who finished at or below you in the Weekly Challenge.</p>
      <div class="row"><button class="grow primary" id="lg-inv">${icon("user-plus")}Invite</button>${w ? `<a class="btn grow" href="/c/${esc(w.code)}" data-link>${icon("play")}Play this week</a>` : ""}</div></div>
    <div class="card"><h3>${icon("list-ordered")} League table</h3><ol class="lb league-table">${d.table
      .map((m, i) => `<li class="${m.me ? "me" : ""}"><span class="lb-rank">${i + 1}</span><a class="lb-who" href="/u/${esc(m.username ?? "")}" data-link><span class="pl-av sm">${icon(m.avatar || "clapperboard")}</span>
        <span class="grow"><b>${esc(m.display_name || m.username || "Player")}${m.me ? " (you)" : ""}</b><small class="muted">${esc(rank(m.xp).name)} · ${m.played} ${m.played === 1 ? "week" : "weeks"}${m.wins ? ` · ${m.wins} ${m.wins === 1 ? "win" : "wins"}` : ""}</small></span></a>
        <span class="lb-score"><b>${m.points}</b><small>pts</small></span></li>`)
      .join("")}</ol></div>
    <h3 class="section-title">${icon("calendar-check")} This week${w ? ` · ${esc(w.name)}` : ""}</h3>
    ${boardHtml(d.week, { empty: "No league member has played this week yet." })}
    <button class="ghost block field" id="lg-leave">Leave this league</button>`;
  $("#lg-inv").addEventListener("click", () => inviteToLeague(d));
  $("#lg-leave").addEventListener("click", () => {
    modal(`<h2>Leave ${esc(d.name)}?</h2><p class="muted">You can join again with the code.</p><div class="row"><button class="grow ghost" data-close>Stay</button><button class="grow danger" id="lv-ok">Leave</button></div>`);
    $("#lv-ok").addEventListener("click", async () => {
      await rpcCall("leave_league", { p_id: id }).catch(() => {});
      modal(null);
      navigate("/clubhouse", true);
    });
  });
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
