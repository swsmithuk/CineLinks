// The 6° Tour: limited-time, timed championships with annual Tour points.
// The calendar and live championship come from the Worker (/api/tour, never any
// actors); rankings, standings, history and trophies from Supabase. A player's
// first round of each course is their ranked round (registered by the server);
// guests and replays play unranked.
import { $, resClass, api, app, bindSegmented, esc, icon, meta, modal, navigate, segmented, store, toast, timerLabel, toPar, topbar, maxTime, maxTimeTag } from "./core.js";
import { accountsEnabled, rpcCall, signedIn } from "./account.js";
import { boardHtml, clockWords } from "./competition.js";
import { grossNetSwitch } from "./progress.js";
import { openCourseRound } from "./home.js";
import { saveSession } from "./conn.js";
import { shareSheet, track } from "./share.js";
import { markPlayed } from "./courses.js";

// Three categories, told apart by colour: gold Majors, silver Annual Championships, bronze Special Events.
const TIER = { 1: "Major", 2: "Annual Championship", 3: "Special Event" };
const TIER_CLASS = { 1: "major", 2: "annual", 3: "special" };
const aTier = (t) => `${t === 2 ? "an" : "a"} ${TIER[t]}`;
const MAJORS = [
  ["academy", "The Academy Masters", "trophy", ["The Academy", "Masters"]],
  ["hollywood", "The Hollywood Championship", "star", ["The Hollywood", "Championship"]],
  ["british", "The British Open", "crown", ["The", "British Open"]],
  ["legends", "The Legends Classic", "gem", ["The Legends", "Classic"]],
];
const DIFF = { easy: "Easy", medium: "Medium", hard: "Hard" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY = 86_400_000;
const nameOf = (r) => r.display_name || r.username || "Player";
const rpc = (fn, args) => rpcCall(fn, args, !signedIn());

// ---------- Data ----------
let cache = null; // { at, data }
let lastSkew = 0;
/** The Tour calendar and live championship (cached for a minute). */
export async function tourData(year = null, fresh = false) {
  if (!year && cache && !fresh && Date.now() - cache.at < 60_000) return cache.data;
  const data = await api(`/api/tour${year ? `?year=${year}` : ""}`);
  data.skew = lastSkew = data.now - Date.now(); // the server's clock decides what's live
  if (!year) cache = { at: Date.now(), data };
  return data;
}
const now = (d) => Date.now() + (d?.skew ?? 0);
/** A championship's name from its course code (for notifications), when the calendar is loaded. */
export const tourName = (code) => {
  const e = cache?.data && [...cache.data.editions, cache.data.live, cache.data.next].find((x) => x && (x.codes["9"] === code || x.codes["18"] === code));
  return e ? `${e.name} ${e.year}${e.codes["9"] === code ? " (9 holes)" : e.codes["18"] === code ? " (18 holes)" : ""}` : "a championship";
};
const TROPHY_NAMES = { tour_finisher: "Tour Debut", tour_winner: "Championship Winner", tour_major_academy: "Academy Masters Champion", tour_major_hollywood: "Hollywood Champion",
  tour_major_british: "British Open Champion", tour_major_legends: "Legends Classic Champion", tour_grand_slam_9: "Grand Slam (9 holes)", tour_grand_slam_18: "Grand Slam (18 holes)",
  tour_career_slam_9: "Career Grand Slam (9 holes)", tour_career_slam_18: "Career Grand Slam (18 holes)", tour_season_champion: "Season Tour Champion", tour_group_champion: "Group Tour Champion",
  tour_handicap_winner: "Handicap Winner" };
// The best net score at a closed championship (gross decides the Champion).
const hcpWin = (h) => (h.hcp_winners?.length ? `Handicap Winner: ${h.hcp_winners.map((w) => `<a href="/u/${esc(w.username)}" data-link>${esc(nameOf(w))}</a>`).join(" & ")} (net ${h.hcp_winners[0].net}, ${toPar(h.hcp_winners[0].net - h.par)})` : "");
const netPos = (m) => (m?.net_position ? ` · ${ordinal(m.net_position)} net` : "");
export const tourTrophyName = (key) => TROPHY_NAMES[key] ?? "a Tour trophy";
export const isTourCode = (code) => !!cache?.data && [...cache.data.editions, cache.data.live, cache.data.next].some((e) => e && (e.codes["9"] === code || e.codes["18"] === code));

/** "12 days", "5h 20m", "8m": time left in words. */
function left(ms) {
  ms = Math.max(0, ms);
  const d = Math.floor(ms / DAY), h = Math.floor((ms % DAY) / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000);
  return d >= 2 ? `${d} days` : d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${Math.max(1, m)}m`;
}
/** "Starts in 12 days", "Starts tomorrow", "Starts in 5 hours". */
function startsIn(ms) {
  const d = Math.ceil(ms / DAY);
  if (ms <= 0) return "Starting now";
  if (ms < DAY) { const h = Math.ceil(ms / 3_600_000); return `Starts in ${h} hour${h > 1 ? "s" : ""}`; }
  return d === 1 ? "Starts tomorrow" : `Starts in ${d} days`;
}
/** A friendly message for a board that couldn't load (the real error goes to the console). */
function failed(el, what, retry) {
  el.innerHTML = `<div class="notice row between"><span>${what} couldn't be loaded right now. Please try again shortly.</span><button class="small-btn" data-retry>${icon("rotate-cw")}Retry</button></div>`;
  el.querySelector("[data-retry]").addEventListener("click", () => ((el.innerHTML = `<p class="muted center">Loading…</p>`), retry()));
}
const status = (e, t) => (e.endsAt <= t ? "completed" : e.startsAt <= t ? "live" : "upcoming");
const lengthsText = (e) => `9 holes (par ${e.pars["9"]}) or 18 holes (par ${e.pars["18"]})`;
const dates = (e) => {
  const a = new Date(e.startsAt), b = new Date(e.endsAt - DAY);
  const f = (x, y) => x.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(y ? { year: "numeric" } : {}), timeZone: "UTC" });
  return `${f(a, a.getUTCFullYear() !== b.getUTCFullYear())} – ${f(b, true)}`;
};

