// Screens outside a game room: home, quick start, golf and friends setup,
// Continue a game, joining, the Daily Challenge page and personal stats.
import {
  $,
  api,
  app,
  avatar,
  bindSegmented,
  confirmModal,
  DAILY_EPOCH,
  DIFF_HINT,
  DIFF_LABEL,
  esc,
  bindSetupFields,
  fixCategory,
  fixDiff,
  fmtCountdown,
  icon,
  matchup,
  meta,
  MODE_LABEL,
  modal,
  navigate,
  routeList,
  scoreName,
  segmented,
  setupFields,
  store,
  timerLabel,
  toast,
  topbar,
  toPar,
  resClass,
  maxTime,
  maxTimeTag,
} from "./core.js";
import { messageScreen, saveSession } from "./conn.js";
import { filmFrames, tidyOldRoutes } from "./builder.js";
import { FORMAT_HINT, FORMAT_LABEL, HCP_HINT, shareDailyResult } from "./room.js";
import { achievements, currentStreak, getDaily, getStats, rank, recordDaily, saveRecordsCache } from "./stats.js";
import { markShared, track } from "./share.js";
import { clubBadge } from "./clubhouse.js";
import { boardPanel, sharedResults, thisWeek } from "./competition.js";
import { accountsEnabled, rpcCall, bestRounds, currentUser, deleteAccountModal, dropGame, loadAccount, pullGames, rememberAvatar, saveProfile as saveAccountProfile, signedIn, signInModal, signOut } from "./account.js";
import { achievementList, bindAchievementShares, checkUnlocks, shareDailyChallenge, shareWeek, startChallenge, weekSummary } from "./social.js";
import { loadTourTile, majorsStrip, tourTile } from "./tour.js";
import { progressCard } from "./progress.js";
import { screenTestRecord, screenTestStatus } from "./screentest.js";
import { referCard } from "./referrals.js";
import { revealsCard } from "./reveals.js";

// ---------- Games in progress (kept on this device) ----------
const HOUR = 3600_000;
/**
 * Rooms close after 6 hours without play, so older sessions are let go.
 * Course Challenge attempts are kept for 30 days.
 */
export function inProgressGames() {
  const out = [];
  for (const s of store.sessions()) {
    const age = Date.now() - (s.at || 0);
    const life = s.game?.course ? 30 * 24 * HOUR : 6 * HOUR;
    if (age > life + 6 * HOUR) {
      store.del("session:" + s.code);
      continue;
    }
    const g = s.game;
    if (age > life || g?.phase === "finished" || (g?.daily && g.phase === "reveal")) continue;
    out.push(s);
  }
  return out;
}

/** This device's unfinished round on a course, if any (the session that Continue resumes). */
export const openCourseRound = (code) => inProgressGames().find((s) => s.game?.course?.code === code) ?? null;

function forgetGame(code) {
  store.del("session:" + code);
  dropGame(code);
  const d = store.get("daily:room");
  if (d?.code === code) store.del("daily:room");
  tidyOldRoutes();
}

// ---------- Home ----------
let homeTick = null;
let dailyInfo = null;

export function homeScreen() {
  const games = inProgressGames();
  // New players see How to Play near the top until they have watched it or finished a challenge.
  const newcomer = !store.get("howSeen") && !getStats().completed;
  const how = `<a class="nav-bar" href="/how" data-link id="how-to-play">${icon("circle-help")}<span>How to play<small>A one-minute visual guide</small></span>${icon("chevron-right", "chev")}</a>`;
  app.innerHTML = `<section class="screen home">
    ${topbar({ left: `<a class="help-btn" href="/how" data-link>${icon("circle-help")}<span>How to play</span></a>` })}
    <div class="hero">
      <div class="ticket">
        <img class="logo-hero" src="/img/logo.webp" alt="" width="640" height="469">
        <h1 class="wordmark" aria-label="6° to the pin (Six Degrees to the Pin)"><span class="wm-deg">6°</span> TO THE PIN</h1>
      </div>
      <p class="tagline">Connect the stars. Beat the par.</p>
      <p class="tagline-sub">The addictive game for movie lovers where every connection counts as a stroke.</p>
    </div>
    ${
      games.length
        ? `<a class="nav-bar" href="/games" data-link id="continue">${icon("history")}<span>Continue a game</span><span class="count" aria-label="${games.length} in progress">${games.length}</span>${icon("chevron-right", "chev")}</a>`
        : ""
    }
    <a class="daily-tile comp-tile" href="/daily" data-link id="daily-tile">
      <span class="dt-icon">${icon("calendar-days")}Today</span>
      <span class="dt-text"><b>Daily Challenge</b><small id="daily-sub">Same actors for everyone, every day</small></span>
      <span class="dt-checks" id="daily-parts">${dtCheck("dp-main", false, "Challenge")}${dtCheck("dp-bonus", false, "Bonus")}</span>
    </a>
    ${weeklyTile()}
    ${tourTile()}
    ${newcomer ? how : ""}
    <nav class="modes" aria-label="Play">
      <button class="mode-tile" data-home="quick">
        <span class="mt-icon">${icon("zap")}</span><b>Practice</b><small><span>Sharpen your skills</span><span>one hole at a time</span></small></button>
      <a class="mode-tile" href="/golf" data-link>
        <span class="mt-icon">${icon("flag")}</span><b>Solo Round</b><small><span>Play 9 or 18 holes</span><span>at your own pace</span></small></a>
      <a class="mode-tile" href="/friends" data-link>
        <span class="mt-icon">${icon("users")}</span><b>Play with Friends</b><small><span>Play together now</span><span>or in your own time</span></small></a>
      <a class="mode-tile" href="/join" data-link>
        <span class="mt-icon">${icon("ticket")}</span><b>Join a Game</b><small><span>Join an existing game</span><span>using a game code</span></small></a>
      <a class="mode-tile" href="/official" data-link id="official-link">
        <span class="mt-icon">${icon("badge-check")}</span><b>Official Courses</b><small><span>Play themed courses</span><span>whenever you like</span></small></a>
      <a class="mode-tile" href="/courses/mine" data-link id="my-courses">
        <span class="mt-icon">${icon("map")}</span><b>My Courses</b><small><span>Create, save and share</span><span>your own courses</span></small></a>
      ${accountsEnabled() ? `<a class="mode-tile" href="/clubhouse" data-link id="clubhouse-link">
        <span class="mt-icon">${icon("circle-user")}</span><b>Clubhouse</b><small><span>Connect with friends</span><span>and groups</span></small><span class="count tile-badge" id="club-badge" hidden></span></a>` : ""}
      <a class="mode-tile" href="/leaderboards" data-link id="leaderboards-link">
        <span class="mt-icon">${icon("list-ordered")}</span><b>Leaderboards</b><small><span>Compare your scores</span><span>with other players</span></small></a>
    </nav>
    ${newcomer ? "" : how}
  </section>`;
  $("[data-home=quick]").addEventListener("click", () => navigate("/quick"));
  loadDailyTile();
  loadTourTile();
  if (!homePulled) (homePulled = true), pullAndRedraw();
  clubBadge().then((n) => {
    const b = $("#club-badge");
    if (b && n) (b.textContent = n), (b.hidden = false), b.setAttribute("aria-label", `${n} new`);
  });
}

async function loadDailyTile() {
  try {
    dailyInfo = dailyInfo && dailyInfo.number === todayNumber() ? dailyInfo : await api(dailyUrl());
  } catch {
    return;
  }
  const sub = $("#daily-sub");
  if (!sub) return;
  // A verified result from the account (another device) counts as done here too.
  keepDaily(dailyInfo);
  const done = getDaily().results[dailyInfo.number];
  partDone("#dp-main", !!done, "Challenge");
  screenTestStatus().then((b) => partDone("#dp-bonus", b.solved, "Bonus")).catch(() => {});
  const streak = currentStreak(dailyInfo.number);
  const streakText = streak ? ` · ${streak}-day streak` : "";
  if (done) {
    $("#daily-tile").classList.add("done");
    clearInterval(homeTick);
    const tick = () => {
      const el = $("#daily-sub");
      if (!el) return clearInterval(homeTick);
      el.textContent = `#${dailyInfo.number} done · next in ${fmtCountdown(dailyInfo.nextAt - Date.now())}${streakText}`;
    };
    tick();
    homeTick = setInterval(tick, 1000);
  } else {
    sub.textContent = `#${dailyInfo.number} · Par ${dailyInfo.par}${dailyInfo.timer ? ` · ${maxTime(dailyInfo.timer)}` : ""}${streakText}`;
  }
}

export const todayNumber = () => Math.floor((Date.now() - DAILY_EPOCH) / 86400000) + 1;

const playerName = () => store.get("name", "") || "You";

/** Quick Play: no name, no setup. One tap and the first challenge appears. */
/**
 * A player's first-ever practice hole is a friendly one (see src/engine/beginner.ts): done once
 * on this device, or once on the account for a signed-in player, then normal practice follows.
 */
