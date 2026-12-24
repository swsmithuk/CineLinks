// The 6° Tour: limited-time, timed championships with annual Tour points.
// The calendar and live championship come from the Worker (/api/tour, never any
// actors); rankings, standings, history and trophies from Supabase. A player's
// first round of each course is their ranked round (registered by the server);
// guests and replays play unranked.
import { $, api, app, bindSegmented, esc, icon, meta, modal, navigate, segmented, store, toast, toPar, topbar } from "./core.js";
import { accountsEnabled, rpcCall, signedIn } from "./account.js";
import { boardHtml, clockWords } from "./competition.js";
import { openCourseRound } from "./home.js";
import { saveSession } from "./conn.js";
import { shareSheet, track } from "./share.js";
import { markPlayed } from "./courses.js";

const TIER = { 1: "Major", 2: "Premium", 3: "Recurring", 4: "Dynamic" };
const TIER_CLASS = { 1: "major", 2: "premium", 3: "recurring", 4: "dynamic" };
const MAJORS = [
  ["academy", "The Academy Masters", "trophy"],
  ["hollywood", "The Hollywood Championship", "star"],
  ["british", "The British Open", "crown"],
  ["legends", "The Legends Classic", "gem"],
];
const DIFF = { easy: "Easy", medium: "Medium", hard: "Hard" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAY = 86_400_000;
const nameOf = (r) => r.display_name || r.username || "Player";
const rpc = (fn, args) => rpcCall(fn, args, !signedIn());

// ---------- Data ----------
let cache = null; // { at, data }
/** The Tour calendar and live championship (cached for a minute). */
export async function tourData(year = null, fresh = false) {
  if (!year && cache && !fresh && Date.now() - cache.at < 60_000) return cache.data;
  const data = await api(`/api/tour${year ? `?year=${year}` : ""}`);
  data.skew = data.now - Date.now(); // the server's clock decides what's live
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
  tour_career_slam_9: "Career Grand Slam (9 holes)", tour_career_slam_18: "Career Grand Slam (18 holes)", tour_season_champion: "Season Tour Champion", tour_group_champion: "Group Tour Champion" };
export const tourTrophyName = (key) => TROPHY_NAMES[key] ?? "a Tour trophy";
export const isTourCode = (code) => !!cache?.data && [...cache.data.editions, cache.data.live, cache.data.next].some((e) => e && (e.codes["9"] === code || e.codes["18"] === code));

/** "12 days", "5h 20m", "8m": time left in words. */
function left(ms) {
  ms = Math.max(0, ms);
  const d = Math.floor(ms / DAY), h = Math.floor((ms % DAY) / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000);
  return d >= 2 ? `${d} days` : d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${Math.max(1, m)}m`;
}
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
    <p class="tt-meta"><span>${icon("flag")}9 or 18 holes</span><span>${icon("timer")}${e.timer}s a hole</span>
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
const state = { tab: "live", len: store.get("tour:len", "18"), scope: "global", year: null, tier: "" };
export async function tourScreen() {
  track("view", "tour");
  const q = new URLSearchParams(location.search);
  if (["live", "calendar", "standings", "history"].includes(q.get("tab"))) state.tab = q.get("tab");
  if (!signedIn()) state.scope = "global";
  app.innerHTML = `<section class="screen tour">
    ${topbar({ center: '<span class="tb-title">The 6° Tour</span>' })}
    <div class="tour-banner">${tourEmblem(1, "lg")}<div><p class="tt-eyebrow">The 6° Tour</p><p class="small muted">Limited-time championships, against the clock. Win Tour points and chase the four Majors.</p></div></div>
    <div class="tour-tabs">${segmented("tab", ["live", "calendar", "standings", "history"], state.tab, (o) => ({ live: "Live", calendar: "Calendar", standings: "Standings", history: "History" })[o])}</div>
    <div id="tour-body"><p class="muted center">Loading…</p></div>
  </section>`;
  bindSegmented(app.querySelector(".tour-tabs"), (_, v) => {
    state.tab = v;
    history.replaceState({}, "", v === "live" ? "/tour" : `/tour?tab=${v}`);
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
  try {
    d = await tourData(state.tab === "calendar" ? state.year : null, true);
  } catch (err) {
    body.innerHTML = `<p class="notice">The Tour isn't available right now. ${esc(err.message)}</p>`;
    return;
  }
  // During the festive bridge the calendar opens on the coming season.
  if (state.year == null) {
    state.year = d.year;
    if (state.tab === "calendar" && d.editions.filter((x) => x.year === d.year).length < 3 && d.years.includes(d.year + 1)) return (state.year = d.year + 1), draw();
  }
  ({ live: drawLive, calendar: drawCalendar, standings: drawStandings, history: drawHistory })[state.tab](body, d);
}