/** The Tour emblem: a shield with the 6° mark over a strip of film, in the tier's metal. */
export function tourEmblem(tier = 1, cls = "") {
  return `<svg class="tour-emblem ${TIER_CLASS[tier] ?? "major"} ${cls}" viewBox="0 0 64 72" aria-hidden="true">
    <path class="te-shield" d="M32 3 58 12v22c0 17-11 28-26 35C17 62 6 51 6 34V12z"/>
    <path class="te-rim" d="M32 8 53 15.5V34c0 14-9 23.5-21 29.5C20 57.5 11 48 11 34V15.5z"/>
    <rect class="te-strip" x="6" y="44" width="52" height="11"/>
    ${[10, 18, 26, 34, 42, 50].map((x) => `<rect class="te-hole" x="${x}" y="46.5" width="4" height="2.2" rx=".6"/><rect class="te-hole" x="${x}" y="50.5" width="4" height="2.2" rx=".6"/>`).join("")}
    <text class="te-mark" x="32" y="36" text-anchor="middle">6°</text>
  </svg>`;
}

// ---------- Home card ----------
/** The Home card: filled in once /api/tour answers (empty, never a broken card, if it can't). */
export const tourTile = () => `<div id="tour-tile"></div>`;
export async function loadTourTile() {
  let d;
  try {
    d = await tourData();
  } catch {
    return;
  }
  const el = $("#tour-tile");
  if (!el || !d.live) return;
  const e = d.live;
  const open = openCourseRound(e.codes["18"]) ?? openCourseRound(e.codes["9"]);
  el.outerHTML = `<article class="tour-tile ${TIER_CLASS[e.tier]}" id="tour-card">
    <div class="tt-head">${tourEmblem(e.tier)}
      <div class="grow"><p class="tt-eyebrow">The 6° Tour · <span class="tt-tier">${TIER[e.tier]}</span></p>
        <h2 class="tt-name">${esc(e.name)}</h2>
        <p class="tt-desc">${esc(e.description)}</p></div></div>
    <p class="tt-meta"><span>${icon("flag")}9 or 18 holes</span><span>${icon("timer")}${timerLabel(e.timer)} a hole</span><span>${icon("clock")}${maxTime(e.timer, 9)} (9) · ${maxTime(e.timer, 18).replace("Max ", "")} (18)</span>
      <span>${icon("hourglass")}${e.ranked ? `<b data-tour-ends="${e.endsAt}">${left(e.endsAt - now(d))}</b> left` : "Replay"}</span></p>
    <div class="tt-actions">
      ${open ? `<a class="btn primary grow" href="/room/${esc(open.code)}" data-link>${icon("circle-play")}Continue Championship</a>`
             : `<a class="btn primary grow" href="/tour" data-link id="tour-enter">${icon("trophy")}Enter Championship</a>`}
      <a class="btn ghost" href="/tour?tab=calendar" data-link>View Tour</a></div>
  </article>`;
  tickEnds(d);
}
let endsTick = 0;
function tickEnds(d) {
  clearInterval(endsTick);
  endsTick = setInterval(() => {
    const els = document.querySelectorAll("[data-tour-ends]");
    if (!els.length) return clearInterval(endsTick);
    els.forEach((el) => (el.textContent = left(Number(el.dataset.tourEnds) - now(d))));
  }, 30_000);
}