export async function firstPracticeDone() {
  if (store.get("fp:done") || getStats().completed) return true;
  if (!signedIn()) return false;
  try {
    const r = await rpcCall("first_practice");
    if (r?.done) store.set("fp:done", true);
    return !!r?.done;
  } catch {
    return false; // offline or not yet set up: this device decides
  }
}
function firstPracticeScreen() {
  const open = inProgressGames().find((s) => s.code === store.get("fp:code"));
  app.innerHTML = `<section class="screen first-practice">
    ${topbar({ center: '<span class="tb-title">Practice</span>' })}
    <div class="card fp-card"><h2>Your first practice hole</h2>
      <p>Two famous co-stars who share a well-known movie, a generous par of 5 and no clock. Take your time: one or two strokes is all it needs.</p>
      <a class="nav-bar" href="/how/learn" data-link id="fp-how">${icon("circle-help")}<span>How to play<small>A one-minute visual guide</small></span>${icon("chevron-right", "chev")}</a></div>
    <div class="cta-bar"><button class="primary block big" id="start-quick">${icon(open ? "play" : "zap")}${open ? "Continue your first practice hole" : "Start practice hole"}</button></div>
  </section>`;
  $("#start-quick").addEventListener("click", (e) => (open ? navigate(`/room/${open.code}`) : quickStart(e.currentTarget, null, { kind: "beginner" })));
}

/** Practice clock: untimed or 1, 2, 3 or 5 minutes a hole; 3 minutes unless the player chose otherwise. */
const practiceTimer = (t) => ((meta.rules.practiceTimers ?? [0, 60, 120, 180, 300]).includes(t) ? t : 180);
/** Quick Play setup: difficulty, actors and an optional timer, remembered for next time. */
export async function quickSetupScreen() {
  if (!(await firstPracticeDone())) return firstPracticeScreen();
  const prefs = store.get("prefs", {});
  const s = { difficulty: fixDiff(prefs.difficulty), category: fixCategory(prefs.category), timer: practiceTimer(prefs.qtimer) };
  app.innerHTML = `<section class="screen">
    ${topbar({ center: '<span class="tb-title">Practice</span>' })}
    <p class="muted lead">One challenge: connect two actors through films in as few links as you can.</p>
    <div class="card">${setupFields(s, { per: "hole", timers: meta.rules.practiceTimers })}</div>
    <div class="cta-bar"><button class="primary block big" id="start-quick">${icon("zap")}Start Challenge</button></div>
  </section>`;
  bindSetupFields(app, s);
  $("#start-quick").addEventListener("click", (e) => {
    store.set("prefs", { ...store.get("prefs", {}), difficulty: s.difficulty, category: s.category, qtimer: s.timer });
    quickStart(e.currentTarget, s);
  });
}

export async function quickStart(btn, s, first = null) {
  if (btn) btn.disabled = true;
  const prefs = store.get("prefs", {});
  // The first practice hole is untimed; its pair comes from the beginner pool, whatever the settings.
  const settings = s ?? { difficulty: fixDiff(prefs.difficulty), category: first ? "all" : fixCategory(prefs.category), timer: first ? 0 : practiceTimer(prefs.qtimer) };
  try {
    const r = await api("/api/rooms", { name: playerName(), solo: true, settings: { ...settings, mode: "quick" } });
    saveSession(r.code, r);
    if (first) store.set("first:" + r.code, first), store.set("fp:code", r.code);
    navigate(`/room/${r.code}`);
  } catch (err) {
    toast(err.message, "error");
    if (btn) btn.disabled = false;
  }
}

// ---------- Continue a game ----------
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ago`;
}

function gameRow(s) {
  const g = s.game || {};
  const title = g.course ? `Course · ${esc(g.course.name)}` : g.daily ? `Daily Challenge #${g.daily}` : g.mode === "quick" ? "Practice" : g.mode ? `Golf · ${g.holes} holes` : "Game";
  const kind = g.solo === false ? `${g.players} player${g.players === 1 ? "" : "s"} · Room ${esc(s.code)}` : "Solo";
  const progress =
    g.phase === "lobby"
      ? "In the lobby"
      : g.mode === "quick"
        ? `Challenge ${g.hole}${g.phase === "reveal" ? " · results" : ""}`
        : g.hole
          ? `Hole ${g.hole} of ${g.holes}${g.phase === "reveal" ? " · results" : ""}`
          : "";
  const score = g.played && g.mode !== "quick" && !g.daily ? `${g.strokes} <span class="${g.toPar < 0 ? "under" : g.toPar > 0 ? "over" : "even"}">${toPar(g.toPar)}</span>` : "";
  const ic = g.course ? "map" : g.daily ? "calendar-days" : g.mode === "quick" ? "zap" : g.solo === false ? "users" : "flag";
  return `<li class="game-row" data-code="${esc(s.code)}">
    <span class="gr-icon">${icon(ic)}</span>
    <div class="gr-text">
      <b>${title}</b>
      <span>${kind}${progress ? ` · ${progress}` : ""}</span>
      <small>${score ? `Score ${score} · ` : ""}Last played ${ago(s.at || Date.now())}</small>
    </div>
    <div class="gr-actions">
      <a class="btn small-btn primary" href="/room/${esc(s.code)}" data-link>Continue</a>
      <button class="icon-btn small quiet" data-remove="${esc(s.code)}" aria-label="${g.solo === false ? "Leave" : "Delete"} ${title}">${icon(g.solo === false ? "log-out" : "trash-2")}</button>
    </div>
  </li>`;
}

export function gamesScreen(pulled = false) {
  if (!pulled) pullAndRedraw();
  const games = inProgressGames();
  if (!games.length)
    return messageScreen(
      "No games in progress",
      "Games you start or join on this device appear here until they finish.",
      `<a class="btn primary block" href="/" data-link>Back to home</a>`,
      "history",
    );
  app.innerHTML = `<section class="screen games">
    ${topbar({ center: '<span class="tb-title">Continue</span>' })}
    <p class="muted small">Most recent first. ${signedIn() ? "Your games follow your account to your other devices." : "Progress is kept on this device. Sign in to carry on from any device."}</p>
    <ul class="game-list" id="game-list">${games.map(gameRow).join("")}</ul>
  </section>`;
  $("#game-list").addEventListener("click", (e) => {
    const b = e.target.closest("[data-remove]");
    if (!b) return;
    const code = b.dataset.remove;
    const s = store.get("session:" + code);
    const multi = s?.game?.solo === false;
    confirmModal(
      multi ? "Leave this game?" : "Delete this game?",
      multi
        ? "It's removed from your list only. The game carries on for everyone else, but you won't be able to rejoin from this device."
        : "Your progress in this game will be deleted for good.",
      multi ? "Leave game" : "Delete",
      () => {
        forgetGame(code);
        gamesScreen();
      },
      true,
    );
  });
  checkGames(games);
}
let homePulled = false;
/** Signed in: games from the player's other devices join the list. */
async function pullAndRedraw() {
  if (!signedIn()) return;
  const added = await pullGames();
  if (added && location.pathname === "/games") gamesScreen(true);
  if (added && (location.pathname === "/" || location.pathname === "/index.html")) homeScreen();
}

/** Drop games whose room has closed since they were last played. */
async function checkGames(games) {
  let changed = false;
  await Promise.all(
    games.map(async (s) => {
      try {
        const info = await api(`/api/rooms/${s.code}`);
        if (info.phase === "finished" && s.game) {
          store.set("session:" + s.code, { ...s, game: { ...s.game, phase: "finished" } });
          changed = true;
        }
      } catch (err) {
        if (err.status === 404) {
          forgetGame(s.code);
          changed = true;
        }
      }
    }),
  );
  if (changed && location.pathname === "/games") gamesScreen();
}