// ----- Live -----
async function drawLive(body, d) {
  const e = d.live;
  if (!e) return (body.innerHTML = `<div class="card center empty-card">${icon("calendar-days")}<p class="muted">The next championship is coming soon.</p></div>`);
  const mine = signedIn() && accountsEnabled() ? await rpcCall("tour_me", { p_year: e.year }).catch(() => null) : null;
  const entry = (len) => mine?.entries?.find((x) => x.code === e.codes[len]);
  const lenCard = (len) => {
    const code = e.codes[len];
    const open = openCourseRound(code);
    const en = entry(len);
    const status = en?.finished
      ? `Ranked round: <b class="${en.strokes < en.par ? "under" : en.strokes === en.par ? "even" : "over"}">${en.strokes} (${toPar(en.strokes - en.par)})</b>`
      : en ? (open ? "Ranked round in progress" : "Ranked round started (unfinished rounds have no score)") : signedIn() ? "Your first round is ranked" : "Guests play unranked";
    const btn = open
      ? `<a class="btn primary block" href="/room/${esc(open.code)}" data-link>${icon("circle-play")}Continue Championship</a>`
      : en || !e.ranked ? `<button class="block" data-tour-play="${code}" data-len="${len}" data-unranked="1">${icon("rotate-cw")}Play again (unranked)</button>`
      : `<button class="primary block" data-tour-play="${code}" data-len="${len}">${icon("trophy")}Enter Championship</button>`;
    return `<div class="card tour-len"><div class="row between"><h3>${len} holes</h3><span class="par-pill">Par ${e.pars[len]}</span></div>
      <p class="small muted">${status}</p>${btn}</div>`;
  };
  body.innerHTML = `
    <article class="card tour-live ${TIER_CLASS[e.tier]}">
      <div class="tt-head">${tourEmblem(e.tier)}<div class="grow"><p class="tt-eyebrow"><span class="tt-tier">${TIER[e.tier]}</span> · ${e.year}${e.major ? " · Grand Slam event" : ""}</p>
        <h2 class="tt-name">${esc(e.name)}</h2><p class="tt-desc">${esc(e.description)}</p></div></div>
      <dl class="tour-facts">
        <div><dt>Theme</dt><dd>${esc(e.theme)}</dd></div>
        <div><dt>Difficulty</dt><dd>${DIFF[e.difficulty] ?? e.difficulty}</dd></div>
        <div><dt>Clock</dt><dd>${clockWords(e.timer)} a hole</dd></div>
        <div><dt>${e.ranked ? "Closes in" : "Status"}</dt><dd>${e.ranked ? `<b data-tour-ends="${e.endsAt}">${left(e.endsAt - now(d))}</b>` : "Unranked replay"}</dd></div>
      </dl>
      <p class="tiny muted">${dates(e)} (UTC)</p>
    </article>
    <div class="tour-lens">${lenCard("9")}${lenCard("18")}</div>
    ${signedIn() ? "" : `<div class="card nudge">${icon("trophy")}<span>Guests can play every championship unranked. Create a free account to be ranked, earn Tour points and win trophies.</span><button class="small-btn primary" data-auth="create">Join</button></div>`}
    <details class="card tour-rules"><summary>${icon("info")}Rules</summary><ul class="small">
      <li>Every hole is timed: ${clockWords(e.timer)}. When the clock runs out, your best saved route counts, or the hole takes the incomplete penalty (${meta.rules?.incompletePenalty ?? 11} strokes).</li>
      <li>Stroke play: lowest total wins. Ties share a place.</li>
      <li>9 and 18 holes are separate competitions. Your first round of each is your one ranked round: it can't be restarted, and leaving doesn't stop the clock. A round you don't finish has no score.</li>
      <li>You can resume an unfinished round on any signed-in device. Replays after your ranked round are unranked.</li>
      <li>Each hole starts at the previous hole's target. The actors are revealed hole by hole, never in advance.</li>
      <li>Tour points go to every finisher when the championship closes, times ${d.tiers?.[e.tier]?.multiplier ?? 1} for a ${TIER[e.tier]} event.</li></ul></details>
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
    const b = await rpc("leaderboard", { p_board: "tour", p_key: e.codes[state.len], p_scope: state.scope, p_period: "all", p_limit: 50 });
    if ($("#tour-board")) $("#tour-board").innerHTML = boardHtml(b, { empty: "No ranked rounds yet. Be the first on the board." });
  } catch (err) {
    el.innerHTML = `<p class="notice">${esc(err.message)}</p>`;
  }
}

/** Disclose the clock, difficulty and par, and that the round is the ranked one, before it starts. */
function confirmEntry(e, len, unranked) {
  const ranked = signedIn() && !unranked && e.ranked;
  modal(`<div class="tour-confirm">${tourEmblem(e.tier)}<h2>${esc(e.name)}</h2>
    <p class="small muted">${len} holes · Par ${e.pars[len]} · ${DIFF[e.difficulty]} · ${clockWords(e.timer)} a hole</p>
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
  const status = (e) => (e.endsAt <= t ? `<span class="tc-state done">Finished</span>` : e.startsAt <= t ? `<span class="tc-state live">Live</span>` : `<span class="tc-state">Starts in ${left(e.startsAt - t)}</span>`);
  const row = (e) => `<li class="tc-row ${TIER_CLASS[e.tier]} ${e.startsAt <= t && t < e.endsAt ? "is-live" : ""}">
    ${tourEmblem(e.tier, "sm")}<div class="grow"><b>${esc(e.name)}</b><small>${dates(e)} · ${TIER[e.tier]}${e.replacement ? " · Special event" : ""} · ${e.timer}s a hole</small></div>${status(e)}</li>`;
  const months = new Map();
  for (const e of d.editions.filter((x) => x.year === d.year)) {
    const m = new Date(e.startsAt).getUTCMonth();
    months.set(m, [...(months.get(m) ?? []), e]);
  }
  const majors = d.editions.filter((e) => e.year === d.year && e.tier === 1);
  body.innerHTML = `
    ${next ? `<div class="card tour-next">${icon("hourglass")}<div class="grow"><p class="small muted">Next championship</p><b>${esc(next.name)}</b><small class="muted"> · ${TIER[next.tier]}</small></div><b class="tn-count">${left(next.startsAt - t)}</b></div>` : ""}
    <div class="row between"><h3>${d.year} season</h3>${d.years.length > 1 ? `<select class="auto" data-tour-year aria-label="Year">${d.years.map((y) => `<option ${y === d.year ? "selected" : ""}>${y}</option>`).join("")}</select>` : ""}</div>
    ${majors.length ? `<div class="tour-majors-cal">${majors.map((e) => `<div class="tm-cal ${e.startsAt <= t && t < e.endsAt ? "is-live" : ""}">${tourEmblem(1, "sm")}<b>${esc(e.name)}</b><small>${dates(e)}</small></div>`).join("")}</div>` : ""}
    <p class="tiny muted tour-legend"><span class="tl major">Major</span><span class="tl premium">Premium</span><span class="tl recurring">Recurring</span><span class="tl dynamic">Dynamic</span> · Dates are UTC.</p>
    ${[...months].map(([m, list]) => `<h4 class="tc-month">${MONTHS[m]}</h4><ol class="tour-cal">${list.map(row).join("")}</ol>`).join("") || `<p class="muted">No championships scheduled for ${d.year} yet.</p>`}`;
}