// ---------- The Tour area ----------
// One season is shared by the Calendar, Standings and History tabs (and kept in the address).
const state = { tab: "live", len: store.get("tour:len", "18"), scope: "global", year: null, allYears: false, tier: "", event: null };
const tabUrl = () => (state.tab === "live" ? "/tour" : `/tour?tab=${state.tab}${state.year ? `&year=${state.year}` : ""}`);
export async function tourScreen(eventId = null) {
  track("view", "tour");
  const q = new URLSearchParams(location.search);
  state.event = eventId;
  if (["live", "calendar", "standings", "history"].includes(q.get("tab"))) state.tab = q.get("tab");
  if (Number(q.get("year")) > 2000) state.year = Number(q.get("year"));
  if (!signedIn()) state.scope = "global";
  const back = eventId ? `<a href="${state.tab === "live" ? "/tour?tab=calendar" : tabUrl()}" data-link class="home-btn" aria-label="Back to the Tour">${icon("chevron-left")}<span>Tour</span></a>` : "";
  app.innerHTML = `<section class="screen tour">
    ${topbar({ center: '<span class="tb-title">The 6° Tour</span>', ...(back ? { left: back } : {}) })}
    ${eventId ? "" : `<div class="tour-banner">${tourEmblem(1, "lg")}<div><p class="tt-eyebrow">The 6° Tour</p><p class="small muted">Limited-time championships, against the clock. Win Tour points and chase the four Majors.</p></div></div>
    <div class="tour-tabs">${segmented("tab", ["live", "calendar", "standings", "history"], state.tab, (o) => ({ live: "Live", calendar: "Calendar", standings: "Standings", history: "History" })[o])}</div>`}
    <div id="tour-body"><p class="muted center">Loading…</p></div>
  </section>`;
  if (!eventId)
    bindSegmented(app.querySelector(".tour-tabs"), (_, v) => {
      state.tab = v;
      history.replaceState({}, "", tabUrl());
      draw();
    });
  app.querySelector(".tour").addEventListener("click", onClick);
  app.querySelector(".tour").addEventListener("change", onChange);
  draw();
}

async function draw() {
  const body = $("#tour-body");
  if (!body) return;
  let d;
  const evYear = state.event ? Number(state.event.match(/-(\d{4})$/)?.[1]) || null : null;
  try {
    d = await tourData(evYear ?? (state.tab === "calendar" ? state.year : null), true);
  } catch (err) {
    console.error("tour", err);
    return failed(body, "The Tour", draw);
  }
  if (state.event) return drawEvent(body, d);
  // During the festive bridge the calendar opens on the coming season.
  if (state.year == null) {
    state.year = d.year;
    if (state.tab === "calendar" && d.editions.filter((x) => x.year === d.year).length < 3 && d.years.includes(d.year + 1)) {
      state.year = d.year + 1;
      history.replaceState({}, "", tabUrl());
      return draw();
    }
  }
  body.className = "";
  ({ live: drawLive, calendar: drawCalendar, standings: drawStandings, history: drawHistory })[state.tab](body, d);
}

/** The championship's header: the same on its page and the Live tab, whether upcoming, live or completed. */
function eventCard(e, d, long = false) {
  const t = now(d), st = status(e, t);
  const when = st === "live" ? (e.ranked === false ? "Unranked replay" : `<b data-tour-ends="${e.endsAt}">${left(e.endsAt - t)}</b> left`) : st === "upcoming" ? startsIn(e.startsAt - t) : "Completed";
  return `<article class="card tour-live ${TIER_CLASS[e.tier]}">
      <div class="tt-head">${tourEmblem(e.tier)}<div class="grow"><p class="tt-eyebrow"><span class="tt-tier">${TIER[e.tier]}</span> · ${e.year}${e.major ? " · Grand Slam event" : ""}</p>
        <h2 class="tt-name">${esc(e.name)}</h2><p class="tt-desc">${esc(long && e.detail ? e.detail : e.description)}</p></div></div>
      <dl class="tour-facts">
        <div><dt>Theme</dt><dd>${esc(e.theme)}</dd></div>
        <div><dt>Difficulty</dt><dd>${DIFF[e.difficulty] ?? e.difficulty}</dd></div>
        <div><dt>Clock</dt><dd>${clockWords(e.timer)} a hole</dd></div>
        <div><dt>${st === "live" ? "Closes in" : "Status"}</dt><dd>${when}</dd></div>
      </dl>
      <p class="tiny muted">${dates(e)} (UTC) · ${lengthsText(e)} · Tour points ×${d.tiers?.[e.tier]?.multiplier ?? 1}</p>
    </article>`;
}