// ---------- Golf Mode (solo) ----------
export function golfSetupScreen() {
  const prefs = store.get("prefs", {});
  const s = {
    mode: prefs.mode === "eighteen" ? "eighteen" : "nine",
    difficulty: fixDiff(prefs.difficulty),
    category: fixCategory(prefs.category),
    timer: prefs.timer ?? 0,
  };
  app.innerHTML = `<section class="screen">
    ${topbar({ center: '<span class="tb-title">Solo Round</span>' })}
    <nav class="golf-options" aria-label="Solo Round options">
      <a class="go-opt" href="/golf" data-link aria-current="page" id="go-new">${icon("shuffle")}<b>New Round</b><small>Random 9 or 18</small></a>
      <a class="go-opt" href="/courses/explore" data-link id="go-explore">${icon("globe")}<b>Explore Courses</b><small>Public courses</small></a>
      <button type="button" class="go-opt" id="go-code">${icon("ticket")}<b>Enter Course Code</b><small>From a friend</small></button>
    </nav>
    <form class="card row" id="golf-code" hidden>
      <input id="gc-code" class="grow caps" maxlength="80" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Course code or link" aria-label="Course code or link">
      <button class="primary" type="submit">Open</button>
    </form>
    <p class="muted lead">A solo round against par on a freshly generated course. Each hole starts where the last one finished.</p>
    <div class="hole-pick" data-seg="mode" role="group">
      <button type="button" data-value="nine" aria-pressed="${s.mode === "nine"}"><b>9</b><span>holes</span><small>Par 50</small></button>
      <button type="button" data-value="eighteen" aria-pressed="${s.mode === "eighteen"}"><b>18</b><span>holes</span><small>Par 100</small></button>
    </div>
    <div class="card">${setupFields(s)}</div>
    <div class="cta-bar"><button class="primary block big" id="tee-off">${icon("flag")}Tee off</button></div>
  </section>`;
  bindSetupFields(app, s, (k, v) => k === "mode" && (s.mode = v));
  $("#go-code").addEventListener("click", () => {
    const f = $("#golf-code");
    f.hidden = !f.hidden;
    $("#go-code").setAttribute("aria-expanded", String(!f.hidden));
    if (!f.hidden) $("#gc-code").focus();
  });
  $("#golf-code").addEventListener("submit", (e) => {
    e.preventDefault();
    const code = courseCodeFrom($("#gc-code").value);
    if (!code) return toast("Course codes are 6 letters and numbers", "error");
    navigate(`/c/${code}`);
  });
  $("#tee-off").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    store.set("prefs", { ...prefs, ...s });
    try {
      const r = await api("/api/rooms", { name: playerName(), solo: true, settings: s });
      saveSession(r.code, r);
      navigate(`/room/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
    }
  });
}

// ---------- Play with Friends ----------
/** A 6-character course code from a code or a pasted course link. */
export function courseCodeFrom(raw) {
  const v = String(raw).trim().toUpperCase();
  return (v.match(/\/C\/([A-Z0-9]{6})/) || v.match(/^([A-Z0-9]{6})$/))?.[1] ?? null;
}

export function friendsSetupScreen() {
  const prefs = store.get("prefs", {});
  const s = {
    mode: prefs.fmode === "eighteen" ? "eighteen" : "nine",
    difficulty: fixDiff(prefs.difficulty),
    category: fixCategory(prefs.category),
    timer: prefs.ftimer ?? 120,
    format: prefs.fformat === "match" ? "match" : "stroke",
    handicap: prefs.fhcp === true,
  };
  const preset = courseCodeFrom(new URLSearchParams(location.search).get("course") ?? "");
  let source = preset ? "course" : "random";
  app.innerHTML = `<section class="screen">
    ${topbar({ center: '<span class="tb-title">Live Golf</span>' })}
    <p class="muted lead">A 9 or 18-hole round together: everyone plays the same hole at the same time. Routes and scores are revealed together.</p>
    <form class="card" id="setup">
      <div class="field"><label for="name">Your name</label>
        <input id="name" maxlength="20" autocomplete="nickname" required value="${esc(store.get("name", ""))}" placeholder="So friends know it's you"></div>
      <div class="field"><label>Holes</label>${segmented("source", ["random", "course"], source, (o) => (o === "random" ? "New holes" : "A saved course"))}</div>
      <div id="src-random" ${source === "random" ? "" : "hidden"}>
        <div class="field"><label>Holes</label>${segmented("mode", ["nine", "eighteen"], s.mode, (o) => MODE_LABEL[o])}</div>
        ${setupFields(s)}
        <p class="small muted">You can change these in the lobby.</p>
      </div>
      <div id="src-course" ${source === "course" ? "" : "hidden"}>
        <div class="field"><label for="fc-code">Course code</label>
          <input id="fc-code" class="caps" maxlength="80" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABC123" value="${esc(preset ?? "")}"></div>
        <p class="small muted">Everyone plays the course exactly as published: same actors, pars, hole order and timer. Live rounds don't change its leaderboard. <a href="/courses/explore" data-link>Explore courses</a></p>
      </div>
      <div class="field"><label>Scoring</label>${segmented("format", ["stroke", "match"], s.format, (o) => FORMAT_LABEL[o])}
        <p class="small muted hint-line" id="format-hint">${FORMAT_HINT[s.format]}</p></div>
      <div class="field" id="hcp-field" ${s.format === "match" ? "hidden" : ""}><label>Handicaps</label>${segmented("handicap", ["off", "on"], s.handicap ? "on" : "off", (o) => (o === "on" ? "Gross and net" : "Gross only"))}
        <p class="small muted hint-line">${HCP_HINT}</p></div>
      <div class="field"><button class="primary block big" type="submit">Create room</button></div>
    </form>
  </section>`;
  bindSetupFields(app, s, (k, v) => {
    if (k === "mode") s.mode = v;
    if (k === "format") {
      s.format = v;
      $("#format-hint").textContent = FORMAT_HINT[v];
      $("#hcp-field").hidden = v === "match"; // handicap match play is a later refinement
    }
    if (k === "handicap") s.handicap = v === "on";
    if (k === "source") {
      source = v;
      $("#src-random").hidden = v !== "random";
      $("#src-course").hidden = v !== "course";
    }
  });
  $("#setup").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#name").value.trim();
    if (!name) return toast("Add your name so friends know who you are", "error");
    const btn = $("#setup button[type=submit]");
    btn.disabled = true;
    try {
      store.set("name", name);
      store.set("prefs", { ...prefs, fmode: s.mode, ftimer: s.timer, fformat: s.format, fhcp: s.handicap, difficulty: s.difficulty, category: s.category });
      let course;
      if (source === "course") {
        course = courseCodeFrom($("#fc-code").value);
        if (!course) {
          btn.disabled = false;
          return toast("Course codes are 6 letters and numbers", "error");
        }
      }
      const r = await api("/api/rooms", { name, settings: s, solo: false, course });
      saveSession(r.code, r);
      navigate(`/room/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
    }
  });
}