// ----- Standings -----
async function drawStandings(body, d) {
  const year = d.live?.year ?? d.year;
  body.innerHTML = `<div class="row between wrap gap"><div>${segmented("len", ["9", "18"], state.len, (o) => `${o} holes`)}</div><div id="tour-scope"></div></div>
    <div id="tour-me-card"></div><div id="tour-standings"><p class="muted center">Loading…</p></div>
    <p class="tiny muted center">Points: ${pointsText(d)}. Final when each championship closes; ties share a place and its points.</p>`;
  bindSegmented(body, (k, v) => k === "len" && ((state.len = v), store.set("tour:len", v), loadStandings(year)));
  await scopePicker($("#tour-scope"));
  loadStandings(year);
}
const pointsText = (d) => `1st 100, 2nd 80, 3rd 65, 4th 55, 5th 45, 6th–10th 30, 11th–25th 20, other finishers 10; ×${[1, 2, 3, 4].map((t) => d.tiers?.[t]?.multiplier ?? "").join("/×")} for Major/Premium/Recurring/Dynamic`;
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
      : `<div class="card center empty-card">${icon("trophy")}<p class="muted">No Tour points yet this season. Points are awarded when each championship closes.</p></div>`;
  } catch (err) {
    el.innerHTML = `<p class="notice">${esc(err.message)}</p>`;
  }
}
const ordinal = (n) => `${n}${["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10 < 4 ? n % 10 : 0]}`;