// ----- One championship (from the calendar, the Majors or History) -----
async function drawEvent(body, d) {
  const e = d.editions.find((x) => x.id === state.event);
  if (!e) return (body.innerHTML = `<div class="card center empty-card">${icon("calendar-days")}<p class="muted">We couldn't find that championship.</p><a class="btn" href="/tour?tab=calendar" data-link>View the calendar</a></div>`);
  const st = status(e, now(d));
  if (st === "live" && d.live?.id === e.id) return drawLive(body, d, true);
  if (st === "upcoming") {
    body.innerHTML = `${eventCard(e, d, true)}
      <div class="card tour-soon">${icon("hourglass")}<div class="grow"><b>${startsIn(e.startsAt - now(d))}</b>
        <p class="small muted">The courses open when the championship starts, ${dates(e).split(" – ")[0]} (UTC). The actors are revealed hole by hole, never in advance.</p></div></div>
      <div class="tour-lens">${["9", "18"].map((len) => `<div class="card tour-len"><div class="row between"><h3>${len} holes</h3><span class="par-pill">Par ${e.pars[len]}</span></div>${maxTimeTag(e.timer, Number(len))}<p class="small muted">${signedIn() ? "Your first round will be ranked" : "Guests play unranked"}</p></div>`).join("")}</div>`;
    return;
  }
  // Completed: winners and final standings for each length, and the player's own result.
  body.innerHTML = `${eventCard(e, d, true)}
    <div id="tour-final"><p class="muted center">Loading…</p></div>
    ${accountsEnabled() ? `<div class="row between tour-board-head"><h3>Final standings</h3>${segmented("len", ["9", "18"], state.len, (o) => `${o} holes`)}</div>
    <div id="tour-scope"></div><div id="tour-board"><p class="muted center">Loading…</p></div>` : ""}
    <div class="row">${["9", "18"].map((len) => `<button class="grow" data-tour-play="${e.codes[len]}" data-len="${len}" data-unranked="1" data-event="${esc(e.id)}">${icon("rotate-cw")}Play ${len} holes (unranked)</button>`).join("")}</div>`;
  bindSegmented(body, (k, v) => k === "len" && ((state.len = v), store.set("tour:len", v), loadBoard(e)));
  const fin = async () => {
    const el = $("#tour-final");
    if (!el) return;
    if (!accountsEnabled()) return (el.innerHTML = "");
    try {
      const list = (await rpc("tour_history", { p_year: e.year, p_tier: e.tier })).filter((h) => h.code === e.codes["9"] || h.code === e.codes["18"]);
      el.innerHTML = list.length
        ? `<div class="card"><h3>Winners</h3><ul class="history">${list.map((h) => `<li><span>${h.holes} holes · ${h.entrants} entered</span><b>${h.winners.length ? "Champion: " + h.winners.map((w) => `<a href="/u/${esc(w.username)}" data-link>${esc(nameOf(w))}</a>`).join(" & ") + ` (${h.winners[0].strokes}, ${toPar(h.winners[0].strokes - h.par)})` : "No winner"}</b></li>${hcpWin(h) ? `<li class="hcp-win"><span>${icon("award")}</span><b>${hcpWin(h)}</b></li>` : ""}`).join("")}</ul>
          ${list.some((h) => h.mine) ? `<h3 class="small-h">Your results</h3><ul class="history">${list.filter((h) => h.mine).map((h) => `<li><span>${h.holes} holes</span><b>${ordinal(h.mine.position)} of ${h.entrants}${netPos(h.mine)} · ${h.mine.points} pts</b></li>`).join("")}</ul>` : ""}</div>`
        : `<div class="card center empty-card">${icon("trophy")}<p class="muted">The final results are being confirmed. They appear here shortly after the championship closes.</p></div>`;
    } catch (err) {
      console.error("tour_history", err);
      failed(el, "The results", fin);
    }
  };
  fin();
  await scopePicker($("#tour-scope"));
  loadBoard(e);
}