// ---------- Quick Duel ----------
const DUEL_LABEL = { pass: "Pass & Play", live: "Same time", async: "Shared link" };
const DUEL_HINT = {
  pass: "Take turns on this device. Each player's route stays hidden until everyone has played.",
  live: "Everyone plays at once on their own phone. Share a room code; routes are revealed together.",
  async: "Send a link. Friends play whenever they like, on the same clock, and see results once all have played.",
};
const MAX_PASS = 6;
/** Quick Duel: one pairing, the same for everyone, played together, in turn on one phone, or by link. */
export function duelSetupScreen() {
  const prefs = store.get("prefs", {});
  const s = { mode: "quick", difficulty: fixDiff(prefs.difficulty), category: fixCategory(prefs.category), timer: prefs.dtimer ?? 120 };
  let style = DUEL_LABEL[prefs.dstyle] ? prefs.dstyle : "pass";
  let size = Math.min(6, Math.max(2, Number(prefs.dsize) || 2));
  const names = (prefs.dnames ?? []).slice(0, MAX_PASS);
  while (names.length < 2) names.push(names.length ? "" : store.get("name", ""));
  const nameRows = () =>
    names
      .map(
        (n, i) => `<div class="row name-row"><input class="grow" data-seat="${i}" maxlength="20" autocomplete="off" placeholder="Player ${i + 1}" value="${esc(n)}" aria-label="Player ${i + 1} name">
        ${names.length > 2 ? `<button type="button" class="icon-btn quiet" data-drop="${i}" aria-label="Remove player ${i + 1}">${icon("x")}</button>` : ""}</div>`,
      )
      .join("") + (names.length < MAX_PASS ? `<button type="button" class="small-btn ghost" id="add-seat">${icon("plus")}Add player</button>` : "");
  app.innerHTML = `<section class="screen">
    ${topbar({ center: '<span class="tb-title">Quick Duel</span>' })}
    <p class="muted lead">One challenge, the same two actors for everyone. Fewest strokes wins.</p>
    <form class="card" id="duel-setup">
      <div class="field"><label>How you'll play</label>${segmented("style", ["pass", "live", "async"], style, (o) => DUEL_LABEL[o])}
        <p class="small muted hint-line" id="style-hint">${DUEL_HINT[style]}</p></div>
      <div class="field" id="seats" ${style === "pass" ? "" : "hidden"}><label>Players</label><div id="seat-list">${nameRows()}</div></div>
      <div class="field" id="own-name" ${style === "pass" ? "hidden" : ""}><label for="d-name">Your name</label>
        <input id="d-name" maxlength="20" autocomplete="nickname" value="${esc(store.get("name", ""))}" placeholder="So friends know it's you"></div>
      <div class="field" id="d-size" ${style === "async" ? "" : "hidden"}><label>Players in the duel</label>${segmented("size", [2, 3, 4, 5, 6], size, String)}
        <p class="small muted hint-line">Results are revealed once this many have played.</p></div>
      ${setupFields(s, { per: "player" })}
      <div class="field"><button class="primary block big" type="submit">${icon("swords")}Start duel</button></div>
    </form>
  </section>`;
  const redrawSeats = () => ($("#seat-list").innerHTML = nameRows());
  bindSetupFields(app, s, (k, v) => {
    if (k === "style") {
      style = v;
      $("#style-hint").textContent = DUEL_HINT[v];
      $("#seats").hidden = v !== "pass";
      $("#own-name").hidden = v === "pass";
      $("#d-size").hidden = v !== "async";
    }
    if (k === "size") size = Number(v);
  });
  $("#duel-setup").addEventListener("input", (e) => {
    if (e.target.dataset.seat !== undefined) names[Number(e.target.dataset.seat)] = e.target.value;
  });
  $("#duel-setup").addEventListener("click", (e) => {
    if (e.target.closest("#add-seat")) {
      names.push("");
      redrawSeats();
      $(`[data-seat="${names.length - 1}"]`)?.focus();
    }
    const drop = e.target.closest("[data-drop]");
    if (drop) {
      names.splice(Number(drop.dataset.drop), 1);
      redrawSeats();
    }
  });
  $("#duel-setup").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#duel-setup button[type=submit]");
    const seats = names.map((n) => n.trim()).filter(Boolean);
    const name = $("#d-name").value.trim();
    if (style === "pass" && seats.length < 2) return toast("Add at least two players", "error");
    if (style === "pass" && new Set(seats.map((n) => n.toLowerCase())).size < seats.length) return toast("Give each player a different name", "error");
    if (style !== "pass" && !name) return toast("Add your name so friends know who you are", "error");
    btn.disabled = true;
    try {
      store.set("prefs", { ...prefs, dstyle: style, dsize: size, dnames: seats, dtimer: s.timer, difficulty: s.difficulty, category: s.category });
      if (name) store.set("name", name);
      const r = await api("/api/rooms", { name: style === "pass" ? seats[0] : name, settings: s, solo: false, duel: { style, players: size, names: seats } });
      saveSession(r.code, r);
      if (r.seats) store.set("pass:" + r.code, r.seats.map((x) => ({ playerId: x.playerId, token: x.token, name: x.name })));
      navigate(`/room/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
    }
  });
}

// ---------- Join ----------
/** Step 1: the room code. */
export function joinCodeScreen() {
  app.innerHTML = `<section class="screen">
    ${topbar({ center: '<span class="tb-title">Join a Game</span>' })}
    <p class="muted lead">Enter the 5-character room code from the host, or a 6-character course code.</p>
    <form class="card" id="code-form">
      <label for="code">Room code</label>
      <input id="code" class="code-input" maxlength="6" autocomplete="off" autocapitalize="characters" spellcheck="false" required placeholder="ABCDE" inputmode="text">
      <div class="field"><button class="primary block big" type="submit">Find game</button></div>
    </form>
  </section>`;
  $("#code").focus();
  $("#code").addEventListener("input", (e) => (e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "")));
  $("#code-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const c = $("#code").value.trim().toUpperCase();
    if (/^[A-Z0-9]{6}$/.test(c)) return navigate(`/c/${c}`);
    if (!/^[A-Z0-9]{5}$/.test(c)) return toast("Room codes are 5 letters and numbers; course codes are 6", "error");
    navigate(`/join/${c}`);
  });
}

const tryAgain = (code) => `<a class="btn block" href="/join/${esc(code)}" data-link>${icon("rotate-cw")}Check again</a>`;
const otherCode = `<a class="btn block ghost" href="/join" data-link>Enter a different code</a>`;
const home = `<a class="btn block ghost" href="/" data-link>Back to home</a>`;

/** Step 2: show what is possible for this room right now. */
export async function joinRoomScreen(code) {
  if (store.get("session:" + code)) return navigate(`/room/${code}`, true); // rejoining
  app.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Finding room ${esc(code)}…</div>`;
  let info;
  try {
    info = await api(`/api/rooms/${code}`);
  } catch (err) {
    if (err.status === 404 || err.status === 400)
      return messageScreen("Room not found", `There's no game with the code ${code}. It may have expired, or the code may be mistyped.`, otherCode + home, "search");
    return messageScreen("Can't reach 6° to the pin", "Check your connection and try again.", tryAgain(code) + home, "wifi-off");
  }
  if (info.solo) return messageScreen("That's a solo game", "This room is someone's solo round, so it can't be joined.", otherCode + home, "user");
  // A shared duel challenge takes players while it is open, until it is full.
  const openDuel = info.duel?.style === "async" && info.phase === "playing" && !info.full;
  if (info.duel && info.full && info.phase === "playing")
    return messageScreen("This duel is full", `All ${info.duel.players} places in ${info.host ?? "your friend"}'s duel have been taken.`, home, "swords");
  if (!openDuel && (info.phase === "playing" || info.phase === "reveal")) {
    return messageScreen(
      "Game in progress",
      `${info.host ?? "The host"}'s game is on ${info.settings.mode === "quick" ? `challenge ${info.hole}` : `hole ${info.hole} of ${info.holes}`}. New players can join when they start the next round.`,
      tryAgain(code) + `<a class="btn block primary" href="/" data-link>Play something while you wait</a>`,
      "hourglass",
    );
  }
  if (info.phase === "finished")
    return messageScreen("This game has finished", `If ${info.host ?? "the host"} starts another round, you'll be able to join.`, tryAgain(code) + home, "flag");
  if (info.full) return messageScreen("This room is full", `Rooms hold up to ${meta.rules.maxPlayers ?? 12} players.`, home, "ticket");

  // Waiting room: the game hasn't started, so joining is open.
  app.innerHTML = `<section class="screen">
    ${topbar({ center: '<span class="tb-title">Join a Game</span>' })}
    <div class="card invite center">
      <p class="eyebrow">You're invited to</p>
      <div class="room-code static">${esc(code)}</div>
      <p class="muted">${esc(info.host ?? "A friend")}'s ${info.duel ? "Quick Duel" : `game · ${MODE_LABEL[info.settings.mode]}`} · ${DIFF_LABEL[fixDiff(info.settings.difficulty)]}${info.settings.timer ? ` · ${timerLabel(info.settings.timer)}` : ""}</p>
      <div class="who-row">${info.names.slice(0, 8).map((n) => avatar(n, "sm")).join("")}<span class="muted small">${openDuel ? `${info.players} of ${info.duel.players} joined` : `${info.players} waiting`}</span></div>
      ${openDuel ? `<p class="small muted">Same two actors for everyone, on the same clock. You'll see the results once all ${info.duel.players} have played.</p>` : ""}
    </div>
    <form class="card" id="join">
      <label for="name">Your name</label>
      <input id="name" maxlength="20" autocomplete="nickname" required value="${esc(store.get("name", ""))}" placeholder="So friends know it's you">
      <div class="field"><button class="primary block big" type="submit">${openDuel ? "Accept challenge" : "Join game"}</button></div>
    </form>
  </section>`;
  if (!$("#name").value) $("#name").focus();
  $("#join").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#name").value.trim();
    if (!name) return toast("Add your name so friends know who you are", "error");
    const btn = $("#join button[type=submit]");
    btn.disabled = true;
    try {
      store.set("name", name);
      const r = await api(`/api/rooms/${code}/join`, { name });
      saveSession(code, r);
      navigate(`/room/${code}`);
    } catch (err) {
      // The game may have started (or filled up) since this page loaded.
      if (err.status === 400) return joinRoomScreen(code);
      toast(err.status === 404 ? "Room not found" : err.message, "error");
      btn.disabled = false;
    }
  });
}

// ---------- Daily Challenge ----------
/** Today's Daily, with the code of today's room on this device so the server can check this device played it. */
function dailyUrl() {
  const n = todayNumber();
  const code = getDaily().results[n]?.room || (store.get("daily:room")?.number === n && store.get("daily:room").code);
  return code ? `/api/daily?room=${encodeURIComponent(code)}` : "/api/daily";
}
/** Keep the server's view of today's Daily: a verified result from the account, and the names on an older local record. */
function keepDaily(d) {
  const all = getDaily();
  const r = all.results[d.number];
  if (!r && d.mine) recordDaily(d.number, { ...d.mine, start: d.start, target: d.target });
  else if (r && d.start && (!r.start || !r.target)) store.set("daily", { ...all, results: { ...all.results, [d.number]: { ...r, start: d.start, target: d.target } } });
}
/**
 * Daily bonus mini-games, played on the Daily Challenge page in any order, independently of the
 * main challenge (only the main challenge counts for the Daily streak). Each one has a section
 * mounted by `mount(el)` and a `status()` ({ solved, points }) for the invitations. Add new ones here.
 */
const DAILY_BONUS = [{ id: "screen-test", href: "/daily/bonus", status: screenTestStatus, name: "The Screen Test", blurb: "today's photo puzzle" }];
/** Compact cards above the actor cards: an optional warm-up, each opening its own screen. */
const dailyBonusCards = () => `<div class="daily-bonus" id="bonus">${DAILY_BONUS.map(
  (g) => `<a class="bonus-card" href="${g.href}" data-link id="bonus-${g.id}">
    <span class="bc-icon">${icon("puzzle")}</span>
    <span class="bc-text"><small>Daily bonus · optional warm-up</small><b>${esc(g.name)}</b><span class="bc-status" id="bs-${g.id}">Solve ${esc(g.blurb)}</span></span>
    <span class="bc-go" id="bg-${g.id}">Play</span></a>`,
).join("")}</div>`;
async function fillDailyBonus(mainDone) {
  const me = signedIn() && accountsEnabled();
  for (const g of DAILY_BONUS) {
    const s = await g.status().catch(() => null);
    const st = $(`#bs-${g.id}`), go = $(`#bg-${g.id}`);
    if (!s || !st) continue;
    $(`#bonus-${g.id}`).classList.toggle("done", s.solved);
    // Which size is solved and the PP earned, or what's on offer (points for the first size completed only).
    st.textContent = s.solved
      ? `${s.solvedSizes.join(" & ")} solved${me ? ` · +${s.earned} PP · others for fun` : ""}`
      : s.moves ? `In progress · ${s.moves} moves${me ? ` · up to +${s.points} PP` : ""}` : me ? `Easy +5 · Standard +10 · Expert +20 PP` : "Easy 3 × 3, Standard 4 × 4 or Expert 5 × 5";
    go.innerHTML = s.solved ? `${icon("check")}<span class="sr-only">Solved</span>` : s.moves ? "Continue" : "Play";
  }
  if (mainDone) bonusInvite();
}
/** After the main challenge: point to the bonus puzzles not yet played (the Daily page and the result screen). */
export async function bonusInvite(el = $("#bonus-invite"), link = false) {
  if (!el) return;
  const todo = [];
  for (const g of DAILY_BONUS) {
    const s = await g.status().catch(() => null);
    if (s && !s.solved) todo.push({ ...g, ...s });
  }
  if (!todo.length || !el.isConnected) return;
  const g = todo[0];
  const pts = signedIn() && accountsEnabled() ? ` · up to +${g.points} PP` : "";
  el.innerHTML = link
    ? `<a class="card bonus-invite" href="${g.href}" data-link>${icon("puzzle")}<span><b>Now try the Daily bonus</b><small>${esc(g.name)}: ${esc(g.blurb)}${pts}</small></span>${icon("chevron-right", "chev")}</a>`
    : `<a class="btn block field bonus-invite-btn" href="${g.href}" data-link>${icon("puzzle")}Now try the Daily bonus${pts}</a>`;
}
/** A Home Daily card badge: the challenge or the bonus, ticked when done, a play mark while still to do. */
const dtCheckInner = (done, label) =>
  `<span class="dc-mark">${icon(done ? "check" : "play")}</span><span class="dc-label">${label}</span><span class="dc-state">${done ? "Done" : "To play"}</span>`;
const dtCheck = (id, done, label) => `<span class="dt-check${done ? " done" : ""}" id="${id}">${dtCheckInner(done, label)}</span>`;
function partDone(sel, done, label) {
  const el = $(sel);
  if (!el) return;
  el.classList.toggle("done", done);
  el.innerHTML = dtCheckInner(done, label);
}

export async function dailyScreen(asked = null) {
  app.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Loading the Daily Challenge…</div>`;
  const via = new URLSearchParams(location.search).get("via");
  if (via) track("open", "daily");
  let d;
  try {
    d = await api(asked ? `/api/daily?n=${asked}` : dailyUrl());
  } catch (err) {
    // A shared link to a Daily that doesn't exist (yet) says so; it never jumps to another day.
    if (err.status === 404)
      return messageScreen(`There's no Daily #${asked}`, err.message, `<a class="btn primary block" href="/daily" data-link>${icon("calendar-days")}Play today's Daily</a>${home}`, "calendar-days");
    return messageScreen("Can't reach 6° to the pin", "Check your connection and try again.", `<a class="btn block" href="${location.pathname}" data-link>${icon("rotate-cw")}Try again</a>${home}`, "wifi-off");
  }
  if (d.number < d.today) return pastDailyScreen(d);
  dailyInfo = d;
  // A verified result from the account (signed in on another device) is this player's result here too.
  keepDaily(d);
  const mine = getDaily().results[d.number];
  // An unfinished attempt on this device carries on where it left off.
  const live = store.get("daily:room");
  if (!mine && live?.number === d.number && store.get("session:" + live.code)) return navigate(`/room/${live.code}`, true);
  const streak = currentStreak(d.number);
  // Today's actors stay hidden until the player starts: before that the cards show initials and dashes.
  // Once started or finished (this device, or the server's record of the player's room or result), names and photos.
  const start = mine?.start || d.start, target = mine?.target || d.target;
  const named = start && target;
  app.innerHTML = `<section class="screen daily">
    ${topbar({ center: `<span class="tb-title">Daily #${d.number}</span>` })}
    ${dailyBonusCards()}
    <h2 class="center">${mine ? "Today's result" : "Today's challenge"}</h2>
    ${named ? matchup(start, target, d.par) : matchup("", "", d.par, d.initials)}
    ${mine ? "" : `<button class="small-btn ghost block" id="share-challenge">${icon("send")}Send today's challenge to a friend</button>`}
    ${
      mine
        ? `<div class="card center"><p class="big-score">${mine.strokes}</p>
            <p>${mine.completed ? `${esc(scoreName(mine.strokes, mine.par))} · ${toPar(mine.strokes - mine.par)}` : "Didn't finish"}</p>
            <button class="primary block big field" id="share-daily">${icon("share-2")}Share result</button>
            <p class="small muted">Your share shows your score, not your route.</p><div id="bonus-invite"></div></div>
          ${mine.route ? `<div class="card"><h3>Your route</h3>${routeList(start || "Start", mine.route)}</div>` : ""}`
        : `<p class="small muted center">${maxTimeTag(d.timer)} Both actors are revealed when you press Play, and the clock starts. One attempt counts; everyone gets the same actors today.</p>`
    }
    <div class="card daily-meta">
      <div><b>${icon("flame")}${streak}</b><span>day streak</span></div>
      <div><b>${getDaily().maxStreak}</b><span>best streak</span></div>
      <div><b id="next-daily">–</b><span>next challenge</span></div>
    </div>
    ${dailyBoards(d.number, mine)}
    ${weekCard(d.number)}
    ${pastDailies(d.number)}
    ${mine ? "" : `<div class="cta-bar"><button class="primary block big" id="play-daily">${icon(d.started ? "circle-play" : "play")}${d.started ? "Continue today's challenge" : "Play today's challenge"}</button></div>`}
  </section>`;
  const tick = () => {
    const el = $("#next-daily");
    if (!el) return clearInterval(homeTick);
    el.textContent = fmtCountdown(d.nextAt - Date.now());
  };
  clearInterval(homeTick);
  tick();
  homeTick = setInterval(tick, 1000);
  bindDailyBoards(d.number, mine);
  fillDailyBonus(!!mine);
  $("#share-daily")?.addEventListener("click", () => shareDailyResult(d.number, named ? { ...d, start, target } : null));
  $("#share-challenge")?.addEventListener("click", () => shareDailyChallenge(d));
  $("#share-week")?.addEventListener("click", () => shareWeek(d.number));
  $("#play-daily")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await api("/api/rooms", { name: playerName(), daily: true });
      saveSession(r.code, r);
      // Opening it again carries on in the same room, on the same clock; after it's over, practice.
      if (r.resumed) toast("Back to your Daily: the clock kept running");
      else if (r.practice) toast("You've already played today's Daily: this round is practice and won't count");
      if (via) (markShared(r.code, "daily"), track("start", "daily"));
      store.set("daily:room", { number: d.number, code: r.code });
      navigate(`/room/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
    }
  });
}