// ----- History -----
async function drawHistory(body, d) {
  const years = d.years.filter((y) => y <= new Date(now(d)).getUTCFullYear());
  body.innerHTML = `<div id="tour-trophies"></div>
    <div class="row gap"><select data-tour-hyear aria-label="Year"><option value="">All years</option>${years.map((y) => `<option ${String(y) === String(state.hyear) ? "selected" : ""}>${y}</option>`).join("")}</select>
      <select data-tour-tier aria-label="Tier"><option value="">All tiers</option>${[1, 2, 3, 4].map((t) => `<option value="${t}" ${String(t) === state.tier ? "selected" : ""}>${TIER[t]}</option>`).join("")}</select></div>
    <div id="tour-history"><p class="muted center">Loading…</p></div>`;
  if (signedIn() && accountsEnabled()) rpcCall("tour_me", { p_year: new Date(now(d)).getUTCFullYear() }).then((m) => {
    const el = $("#tour-trophies");
    if (!el) return;
    const res = m.results ?? [];
    el.innerHTML = `<div class="card"><h3>Your Majors</h3>${majorsStrip(m.majors)}
      ${m.seasons?.length ? `<p class="small">${icon("crown")} Season Tour Champion: ${m.seasons.map((s) => `${s.year} (${s.holes} holes)`).join(", ")}</p>` : ""}
      ${res.length ? `<h3 class="small-h">Your results</h3><ul class="history">${res.slice(0, 12).map((r) => `<li><span>${esc(r.name)} ${r.year} · ${r.holes} holes</span><b>${ordinal(r.position)} of ${r.entrants} · ${r.points} pts</b></li>`).join("")}</ul>` : `<p class="small muted">Your results appear here when championships you've finished close.</p>`}</div>`;
  }).catch(() => {});
  loadHistory();
}
async function loadHistory() {
  const el = $("#tour-history");
  if (!el || !accountsEnabled()) return el && (el.innerHTML = `<p class="notice">History isn't available right now.</p>`);
  try {
    const list = await rpc("tour_history", { p_year: state.hyear ? Number(state.hyear) : null, p_tier: state.tier ? Number(state.tier) : null });
    el.innerHTML = list.length
      ? `<ol class="tour-cal">${list.map((h) => `<li class="tc-row ${TIER_CLASS[h.tier]}">${tourEmblem(h.tier, "sm")}<div class="grow"><b>${esc(h.name)} ${h.year}</b>
          <small>${h.holes} holes · ${h.entrants} entered · ${h.winners.length ? `Won by ${h.winners.map((w) => `<a href="/u/${esc(w.username)}" data-link>${esc(nameOf(w))}</a>`).join(" & ")} (${h.winners[0].strokes}, ${toPar(h.winners[0].strokes - h.par)})` : "No winner"}</small></div>
          ${h.mine ? `<span class="tc-state">${ordinal(h.mine.position)} · ${h.mine.points} pts</span>` : ""}</li>`).join("")}</ol>`
      : `<div class="card center empty-card">${icon("history")}<p class="muted">No championships have closed yet. Results and winners appear here when they do.</p></div>`;
  } catch (err) {
    el.innerHTML = `<p class="notice">${esc(err.message)}</p>`;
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
  const e = d.live;
  if (b.dataset.tourPlay && e) return confirmEntry(e, b.dataset.len, !!b.dataset.unranked);
  if (b.dataset.tourShare && e)
    return shareSheet({ title: "Invite friends", text: `Join me in ${e.name} on The 6° Tour: ${e.timer} seconds a hole, ${left(e.endsAt - now(d))} left. 🏆🎬`, url: `${location.origin}/tour` });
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
    return state.tab === "live" ? tourData().then((d) => loadBoard(d.live)) : tourData().then((d) => loadStandings(d.live?.year ?? d.year));
  }
  if (t.matches("[data-tour-year]")) return (state.year = Number(t.value)), draw();
  if (t.matches("[data-tour-hyear]")) return (state.hyear = t.value), loadHistory();
  if (t.matches("[data-tour-tier]")) return (state.tier = t.value), loadHistory();
}