// ----- Live -----
async function drawLive(body, d, onPage = false) {
  const e = d.live;
  if (!e) return (body.innerHTML = `<div class="card center empty-card">${icon("calendar-days")}<p class="muted">The next championship is coming soon.</p></div>`);
  const mine = signedIn() && accountsEnabled() ? await rpcCall("tour_me", { p_year: e.year }).catch(() => null) : null;
  const entry = (len) => mine?.entries?.find((x) => x.code === e.codes[len]);
  const lenCard = (len) => {
    const code = e.codes[len];
    const open = openCourseRound(code);
    const en = entry(len);
    const status = en?.finished
      ? `Ranked round: <b class="${resClass(en.strokes, en.par)}">${en.strokes} (${toPar(en.strokes - en.par)})</b>`
      : en ? (open ? "Ranked round in progress" : "Ranked round started (unfinished rounds have no score)") : signedIn() ? "Your first round is ranked" : "Guests play unranked";
    const btn = open
      ? `<a class="btn primary block" href="/room/${esc(open.code)}" data-link>${icon("circle-play")}Continue Championship</a>`
      : en || !e.ranked ? `<button class="block" data-tour-play="${code}" data-len="${len}" data-unranked="1">${icon("rotate-cw")}Play again (unranked)</button>`
      : `<button class="primary block" data-tour-play="${code}" data-len="${len}">${icon("trophy")}Enter Championship</button>`;
    return `<div class="card tour-len"><div class="row between"><h3>${len} holes</h3><span class="par-pill">Par ${e.pars[len]}</span></div>
      ${maxTimeTag(e.timer, Number(len))}<p class="small muted">${status}</p>${btn}</div>`;
  };
  body.className = TIER_CLASS[e.tier]; // the entry buttons wear the championship's colour
  body.innerHTML = `
    ${eventCard(e, d, onPage)}
    <div class="tour-lens">${lenCard("9")}${lenCard("18")}</div>
    ${signedIn() ? "" : `<div class="card nudge">${icon("trophy")}<span>Guests can play every championship unranked. Create a free account to be ranked, earn Tour points and win trophies.</span><button class="small-btn primary" data-auth="create">Join</button></div>`}
    <details class="card tour-rules"><summary>${icon("info")}Rules</summary><ul class="small">
      <li>Every hole is timed: ${clockWords(e.timer)}. When the clock runs out, your best saved route counts, or the hole takes the incomplete penalty (${meta.rules?.incompletePenalty ?? 11} strokes).</li>
      <li>Stroke play: lowest total wins. Equal totals go to the faster active playing time; equal on both share the place and its points.</li>
      <li>9 and 18 holes are separate competitions. Your first round of each is your one ranked round: it can't be restarted, and leaving doesn't stop the clock. A round you don't finish has no score.</li>
      <li>You can resume an unfinished round on any signed-in device. Replays after your ranked round are unranked.</li>
      <li>Each hole starts at the previous hole's target. The actors are revealed hole by hole, never in advance.</li>
      <li>Tour points go to every finisher when the championship closes, ×${d.tiers?.[e.tier]?.multiplier ?? 1} for ${aTier(e.tier)}.</li></ul></details>
    ${accountsEnabled() ? `<div class="row between tour-board-head"><h3>Leaderboard</h3>${segmented("len", ["9", "18"], state.len, (o) => `${o} holes`)}</div>
    <div id="tour-scope"></div>
    <div id="tour-board"><p class="muted center">Loading…</p></div>` : ""}
    <div class="row"><button class="grow" data-tour-share>${icon("share-2")}Invite friends</button>${mine?.entries?.some((x) => x.finished) ? `<button class="grow" data-tour-result>${icon("trophy")}Share my result</button>` : ""}</div>`;
  bindSegmented($("#tour-body"), (k, v) => {
    if (k === "len") (state.len = v), store.set("tour:len", v), loadBoard(e);
  });
  await scopePicker($("#tour-scope"));
  loadBoard(e);
  tickEnds(d);
  body.dataset.edition = JSON.stringify({ name: e.name, year: e.year, codes: e.codes, entries: mine?.entries ?? [] });
}

let groupsCache = null;
async function scopePicker(el) {
  if (!el) return;
  if (!signedIn()) return (el.innerHTML = "");
  groupsCache ??= await rpcCall("my_groups").then((g) => g.groups ?? []).catch(() => []);
  el.innerHTML = `<select class="tour-scope" data-tour-scope aria-label="Who to compare with">
    <option value="global">Everyone</option><option value="friends">Friends</option>
    ${groupsCache.map((g) => `<option value="league:${esc(g.id)}">${esc(g.name)}</option>`).join("")}</select>`;
  el.querySelector("select").value = [...el.querySelectorAll("option")].some((o) => o.value === state.scope) ? state.scope : "global";
}

async function loadBoard(e) {
  const el = $("#tour-board");
  if (!el) return;
  if (!accountsEnabled()) return (el.innerHTML = `<p class="notice">Leaderboards aren't available right now.</p>`);
  try {
    const b = await rpc("leaderboard", { p_board: "tour", p_key: e.codes[state.len], p_scope: state.scope, p_period: "all", p_limit: 50, ...(state.net ? { p_net: true } : {}) });
    if (!$("#tour-board")) return;
    $("#tour-board").innerHTML = grossNetSwitch(state.net) + boardHtml(b, { empty: e.endsAt <= Date.now() + lastSkew ? "No ranked rounds were finished." : "No ranked rounds yet. Be the first on the board." });
    bindSegmented($("#tour-board .gn-switch"), (k, v) => k === "score" && ((state.net = v === "net"), loadBoard(e)));
  } catch (err) {
    console.error("tour leaderboard", err);
    if (state.net) return (state.net = false), loadBoard(e);
    failed(el, "The leaderboard", () => loadBoard(e));
  }
}