/** This week's Daily results, with a share button once at least two are played. */
function weekCard(today) {
  const w = weekSummary(today);
  if (w.played < 2) return "";
  const cell = (d) =>
    !d ? "<li></li>" : `<li class="${!d.result ? "none" : resClass(d.result.strokes, d.result.par, d.result.completed, true)}"><small>#${d.n}</small><b>${d.result ? (d.result.completed ? d.result.strokes : "✕") : "–"}</b><em>${d.result?.completed ? toPar(d.result.strokes - d.result.par) : ""}</em></li>`;
  return `<div class="card week-card"><div class="row between"><h3>This week</h3><span class="small muted">${w.played} of 7 played${w.done ? ` · ${toPar(w.toPar)}` : ""}</span></div>
    <ul class="week">${w.days.map(cell).join("")}</ul>
    <button class="small-btn ghost block" id="share-week">${icon("share-2")}Share your week</button></div>`;
}

/** Earlier Dailies this player finished on this device: strokes and score against par, newest first.
 *  These are the counted (first) attempts as recorded; practice rounds of past Dailies never change them. */
function pastDailies(today) {
  const rows = Object.entries(getDaily().results)
    .map(([n, r]) => [Number(n), r])
    .filter(([n]) => n < today)
    .sort((a, b) => b[0] - a[0])
    .slice(0, 14);
  if (!rows.length) return "";
  // Each score as the in-game film strip: par frames, strokes lit green, extra strokes past par
  // added after the gold par mark. The numbers stay alongside, and the label reads it all out.
  const line = (n, r) => {
    const d = r.strokes - r.par;
    const cls = resClass(r.strokes, r.par, true, true);
    const said = r.completed ? `${r.strokes} ${r.strokes === 1 ? "stroke" : "strokes"}, ${toPar(d)} against par ${r.par}` : `Didn't finish, par ${r.par}`;
    const score = r.completed
      ? `<span class="pd-strokes">${r.strokes}</span><b class="${cls}">${toPar(d)}</b>`
      : `<span class="muted small">Didn't finish</span>`;
    return `<li><a href="/daily/${n}" data-link aria-label="Daily #${n}: ${said}"><span class="pd-num">#${n}<small class="muted">Par ${r.par}</small></span>
      <span class="hb-track pd-strip${r.completed ? "" : " dnf"}" aria-hidden="true">${filmFrames(r.completed ? r.strokes : 0, r.par)}</span><span class="pd-score">${score}</span></a></li>`;
  };
  return `<div class="card"><h3>Your Previous Scores</h3><ul class="history past-dailies">${rows.map(([n, r]) => line(n, r)).join("")}</ul></div>`;
}