/** Disclose the clock, difficulty and par, and that the round is the ranked one, before it starts. */
function confirmEntry(e, len, unranked) {
  const ranked = signedIn() && !unranked && e.ranked;
  modal(`<div class="tour-confirm ${TIER_CLASS[e.tier]}">${tourEmblem(e.tier)}<h2>${esc(e.name)}</h2>
    <p class="small muted">${len} holes · Par ${e.pars[len]} · ${DIFF[e.difficulty]} · ${clockWords(e.timer)} a hole</p>
    <p>${maxTimeTag(e.timer, Number(len))}</p>
    <ul class="small">${ranked
      ? `<li><b>This is your ranked round.</b> It can't be restarted, and the clock keeps running if you leave.</li><li>A hole that runs out of time takes your best saved route, or the incomplete penalty.</li>`
      : `<li>${signedIn() ? "This round is unranked: your ranked round is already played or started." : "You're playing as a guest: this round is unranked. Create a free account to be ranked."}</li>`}</ul>
    <div class="row"><button class="grow" data-close>Not now</button><button class="grow primary" id="tour-go">${ranked ? "Tee off" : "Play"}</button></div></div>`);
  $("#tour-go").addEventListener("click", () => start(e, len, $("#tour-go")));
}

async function start(e, len, btn) {
  const code = e.codes[len];
  btn.disabled = true;
  state.len = len;
  store.set("tour:len", len); // the board opens on the length last played
  try {
    const r = await api(`/api/courses/${code}/attempts`, { name: store.get("name") || "Player" });
    modal(null);
    saveSession(r.code, r);
    markPlayed(code, `${e.name} ${e.year}`);
    track("start", "tour");
    if (r.tour && !r.tour.ranked && signedIn() && e.ranked)
      toast(r.tour.reason === "played" ? "Unranked: this device has already played this course" : r.tour.reason === "entered" ? "Unranked: your ranked round is already played or started" : "This round is unranked");
    navigate(`/room/${r.code}`);
  } catch (err) {
    toast(err.message, "error");
    btn.disabled = false;
  }
}

// ----- Calendar -----
function drawCalendar(body, d) {
  const t = now(d);
  const next = d.next;
  const badge = (e) => ({ completed: `<span class="tc-state done">Completed</span>`, live: `<span class="tc-state live">Live</span>`, upcoming: `<span class="tc-state">${startsIn(e.startsAt - t)}</span>` })[status(e, t)];
  const row = (e) => `<li><a class="tc-row ${TIER_CLASS[e.tier]} ${status(e, t) === "live" ? "is-live" : ""}" href="/tour/${esc(e.id)}" data-link>
    ${tourEmblem(e.tier, "sm")}<div class="grow"><b>${esc(e.name)}</b><small>${dates(e)} · ${TIER[e.tier]} · ${timerLabel(e.timer)} a hole · ${maxTime(e.timer, 9)} (9)</small></div>${badge(e)}</a></li>`;
  const months = new Map();
  for (const e of d.editions.filter((x) => x.year === d.year)) {
    const m = new Date(e.startsAt).getUTCMonth();
    months.set(m, [...(months.get(m) ?? []), e]);
  }
  const majors = d.editions.filter((e) => e.year === d.year && e.tier === 1);
  body.innerHTML = `
    ${next ? `<a class="card tour-next" href="/tour/${esc(next.id)}" data-link>${icon("hourglass")}<div class="grow"><p class="small muted">Next championship</p><b>${esc(next.name)}</b><small class="muted"> · ${TIER[next.tier]}</small></div><b class="tn-count">${startsIn(next.startsAt - t)}</b></a>` : ""}
    <div class="row between"><h3>${d.year} season</h3>${d.years.length > 1 ? `<select class="auto" data-tour-year aria-label="Year">${d.years.map((y) => `<option ${y === d.year ? "selected" : ""}>${y}</option>`).join("")}</select>` : ""}</div>
    ${majors.length ? `<h3 class="tour-majors-title">The 6° to the Pin Majors</h3><div class="tour-majors-cal">${majors.map((e) => `<a class="tm-cal ${status(e, t) === "live" ? "is-live" : ""}" href="/tour/${esc(e.id)}" data-link><span class="tm-trophy">${icon(MAJORS.find(([k]) => k === e.major)?.[2] ?? "trophy")}</span><b class="tm-title" aria-label="${esc(e.name)}">${(MAJORS.find(([k]) => k === e.major)?.[3] ?? [e.name, ""]).map((l) => `<span>${esc(l)}</span>`).join("")}</b><small>${dates(e)}</small><small class="tm-state">${({ live: "Live now", completed: "Completed", upcoming: startsIn(e.startsAt - t) })[status(e, t)]}</small></a>`).join("")}</div>` : ""}
    <p class="tiny muted tour-legend"><span class="tl major">Major</span><span class="tl annual">Annual Championship</span><span class="tl special">Special Event</span> · Dates are UTC.</p>
    ${[...months].map(([m, list]) => `<h4 class="tc-month">${MONTHS[m]}</h4><ol class="tour-cal">${list.map(row).join("")}</ol>`).join("") || `<p class="muted">No championships scheduled for ${d.year} yet.</p>`}`;
}

// ----- Standings -----
const seasonYears = (d) => d.years.filter((y) => y <= Math.max(new Date(now(d)).getUTCFullYear() + 1, state.year ?? 0));
const yearSelect = (d, attr, all = false) => `<select class="auto" ${attr} aria-label="Season">${all ? `<option value="" ${state.allYears ? "selected" : ""}>All years</option>` : ""}${seasonYears(d).map((y) => `<option ${y === state.year && !(all && state.allYears) ? "selected" : ""}>${y}</option>`).join("")}</select>`;
async function drawStandings(body, d) {
  const year = state.year ?? d.live?.year ?? d.year;
  body.innerHTML = `<div class="row between wrap gap"><div>${segmented("len", ["9", "18"], state.len, (o) => `${o} holes`)}</div><div class="row gap">${yearSelect(d, "data-tour-year")}<div id="tour-scope"></div></div></div>
    <div id="tour-me-card"></div><div id="tour-standings"><p class="muted center">Loading…</p></div>
    <p class="tiny muted center">Points: ${pointsText(d)}. Final when each championship closes; ties share a place and its points.</p>`;
  bindSegmented(body, (k, v) => k === "len" && ((state.len = v), store.set("tour:len", v), loadStandings(year)));
  await scopePicker($("#tour-scope"));
  loadStandings(year);
}
const pointsText = (d) => `1st 100, 2nd 80, 3rd 65, 4th 55, 5th 45, 6th–10th 30, 11th–25th 20, other finishers 10; ${[1, 2, 3].map((t) => `×${d.tiers?.[t]?.multiplier ?? 1} for ${aTier(t)}`).join(", ")}`;
async function loadStandings(year) {
  const el = $("#tour-standings");
  if (!el) return;
  if (!accountsEnabled()) return (el.innerHTML = `<p class="notice">Standings aren't available right now.</p>`);
  try {
    const s = await rpc("tour_standings", { p_year: year, p_holes: Number(state.len), p_scope: state.scope, p_limit: 50 });
    const me = s.me;
    if ($("#tour-me-card"))
      $("#tour-me-card").innerHTML = signedIn()
        ? `<div class="card tour-me"><div class="stats">
            <div class="stat"><b>${me ? me.points.toLocaleString() : 0}</b>Tour points</div><div class="stat"><b>${me ? ordinal(me.rank) : "–"}</b>Position</div>
            <div class="stat"><b>${me?.entered ?? 0}</b>Entered</div><div class="stat"><b>${me?.wins ?? 0}</b>Won</div><div class="stat"><b>${me?.majors ?? 0}</b>Majors won</div>
            <div class="stat"><b>${s.season.settled}/${s.season.championships}</b>Season progress</div></div></div>`
        : `<div class="card nudge">${icon("trophy")}<span>Create a free account to earn Tour points.</span><button class="small-btn primary" data-auth="create">Join</button></div>`;
    el.innerHTML = s.rows.length
      ? `<div class="card lb-card"><div class="row between"><span class="small muted">${s.total} ranked · ${year} · ${state.len} holes</span></div><ol class="lb">${s.rows
          .map((r) => `<li class="${r.me ? "me" : ""}"><span class="lb-rank">${r.rank}</span><a class="lb-who" href="/u/${esc(r.username)}" data-link><span class="pl-av sm">${icon(r.avatar || "clapperboard")}</span>
            <span class="grow"><b>${esc(nameOf(r))}${r.me ? " (you)" : ""}</b><small class="muted">${r.wins} won${r.majors ? ` · ${r.majors} Major${r.majors > 1 ? "s" : ""}` : ""} · ${r.entered} entered</small></span></a>
            <span class="lb-score"><b>${r.points.toLocaleString()}</b><small>points</small></span></li>`)
          .join("")}</ol></div>`
      : `<div class="card center empty-card">${icon("trophy")}<p class="muted">No Tour points yet in ${year}. Points are awarded when each championship closes.</p></div>`;
  } catch (err) {
    console.error("tour_standings", err);
    failed(el, "The standings", () => loadStandings(year));
  }
}
const ordinal = (n) => `${n}${["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10 < 4 ? n % 10 : 0]}`;