/** A past Daily, opened from a shared link: that day's actors, playable as practice only. */
/**
 * Every Daily's leaderboard (Everyone, Friends or a Group), with your result against it once
 * you've played: score, to par, the best score, your place and how many are ranked. Only
 * verified first attempts rank, as on the Leaderboards page. Scores only: never anyone's route.
 */
function dailyBoards(n, mine) {
  return `${mine ? `<div class="card daily-standing" id="daily-standing" hidden></div>` : ""}
    <div class="card daily-board"><div class="row between"><h3>${icon("trophy")}Leaderboard</h3><a class="small-btn ghost" href="/leaderboards?board=daily&day=${n}" data-link>All boards</a></div>
      <div id="daily-board"></div></div>
    <div id="daily-shared"></div>`;
}
function bindDailyBoards(n, mine) {
  boardPanel($("#daily-board"), {
    board: "daily",
    key: String(n),
    empty: "No verified results for this Daily yet.",
    onLoad: (b) => {
      const el = $("#daily-standing");
      if (!el || !mine) return;
      const best = b.rows[0];
      const cell = (v, label) => `<div><b>${v}</b><span>${label}</span></div>`;
      el.innerHTML = `<div class="daily-meta">${[
        cell(mine.strokes, "your score"),
        cell(mine.completed ? toPar(mine.strokes - mine.par) : "DNF", "vs par"),
        cell(best ? best.score : "–", "best score"),
        cell(b.me ? `${b.me.rank}` : "–", "your rank"),
        cell(b.total, b.total === 1 ? "player ranked" : "players ranked"),
      ].join("")}</div>
        ${b.me ? "" : `<p class="tiny muted center">${signedIn() ? "Only your first verified attempt ranks." : "Sign in before you play to be ranked."}</p>`}`;
      el.hidden = false;
    },
  });
  sharedResults($("#daily-shared"), "daily", String(n));
}