// ----- History -----
async function drawHistory(body, d) {
  body.innerHTML = `<div id="tour-trophies"></div>
    <div class="row gap">${yearSelect(d, "data-tour-hyear", true)}
      <select data-tour-tier aria-label="Category"><option value="">All categories</option>${[1, 2, 3].map((t) => `<option value="${t}" ${String(t) === state.tier ? "selected" : ""}>${TIER[t]}</option>`).join("")}</select></div>
    <div id="tour-history"><p class="muted center">Loading…</p></div>`;
  if (signedIn() && accountsEnabled()) rpcCall("tour_me", { p_year: new Date(now(d)).getUTCFullYear() }).then((m) => {
    const el = $("#tour-trophies");
    if (!el) return;
    const res = m.results ?? [];
    el.innerHTML = `<div class="card"><h3>Your Majors</h3>${majorsStrip(m.majors)}
      ${m.seasons?.length ? `<p class="small">${icon("crown")} Season Tour Champion: ${m.seasons.map((s) => `${s.year} (${s.holes} holes)`).join(", ")}</p>` : ""}
      ${res.length ? `<h3 class="small-h">Your results</h3><ul class="history">${res.slice(0, 12).map((r) => `<li><span>${esc(r.name)} ${r.year} · ${r.holes} holes</span><b>${ordinal(r.position)} of ${r.entrants}${netPos(r)} · ${r.points} pts</b></li>`).join("")}</ul>` : `<p class="small muted">Your results appear here when championships you've finished close.</p>`}</div>`;
  }).catch(() => {});
  loadHistory();
}
async function loadHistory() {
  const el = $("#tour-history");
  if (!el || !accountsEnabled()) return el && (el.innerHTML = `<p class="notice">History needs accounts, which aren't available right now.</p>`);
  try {
    const list = await rpc("tour_history", { p_year: state.allYears || !state.year ? null : state.year, p_tier: state.tier ? Number(state.tier) : null });
    el.innerHTML = list.length
      ? `<ol class="tour-cal">${list.map((h) => `<li class="tc-row ${TIER_CLASS[h.tier]}">${tourEmblem(h.tier, "sm")}<div class="grow"><b>${h.edition ? `<a href="/tour/${esc(h.edition)}" data-link>${esc(h.name)} ${h.year}</a>` : `${esc(h.name)} ${h.year}`}</b>
          <small>${h.holes} holes · ${h.entrants} entered · ${h.winners.length ? `Champion: ${h.winners.map((w) => `<a href="/u/${esc(w.username)}" data-link>${esc(nameOf(w))}</a>`).join(" & ")} (${h.winners[0].strokes}, ${toPar(h.winners[0].strokes - h.par)})` : "No winner"}${hcpWin(h) ? ` · ${hcpWin(h)}` : ""}</small></div>
          ${h.mine ? `<span class="tc-state">${ordinal(h.mine.position)}${netPos(h.mine)} · ${h.mine.points} pts</span>` : ""}</li>`).join("")}</ol>`
      : `<div class="card center empty-card">${icon("history")}<p class="muted">No championships have closed ${state.allYears || !state.year ? "yet" : `in ${state.year} yet`}. Results and winners appear here when they do.</p></div>`;
  } catch (err) {
    console.error("tour_history", err);
    failed(el, "The history", loadHistory);
  }
}

/** The four Majors, with the years (and lengths) each was won. */
export function majorsStrip(won = []) {
  return `<ul class="majors-strip">${MAJORS.map(([k, name, ic]) => {
    const w = won.filter((x) => x.major === k);
    return `<li class="${w.length ? "won" : ""}"><span class="ms-icon">${icon(ic)}</span><b>${esc(name.replace(/^The /, ""))}</b><small>${w.length ? w.map((x) => `${x.year} · ${x.holes}`).join(", ") : "Not yet won"}</small></li>`;
  }).join("")}</ul><p class="tiny muted">${new Set(won.map((x) => x.major)).size} of 4 Majors won</p>`;
}
/** A public profile's Majors (nothing when the player has none or profiles are off). */
export async function profileMajors(el, username) {
  if (!el || !accountsEnabled()) return;
  const won = await rpcCall("tour_majors", { p_username: username }, true).catch(() => []);
  if (won.length) el.innerHTML = `<div class="card"><h3>The 6° Tour · Majors</h3>${majorsStrip(won)}</div>`;
}

// ---------- Events ----------
async function onClick(ev) {
  const b = ev.target.closest("[data-tour-play],[data-tour-share],[data-tour-result]");
  if (!b) return;
  const d = await tourData();
  if (b.dataset.event) {
    const past = (await tourData(Number(b.dataset.event.slice(-4)))).editions.find((x) => x.id === b.dataset.event);
    if (past) return confirmEntry({ ...past, ranked: false }, b.dataset.len, true);
  }
  const e = d.live;
  if (b.dataset.tourPlay && e) return confirmEntry(e, b.dataset.len, !!b.dataset.unranked);
  if (b.dataset.tourShare && e)
    return shareSheet({ title: "Invite friends", text: `Join me in ${e.name} on The 6° Tour: ${timerLabel(e.timer)} a hole, ${left(e.endsAt - now(d))} left. 🏆🎬`, url: `${location.origin}/tour` });
  if (b.dataset.tourResult && e) {
    const info = JSON.parse($("#tour-body").dataset.edition || "{}");
    const best = (info.entries ?? []).filter((x) => x.finished).map((x) => `${x.code === e.codes["18"] ? 18 : 9} holes: ${x.strokes} (${toPar(x.strokes - x.par)})`);
    return shareSheet({ title: "Share my result", text: `${e.name} ${e.year} on The 6° Tour 🏆\n${best.join("\n")}\nCan you beat it?`, url: `${location.origin}/tour` });
  }
}
function onChange(ev) {
  const t = ev.target;
  if (t.matches("[data-tour-scope]")) {
    state.scope = t.value;
    if (state.event) return draw();
    return state.tab === "live" ? tourData().then((d) => loadBoard(d.live)) : tourData().then((d) => loadStandings(state.year ?? d.live?.year ?? d.year));
  }
  if (t.matches("[data-tour-year]")) return (state.year = Number(t.value)), (state.allYears = false), history.replaceState({}, "", tabUrl()), draw();
  if (t.matches("[data-tour-hyear]")) {
    state.allYears = !t.value;
    if (t.value) state.year = Number(t.value);
    history.replaceState({}, "", tabUrl());
    return loadHistory();
  }
  if (t.matches("[data-tour-tier]")) return (state.tier = t.value), loadHistory();
}