function pastDailyScreen(d) {
  const mine = getDaily().results[d.number];
  app.innerHTML = `<section class="screen daily">
    ${topbar({ center: `<span class="tb-title">Daily #${d.number}</span>` })}
    <h2 class="center">Daily Challenge #${d.number}</h2>
    ${matchup(d.start, d.target, d.par)}
    ${mine ? `<div class="card center"><p class="eyebrow">Your result</p><p class="big-score">${mine.strokes}</p><p>${mine.completed ? `${esc(scoreName(mine.strokes, mine.par))} · ${toPar(mine.strokes - mine.par)}` : "Didn't finish"}</p></div>` : ""}
    <p class="small muted center">This Daily has finished. Play it for practice: it won't count towards your streak or Daily results.</p>
    ${dailyBoards(d.number, mine)}
    <div class="cta-bar">
      <button class="primary block big" id="practise">${icon("play")}Practise Daily #${d.number}</button>
      <a class="btn block field" href="/daily" data-link>${icon("calendar-days")}Today's Daily (#${d.today})</a>
    </div>
  </section>`;
  bindDailyBoards(d.number, mine);
  $("#practise").addEventListener("click", (e) => startChallenge(e.currentTarget, { start: d.start, target: d.target, par: d.par, difficulty: "medium", timer: 0 }));
}

// ---------- My Profile (this device only; shaped so it can move to an account later) ----------
const AVATARS = ["clapperboard", "popcorn", "star", "film", "crown", "flame", "rocket", "ghost", "drama", "trophy", "gem", "music"];
/** The profile object: versioned, so a later account sign-in can import it as is. */
export function getProfile() {
  const p = store.get("profile", {});
  return { v: 1, nickname: p.nickname ?? store.get("name", ""), avatar: AVATARS.includes(p.avatar) ? p.avatar : "clapperboard", createdAt: p.createdAt ?? Date.now() };
}
const saveProfile = (p) => (store.set("profile", p), p.nickname && store.set("name", p.nickname));

/**
 * How finished holes spread across scores. Each finished hole is in exactly one
 * band (stats.js files it once), so the bands add up to the holes finished;
 * skipped pairs and unfinished holes are never scored and so never counted.
 */
function scoringCard(s) {
  const bands = [
    ["ace", "Hole in one", s.aces],
    ["alb", "Albatross", s.condors + s.albatrosses],
    ["eagle", "Eagle", s.eagles],
    ["birdie", "Birdie", s.birdies],
    ["par", "Par", s.pars],
    ["bogey", "Bogey or worse", s.bogeys + s.worse],
  ];
  const total = bands.reduce((n, b) => n + b[2], 0);
  if (!total) return `<div class="card score-dist"><h3>Scoring</h3><p class="muted small">Finish a hole to see how your scores spread from hole in one to bogey.</p></div>`;
  const pct = (n) => (n && n * 100 < total ? "<1%" : `${Math.round((n * 100) / total)}%`);
  const under = s.aces + s.condors + s.albatrosses + s.eagles + s.birdies;
  return `<div class="card score-dist"><h3>Scoring</h3>
    <div class="sd-head">
      <div><b>${pct(under)}</b><span>Under par</span></div>
      <div><b>${pct(under + s.pars)}</b><span>Par or better</span></div>
      <div><b>${(s.strokes / s.completed).toFixed(1)}</b><span>Average strokes</span></div>
    </div>
    <div class="sd-bar" role="img" aria-label="${esc(bands.map(([, l, n]) => `${l} ${pct(n)}`).join(", "))}">${bands
      .filter((b) => b[2])
      .map(([k, l, n]) => `<i class="sd-${k}" data-n="${n}" title="${esc(l)}: ${n}"></i>`)
      .join("")}</div>
    <ul class="sd-legend">${bands.map(([k, l, n]) => `<li class="${n ? "" : "zero"}"><span class="sd-sw sd-${k}"></span><span class="sd-l">${l}</span><b>${n}</b><span class="sd-p">${pct(n)}</span></li>`).join("")}</ul>
    <p class="small muted">${total} finished ${total === 1 ? "hole" : "holes"} on this device. Skipped and unfinished holes aren't counted.</p>
  </div>`;
}

export function statsScreen() {
  const s = getStats();
  const d = getDaily();
  const p = getProfile();
  const r = rank();
  const avg = s.completed ? (s.strokes / s.completed).toFixed(1) : "–";
  const best = (m) => (s.best[m] ? `${s.best[m].strokes} (${toPar(s.best[m].toPar)})` : "–");
  const tile = (n, label) => `<div class="stat"><b>${esc(n)}</b>${esc(label)}</div>`;
  const pct = r.next ? Math.round(((r.points - r.from) / (r.next.at - r.from)) * 100) : 100;
  const form = s.recent.slice(-10);
  const formCell = (x) => `<li class="${x === null ? "dnf" : x < 0 ? "under" : x === 0 ? "even" : "over"}" title="${x === null ? "Not finished" : toPar(x)}">${x === null ? "✕" : toPar(x)}</li>`;
  const won = achievements().filter((a) => a.got).length;
  app.innerHTML = `<section class="screen profile">
    ${topbar({ center: '<span class="tb-title">My Profile</span>' })}
    <div class="card profile-head">
      <button class="profile-avatar" id="pf-avatar" aria-label="Change avatar">${icon(p.avatar)}</button>
      <div class="grow">
        <button class="profile-name" id="pf-name">${p.nickname ? esc(p.nickname) : '<span class="muted">Add a nickname</span>'}${icon("pencil")}</button>
        <p class="rank-line"><b>${esc(r.name)}</b> · ${r.points.toLocaleString()} XP</p>
        <div class="xp-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span id="xp-fill"></span></div>
        <p class="small muted">${r.next ? `${(r.next.at - r.points).toLocaleString()} XP to ${esc(r.next.name)}` : "Top rank reached"}</p>
      </div>
    </div>
    ${accountsEnabled() && signedIn() ? '<div id="pp-card"><p class="muted small">Loading your progression…</p></div><div id="rv-card"></div><div id="refer"></div><div id="st-record"></div>' : ""}
    <div id="account-card">${accountsEnabled() ? (signedIn() ? '<p class="muted small">Loading your account…</p>' : guestCard()) : '<p class="muted small">Kept on this device only. No account needed.</p>'}</div>
    <div class="card"><h3 class="small-h">${signedIn() ? "On this device" : "Your stats"}</h3><div class="stats">
      ${tile(s.completed, "Challenges finished")}
      ${tile(s.holes, "Holes played")}
      ${tile(best("nine"), "Best 9-hole round")}
      ${tile(best("eighteen"), "Best 18-hole round")}
      ${tile(currentStreak(todayNumber()), "Daily streak")}
      ${tile(d.maxStreak, "Best streak")}
      ${tile(s.wins, "Multiplayer wins")}
      ${tile(s.games, "Multiplayer games")}
    </div></div>
    ${form.length ? `<div class="card"><h3>Recent form</h3><ul class="form-strip">${form.map(formCell).join("")}</ul><p class="small muted">Your last ${form.length} challenges, against par. Newest on the right.</p></div>` : ""}
    ${scoringCard(s)}
    ${perfectCard(s)}
    <div class="card"><h3>Rounds</h3><div class="stats">
      ${tile(s.underPar, "Rounds under par")}
      ${tile(s.bogeyFree, "Bogey-free rounds")}
      ${tile(s.connections, "Connections used")}
      ${s.skips ? tile(s.skips, "Practice pairs skipped") : ""}
    </div></div>
    <div class="card" id="records-card"><h3>Records and contributions</h3>
      <p class="small muted">From the connection database, which grows with every route players submit. Records are provisional until connections are verified.</p>
      <div class="stats" id="records-stats"><p class="muted small">Loading…</p></div></div>
    <div id="my-majors"></div>
    <div class="card" id="trophies"><div class="row between"><h3>Trophies</h3><span class="small muted">${won} earned</span></div>${achievementList()}</div>
    <p class="small muted center"><a href="/credits" data-link>Actor photo credits</a></p>
  </section>`;
  progressCard($("#pp-card"));
  revealsCard($("#rv-card"));
  loadPerfect();
  screenTestRecord($("#st-record"));
  referCard($("#refer"), { record: true });
  $("#xp-fill").style.width = pct + "%"; // CSSOM, allowed by the CSP (inline style attributes are not)
  document.querySelectorAll(".sd-bar > i").forEach((el) => (el.style.flexGrow = el.dataset.n));
  bindAchievementShares($("#trophies"));
  $("#pf-name").addEventListener("click", () => {
    modal(`<h2>Nickname</h2><form id="pf-form"><div class="field"><input id="pf-input" maxlength="20" autocomplete="nickname" value="${esc(p.nickname)}" placeholder="Shown on results you share" autofocus></div>
      <div class="row"><button type="button" class="grow" data-close>Cancel</button><button class="grow primary">Save</button></div></form>`);
    $("#pf-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const nickname = $("#pf-input").value.trim().slice(0, 20);
      saveProfile({ ...p, nickname });
      if (signedIn() && nickname) saveAccountProfile({ display_name: nickname }).catch((err) => toast(err.message, "error"));
      modal(null);
      statsScreen();
    });
  });
  $("#pf-avatar").addEventListener("click", () => {
    modal(`<h2>Choose an avatar</h2><div class="avatar-grid">${AVATARS.map((a) => `<button class="${a === p.avatar ? "on" : ""}" data-av="${a}" aria-label="${a}">${icon(a)}</button>`).join("")}</div><button class="block ghost field" data-close>Close</button>`);
    $(".avatar-grid").addEventListener("click", (e) => {
      const b = e.target.closest("[data-av]");
      if (!b) return;
      const av = b.dataset.av;
      saveProfile({ ...p, avatar: av });
      modal(null);
      if (!signedIn()) return statsScreen();
      // The header changes at once; the profile is redrawn once the account has the new
      // avatar, so reloading the account can't bring back the old one.
      rememberAvatar(av);
      saveAccountProfile({ avatar: av })
        .catch((err) => toast(err.message, "error"))
        .finally(() => location.pathname === "/profile" && statsScreen());
    });
  });
  loadRecords(tile);
  $("#account-card").addEventListener("click", onAccountClick);
  if (signedIn()) showAccount(tile);
  // The four Tour Majors (signed-in players with at least one Tour result).
  if (signedIn() && accountsEnabled())
    rpcCall("tour_me", { p_year: new Date().getUTCFullYear() })
      .then((m) => {
        const el = $("#my-majors");
        if (el && (m.results?.length || m.majors?.length)) el.innerHTML = `<div class="card"><h3>The 6° Tour · Majors</h3>${majorsStrip(m.majors)}<a class="small" href="/tour?tab=history" data-link>Tour history</a></div>`;
      })
      .catch(() => {});
}

// ---------- The account on My Profile ----------
/** The Weekly Challenge beside the Daily: a compact bar, so Home stays uncluttered. */
function weeklyTile() {
  const w = thisWeek();
  if (!w) return "";
  const left = Math.max(1, Math.ceil((w.startsAt + 7 * 864e5 - Date.now()) / 864e5));
  // An unfinished weekly round on this device: Continue takes the player straight back to it.
  const open = openCourseRound(w.code);
  return `<a class="weekly-tile comp-tile" href="${open ? `/room/${esc(open.code)}` : `/c/${esc(w.code)}`}" data-link id="weekly-tile">
      <span class="dt-icon">${icon("trophy")}Week ${w.week} · ${left === 1 ? "last day" : `${left} days left`}</span>
      <span class="dt-text"><b>Weekly Challenge</b><small class="wt-name">${esc(w.name.replace(/^Weekly Challenge:\s*/i, ""))}</small>
        <small>${open?.game?.hole ? `Hole ${open.game.hole} of ${w.holes} · in progress` : `${w.holes} holes · Par ${w.par} · ${maxTime(w.timer, w.holes)}`}</small></span>
      <span class="dt-go">${open ? "Continue" : "Play"}</span></a>`;
}
const guestCard = () => `<div class="card account-cta">${icon("shield-check")}<div class="grow"><b>Playing as a guest</b>
  <p class="small muted">Your progress is kept on this device. Create a free account to keep it safe and use it on any device. Guest play stays exactly the same.</p></div>
  <button class="primary" data-act-acc="signin">Save progress</button></div>`;

let accountData = null;
async function showAccount(tile) {
  const el = $("#account-card");
  try {
    accountData = await loadAccount();
  } catch (err) {
    if (el?.isConnected) el.innerHTML = `<p class="notice small">${esc(signedIn() ? "Your account can't be reached right now. Your games still count on this device and will be added later." : err.message)}</p>`;
    return;
  }
  if (!el?.isConnected) return;
  const { profile: pf, progress: pr, games, daily } = accountData;
  const best = await bestRounds().catch(() => ({}));
  if (!el.isConnected) return;
  if (!pf || !pr) {
    // Signed in, but the account's rows aren't ready yet (e.g. just confirmed): say so, never "guest".
    el.innerHTML = `<div class="card account-card"><b>Signed in</b><p class="small muted">${esc(currentUser()?.email ?? "")} · Your account is being set up. Your games are saved.</p>
      <button class="small-btn ghost" data-act-acc="signout">${icon("log-out")}Sign out</button></div>`;
    return;
  }
  // The header shows the account's name, avatar and rank.
  const r = rank(pr.xp);
  const pct = r.next ? Math.round(((r.points - r.from) / (r.next.at - r.from)) * 100) : 100;
  $(".profile-name").innerHTML = `${esc(pf.display_name || pf.username || "Add a name")}${icon("pencil")}`;
  if (pf.avatar) ($("#pf-avatar").innerHTML = icon(pf.avatar)), rememberAvatar(pf.avatar);
  $(".rank-line").innerHTML = `<b>${esc(r.name)}</b> · ${r.points.toLocaleString()} XP`;
  $("#xp-fill").style.width = pct + "%";
  $(".profile-head .small").textContent = r.next ? `${(r.next.at - r.points).toLocaleString()} XP to ${r.next.name}` : "Top rank reached";
  const won = achievements().filter((a) => a.got).length;
  const tc = $("#trophies .row .small");
  if (tc) tc.textContent = `${won} earned`;
  $("#trophies ul").outerHTML = achievementList();
  const avg = pr.holes_completed ? (pr.strokes_completed / pr.holes_completed).toFixed(1) : "–";
  const round = (g) => (g ? `${g.strokes} (${toPar(g.strokes - g.par)})` : "–");
  const modeName = { quick: "Practice", daily: "Daily", golf: "Golf round", duel: "Quick Duel", live_golf: "Live golf", match: "Match play", course: "Course" };
  const since = new Date(pf.created_at).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  if (pf.username) store.set("account:username", pf.username);
  el.innerHTML = `<div class="card account-card">
      <div class="row between"><div><b>${pf.username ? "@" + esc(pf.username) : '<span class="muted">No username yet</span>'}</b>
        <p class="small muted">${esc(currentUser()?.email ?? "")} · member since ${esc(since)}${pf.country ? ` · ${esc(countryName(pf.country))}` : ""}</p></div>
        <button class="small-btn" data-act-acc="edit">${icon("pencil")}Edit</button></div>
      <p class="small muted">${pf.is_public ? `${icon("globe")} Leaderboards can show your username, name, avatar${pf.show_country ? ", country" : ""} and XP.` : `${icon("lock")} You won't appear on leaderboards.`}
        ${pf.discoverable === false ? "Players can't find you by username." : "Players can find you by username."}
        Stats visible to ${({ public: "everyone", friends: "friends only", private: "only you" })[pf.stats_visibility ?? "public"]}. Your e-mail is never shown.</p>
      <div class="row">${pf.username ? `<a class="small-btn" href="/u/${esc(pf.username)}" data-link>${icon("eye")}View my public profile</a>` : ""}
        <button class="small-btn ghost" data-act-acc="signout">${icon("log-out")}Sign out</button></div>
    </div>
    <div class="card"><h3 class="small-h">Your account</h3><div class="stats">
      ${tile(pr.holes_completed, "Challenges finished")}
      ${tile(avg, "Average strokes")}
      ${tile(round(best.nine), "Best 9-hole round")}
      ${tile(round(best.eighteen), "Best 18-hole round")}
      ${tile(pr.daily_streak, "Daily streak")}
      ${tile(pr.best_streak, "Best streak")}
      ${tile(pr.multiplayer_wins, "Multiplayer wins")}
      ${tile(pr.multiplayer_games, "Multiplayer games")}
    </div>${pr.imported_xp ? `<p class="small muted">Includes ${pr.imported_xp.toLocaleString()} XP brought in from guest play. Imported results never count on leaderboards.</p>` : ""}</div>
    ${games.length ? `<div class="card"><h3 class="small-h">${icon("history")} Recent games</h3><ul class="history">${games
      .map((g) => `<li><span>${esc(modeName[g.mode] ?? g.mode)}${g.daily_number ? ` #${g.daily_number}` : ""}${g.course_code ? ` · ${esc(g.course_code)}` : ""}${g.outcome ? ` · ${esc(g.outcome)}` : ""}</span>
        <b class="${resClass(g.strokes, g.par, g.completed)}">${g.completed ? `${g.strokes} (${toPar(g.strokes - g.par)})` : "DNF"}</b></li>`)
      .join("")}</ul></div>` : ""}
    ${daily.some((d) => d.verification === "imported") ? `<p class="small muted">${daily.filter((d) => d.verification === "imported").length} Daily results imported from this or another device.</p>` : ""}`;
}

const COUNTRIES = (() => {
  try {
    const dn = new Intl.DisplayNames(undefined, { type: "region" });
    const out = [];
    for (let a = 65; a <= 90; a++)
      for (let b = 65; b <= 90; b++) {
        const c = String.fromCharCode(a, b);
        const n = dn.of(c);
        if (n && n !== c && !/Unknown/i.test(n)) out.push([c, n]);
      }
    return out.sort((x, y) => x[1].localeCompare(y[1]));
  } catch {
    return [];
  }
})();
const countryName = (c) => COUNTRIES.find(([k]) => k === c)?.[1] ?? c;

function onAccountClick(e) {
  const b = e.target.closest("[data-act-acc]");
  if (!b) return;
  if (b.dataset.actAcc === "signin") return signInModal();
  if (b.dataset.actAcc === "edit") return editAccountModal();
  if (b.dataset.actAcc === "signout") return signOut(), statsScreen();
}

function editAccountModal() {
  const pf = accountData?.profile ?? {};
  modal(`<h2>Your account</h2>
    <form id="acc-form" class="stack">
      <div><label for="acc-user">Username</label><input id="acc-user" maxlength="20" pattern="[a-z0-9_]{3,20}" autocapitalize="off" autocomplete="username" value="${esc(pf.username ?? "")}" placeholder="3–20 letters, numbers or _">
        <small class="muted">Lower case. Friends find you by it.</small></div>
      <div><label for="acc-name">Display name</label><input id="acc-name" maxlength="30" value="${esc(pf.display_name ?? "")}" required></div>
      <div><label for="acc-country">Country <span class="muted">(optional)</span></label><select id="acc-country"><option value="">Not set</option>${COUNTRIES.map(([c, n]) => `<option value="${c}" ${pf.country === c ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>
      <label class="check"><input type="checkbox" id="acc-public" ${pf.is_public !== false ? "checked" : ""}> Show me on leaderboards (username, name, avatar, XP)</label>
      <label class="check"><input type="checkbox" id="acc-showc" ${pf.show_country !== false ? "checked" : ""}> Show my country</label>
      <label class="check"><input type="checkbox" id="acc-disc" ${pf.discoverable !== false ? "checked" : ""}> Let players find me by username</label>
      <div><label for="acc-stats">Who can see my stats and recent games</label><select id="acc-stats" class="select">${[["public", "Everyone"], ["friends", "Friends only"], ["private", "Only me"]]
        .map(([v, l]) => `<option value="${v}" ${(pf.stats_visibility ?? "public") === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="row"><button type="button" class="grow" data-close>Cancel</button><button class="grow primary">Save</button></div>
    </form>
    <div class="row field"><button class="grow ghost" id="acc-out">${icon("log-out")}Sign out</button><button class="grow ghost danger-text" id="acc-del">${icon("trash-2")}Delete account</button></div>`);
  $("#acc-user").addEventListener("input", (e) => (e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "")));
  $("#acc-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fields = {
      username: $("#acc-user").value || null,
      display_name: $("#acc-name").value.trim(),
      country: $("#acc-country").value || null,
      is_public: $("#acc-public").checked,
      show_country: $("#acc-showc").checked,
      discoverable: $("#acc-disc").checked,
      stats_visibility: $("#acc-stats").value,
    };
    try {
      await saveAccountProfile(fields);
      saveProfile({ ...getProfile(), nickname: fields.display_name });
      modal(null);
      toast("Saved", "good");
      statsScreen();
    } catch (err) {
      toast(err.message, "error");
    }
  });
  $("#acc-out").addEventListener("click", () => (signOut(), modal(null), statsScreen()));
  $("#acc-del").addEventListener("click", () => deleteAccountModal(() => statsScreen()));
}
/** Perfect Connections: matching the shortest known route, apart from golf scoring. */
const perfectTiles = (p) => {
  const pct = p.eligible ? Math.round((100 * p.total) / p.eligible) : 0;
  const t = (n, label) => `<div class="stat"><b>${esc(n)}</b>${esc(label)}</div>`;
  return `${t(p.total.toLocaleString(), "Perfect Connections")}${t(p.eligible ? `${pct}%` : "–", "Of eligible holes")}${t(p.best, "Longest streak")}`;
};
function perfectCard(s) {
  return `<div class="card perfect-card" id="perfect-card"><div class="row between"><h3>${icon("sparkles")}Perfect Connections</h3>${
    s.perfectStreak > 1 ? `<span class="small gold-text">${s.perfectStreak} in a row</span>` : ""}</div>
    <div class="stats" id="perfect-stats">${perfectTiles({ total: s.perfect, eligible: s.perfectEligible, best: s.perfectBest })}</div>
    <p class="small muted">A Perfect Connection matches the shortest route our film records can verify. Each pairing counts once, on your first finished, fully verified route, and it's separate from your golf scores.</p></div>`;
}
/** Signed in: the account's figures (recorded by the server, across devices). */
async function loadPerfect() {
  if (!signedIn()) return;
  const p = await rpcCall("my_perfect_stats").catch(() => null);
  const el = $("#perfect-stats");
  if (p && el?.isConnected) el.innerHTML = perfectTiles({ total: p.total, eligible: p.eligible, best: p.best_streak });
}

async function loadRecords(tile) {
  const el = $("#records-stats");
  try {
    const r = await api("/api/me/records");
    saveRecordsCache(r);
    checkUnlocks();
    if (!el.isConnected) return;
    el.innerHTML = [
      tile(r.personalBests, "Personal bests set"),
      tile(r.recordsHeld, "Community records held"),
      tile(r.recordsMatched, "Records matched"),
      tile(r.newConnections, "New connections found"),
      tile(r.firstRoutes, "First routes recorded"),
      tile(r.connections, "Connections submitted"),
    ].join("");
  } catch {
    if (el.isConnected) el.innerHTML = `<p class="muted small">Records aren't available right now. Your games still count and will show here later.</p>`;
  }
}
