// Everything shown inside a game room: lobby, play, waiting, results and
// final standings, for solo, multiplayer, Quick Play and the Daily Challenge.
import { isTourCode } from "./tour.js";
import {
  $,
  api,
  app,
  withRef,
  avatar,
  bindSegmented,
  categories,
  categoryLabel,
  celebrate,
  confirmModal,
  DAILY_EPOCH,
  DAY_MS,
  DIFF_LABEL,
  esc,
  fixDiff,
  fmtClock,
  fmtCountdown,
  icon,
  matchup,
  meta,
  MODE_LABEL,
  modal,
  navigate,
  norm,
  parClass,
  holeKind,
  resClass,
  routeList,
  scoreName,
  scoreTier,
  segmented,
  setHomeGuard,
  sfx,
  alreadyPlayed,
  store,
  timerLabel,
  toast,
  topbar,
  toPar,
  clockTime,
  maxTimeTag,
  maxTime,
  holesOf,
} from "./core.js";

import { enterRoom, leaveRoom, messageScreen, nameOf, now, room, saveSession, send, setRoomHooks } from "./conn.js";
import { builderActions, holeBar, isSavedRoute, loadBuild, refreshBuilder, renderBuilder, submitBar, watchMatchup } from "./builder.js";
import { roomScorecard } from "./scorecard.js";
import { rememberCourse, visHint, visibilityField, markPlayed } from "./courses.js";
import { currentStreak, recordDaily, recordFinish, recordHole, recordSkip } from "./stats.js";
import {
  challengeCourse,
  challengeFriend,
  checkUnlocks,
  shareDailyResult as shareDailySheet,
  shareQuickResult,
  shareScorecard,
  shareStreak,
  STREAK_MILESTONES,
  takeFirstChallenge,
  versusLine,
} from "./social.js";
import { shareButtons, sharedSource, track } from "./share.js";
import { claimResult, rpcCall, saveNudge, signedIn, syncGame } from "./account.js";
import { bonusInvite } from "./home.js";
import { netRound, roundPoints } from "./progress.js";
import { inviteFriendsToRoom, lobbyInvites } from "./clubhouse.js";

const secsOf = (r) => (typeof r.ms === "number" ? Math.round(r.ms / 1000) : null);
const byScoreThenTime = (a, b) => a.strokes - b.strokes || (a.secs ?? Infinity) - (b.secs ?? Infinity) || 0;

const isGolf = (v) => v.room.settings.mode !== "quick";
const isDaily = (v) => Boolean(v.room.daily);
const unit = (v) => (isGolf(v) ? "hole" : "challenge");
const seenPlayers = new Set();
const openRoutes = new Set();
const played = new Set(); // results already celebrated
/** The cue for a hole result: under par, par, or over par (and unfinished). */
const TIER_SOUND = { great: "under", good: "under", par: "par", over: "over", bad: "over" };

// ---------- Rendering entry point ----------

function screenKey(v) {
  const r = v.room;
  if (r.phase === "playing")
    return `play:${r.round}:${v.current.number}:${v.current.start}>${v.current.target}:${v.mine.submitted ? 1 : 0}:${v.current.turn?.begun === false ? 0 : 1}:${v.you.id}`;
  if (r.phase === "reveal") return `reveal:${r.round}:${v.current.number}`;
  return `${r.phase}:${r.round}`;
}

export function renderRoom(force = false) {
  const v = room.view;
  if (!v) return;
  // Solo games skip the lobby and start straight away.
  if (v.room.solo && v.room.phase === "lobby" && v.you.isHost && !room.autoStarted) {
    room.autoStarted = true;
    send({ type: "start", challenge: takeFirstChallenge(v.room.code) ?? { kind: "random" } });
    app.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Setting up your ${isDaily(v) ? "Daily Challenge" : unit(v)}…</div>`;
    return;
  }
  if (v.room.phase === "playing") Object.assign(challengeDraft, { start: "", target: "" });
  if (v.room.phase !== "lobby") room.autoStarted = false;
  // Pass & Play: between turns the first player holds the phone, with the host's controls.
  const seats = passSeats();
  if (seats && v.room.phase !== "playing" && v.you.id !== seats[0].playerId) return switchSeat(seats[0]);

  noteGame(v);
  const key = screenKey(v);
  // While playing, live updates (other players, timers) never redraw the builder.
  if (!force && key === room.screenKey && v.room.phase === "playing") return updatePlayLive();
  const same = key === room.screenKey;
  const scrollKeep = same ? window.scrollY : 0;
  const active = document.activeElement;
  const focusId = same && active?.id ? active.id : null;
  const caret = focusId ? active.selectionStart : null;
  room.screenKey = key;
  // A friend invited from the Clubhouse gets the invite once this game exists.
  if (v.you.isHost && !v.room.solo && !v.room.daily) lobbyInvites(v.room.code, roomModeName(v), hcpOn(v.room.settings));

  if (v.room.phase === "lobby") lobbyScreen(v);
  else if (v.room.phase === "playing")
    v.current.held ? heldScreen(v) : v.current.turn?.begun === false ? turnScreen(v) : v.mine.submitted ? (seats ? passScreen(v) : waitingScreen(v)) : playScreen(v);
  else if (v.room.phase === "reveal") isDaily(v) ? dailyResultScreen(v) : revealScreen(v, same);
  else finalScreen(v);

  window.scrollTo(0, scrollKeep);
  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) {
      el.focus({ preventScroll: true });
      try {
        if (caret !== null) el.setSelectionRange(caret, caret);
      } catch {}
    }
  }
}

setRoomHooks({
  render: renderRoom,
  path: showPath,
  gone(reason, code) {
    if (reason === "removed") return messageScreen("You were removed from the game", `The host removed you from room ${code}.`, undefined, "log-out");
    if (reason === "expired") return messageScreen("This game has ended", "The room closed after a long time without play.", undefined, "film");
    return messageScreen("Game not found", `Room ${code} no longer exists.`, undefined, "search");
  },
});

/**
 * Remember what this game looks like (mode, progress, score) on this
 * device, for the Continue a game list. Nothing here is sent anywhere.
 */
function noteGame(v) {
  const key = "session:" + room.code;
  const s = store.get(key);
  if (!s) return;
  const mine = (v.leaderboard || []).find((r) => r.id === v.you.id);
  const game = {
    mode: v.room.settings.mode,
    solo: v.room.solo,
    daily: v.room.daily || null,
    course: v.room.course || null,
    phase: v.room.phase,
    hole: v.current?.number ?? 0,
    holes: v.room.totalHoles || 0,
    strokes: mine?.strokes ?? 0,
    toPar: mine?.toPar ?? 0,
    played: mine ? mine.holes.filter((h) => h !== null && h !== undefined).length : 0,
    players: v.players.length,
    host: nameOf(v.room.hostId),
    submitted: Boolean(v.mine?.submitted),
  };
  if (JSON.stringify(game) !== JSON.stringify(s.game)) {
    store.set(key, { ...s, game, at: Date.now() });
    // Registered players can carry on from another device. Only meaningful changes reach here.
    syncGame(room.code);
  }
}

/**
 * Home during a game: nothing is lost, but say what happens while away.
 * Returns true when it has taken over the navigation.
 */
setHomeGuard((to = "/") => {
  const v = room.view;
  if (!v || v.room.phase !== "playing" || v.mine.submitted) return false;
  const notes = [];
  if (v.current.deadline) notes.push("The timer keeps running. If it runs out, your best saved route is submitted for you.");
  if (!v.room.solo)
    notes.push(
      v.current.deadline
        ? "The game carries on without you, on the same timer as everyone else."
        : "The others will wait for your route, or the host can end the hole without you.",
    );
  modal(`<h2>Leave for now?</h2>
    <p>Your progress is saved on this device. Pick it up any time from <b>Continue a game</b> on the home screen.</p>
    ${notes.map((n) => `<p class="muted small">${esc(n)}</p>`).join("")}
    <div class="row"><button class="grow" data-close>Stay</button><button class="grow primary" id="m-ok">${to === "/" ? "Go home" : "Leave for now"}</button></div>`);
  $("#m-ok").addEventListener("click", () => {
    modal(null);
    navigate(to);
  });
  return true;
});

function hostNotice(v) {
  if (v.room.solo || v.you.isHost || v.room.hostConnected || passSeats()) return "";
  return `<div class="notice row between"><span>${esc(nameOf(v.room.hostId))} (host) has disconnected.</span>
    <button class="small-btn" data-act="claimHost">Take over</button></div>`;
}

/** Solo practice (not a duel, Daily or course): How to play stays one tap away. */
const practising = (v) => v.room.solo && v.room.settings.mode === "quick" && !isDaily(v) && !v.room.duel;
/** The opening hole of a player's first practice, completed: welcome them and offer what's next. */
function firstPracticeCard(v, n, mine) {
  if (!practising(v) || n !== 1 || store.get("fp:code") !== v.room.code || mine?.status !== "completed") return "";
  if (!store.get("fp:done")) {
    store.set("fp:done", true);
    if (signedIn()) rpcCall("mark_first_practice").catch(() => {});
  }
  return `<div class="card fp-done" id="fp-done"><h3>${icon("star")}Congratulations on your first hole!</h3>
    <p>You've connected the stars. Ready for more? Practice plays at your own settings from now on.</p>
    <div class="row"><a class="btn primary grow" href="/quick" data-link id="fp-more">${icon("zap")}Another practice hole</a>
      <a class="btn ghost grow" href="/daily" data-link id="fp-daily">${icon("calendar-days")}Daily Challenge</a></div></div>`;
}

function roomTopbar(v) {
  let center = "";
  if (v.current && v.room.phase !== "lobby") {
    if (v.room.duel) center = `<span class="tb-title">Quick Duel${v.current.number > 1 ? `<small> · ${v.current.number}</small>` : ""}</span>`;
    else if (isDaily(v)) center = `<span class="tb-title">Daily #${v.room.daily}</span>`;
    else if (isGolf(v)) center = `<span class="tb-title">Hole ${v.current.number}<small> of ${v.room.totalHoles}</small></span>`;
    else center = `<span class="tb-title">Challenge ${v.current.number}</span>`;
  }
  // The hole's clock lives in the header, which stays on screen however far the route scrolls.
  if (center && v.current.deadline && v.room.phase === "playing") center += `<span class="pill timer tb-clock" data-timer>–:––</span>`;
  const card =
    v.room.phase !== "lobby" && isGolf(v) && !isDaily(v)
      ? `<button class="small-btn ghost card-btn" data-act="scorecard" aria-label="Scorecard">${icon("clipboard-list")}<span>Card</span></button>`
      : practising(v)
        ? `<a class="icon-btn how-mini" href="/how" data-link aria-label="How to play">${icon("circle-help")}</a>`
        : "";
  return topbar({ center, right: card, compact: true });
}

// ---------- Actions ----------

app.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (!b || !room.view) return;
  const id = b.dataset.id;
  const actions = {
    ...builderActions,
    inviteFriends: () => inviteFriendsToRoom(room.view.room.code, roomModeName(room.view)),
    start: () => send({ type: "start" }),
    advance: () => send({ type: "advance" }),
    endHole: () =>
      confirmModal(`End this ${unit(room.view)} now?`, "Players who haven't submitted get their best saved route, or the penalty.", "End it", () => send({ type: "endHole" })),
    playAgain: () => send({ type: "playAgain" }),
    claimHost: () => send({ type: "claimHost" }),
    remove: () => confirmModal(`Remove ${nameOf(id)}?`, "They will be taken out of the game.", "Remove", () => send({ type: "remove", playerId: id }), true),
    makeHost: () => confirmModal(`Make ${nameOf(id)} the host?`, "They will control the game.", "Make host", () => send({ type: "transferHost", playerId: id })),
    dispute: () => send({ type: "dispute", playerId: id }),
    uphold: () => send({ type: "resolve", playerId: id, decision: "upheld" }),
    reject: () => send({ type: "resolve", playerId: id, decision: "rejected" }),
    adjust: () => adjustModal(id),
    scorecard: () => modal(`<div class="row between modal-head"><h2>Scorecard</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>${roomScorecard(room.view)}`, "wide"),
    randomChallenge: () => sendChallenge({ kind: "random" }),
    customChallenge: () => customChallenge(),
    dice: () => rollActor(b.dataset.for),
    endSession: () =>
      room.view.room.solo
        ? send({ type: "endSession" })
        : confirmModal("End the session?", "Everyone will see the final standings.", "End session", () => send({ type: "endSession" })),
    copyCode: () => copyText(room.code, "Room code copied"),
    copyLink: () => copyText(inviteUrl(), "Invite link copied"),
    share: () => shareInvite(),
    shareDaily: () => shareDaily(),
    giveUp: () => giveUpModal(),
    swapPair: () => swapPair(b.dataset.skip === "true"),
    shareCourse: () => shareCourseModal(),
    shareResult: () => shareQuickResult(room.view),
    challengeFriend: () => challengeFriend(room.view),
    shareCard: () => shareScorecard(room.view),
    challengeCourse: () => challengeCourse(room.view, shareCourseModal),
    shareStreak: () => shareStreak(currentStreak(room.view.room.daily), room.view.room.daily),
    beginTurn: () => send({ type: "begin" }),
    passNext: () => switchSeat(passSeats()?.find((x) => x.playerId === b.dataset.id)),
  };
  const fn = actions[b.dataset.act];
  if (fn) fn(b);
});

// Keep track of which routes are expanded on the results screen.
app.addEventListener(
  "toggle",
  (e) => {
    const d = e.target;
    if (d.tagName === "DETAILS" && d.dataset.pid) d.open ? openRoutes.add(d.dataset.pid) : openRoutes.delete(d.dataset.pid);
  },
  true,
);

function adjustModal(id) {
  const max = room.view.room.rules.incompletePenalty;
  modal(`<h2>Correct ${esc(nameOf(id))}'s score</h2>
    <label for="m-strokes">Strokes for this ${unit(room.view)} (1–${max})</label>
    <input id="m-strokes" type="number" inputmode="numeric" min="1" max="${max}" value="">
    <div class="row field"><button class="grow" data-close>Cancel</button><button class="grow primary" id="m-ok">Save score</button></div>`);
  $("#m-ok").addEventListener("click", () => {
    const n = Number($("#m-strokes").value);
    if (!Number.isInteger(n) || n < 1 || n > max) return toast(`Enter a number from 1 to ${max}`, "error");
    modal(null);
    send({ type: "resolve", playerId: id, decision: "adjusted", strokes: n });
  });
}

/** Solo Quick Play: a new pair with the same settings. A skip is counted on its own and earns nothing. */
function swapPair(skip) {
  const go = () => {
    if (skip) recordSkip();
    send({ type: "shuffle", skip });
  };
  if (!skip) return go();
  confirmModal("Skip this pair?", "You'll get a new pair with the same settings. Skipped pairs aren't scored and earn no XP.", "Skip", go);
}

function giveUpModal() {
  const v = room.view;
  const saved = v.mine.saved;
  const pen = v.room.rules.incompletePenalty;
  modal(`<h2>Give up this ${unit(v)}?</h2>
    <p class="muted">You'll take the ${pen}-stroke penalty.</p>
    ${saved ? `<p>You have a saved route of <b>${saved.length}</b> stroke${saved.length === 1 ? "" : "s"}. Submit that instead?</p>` : ""}
    <div class="stack">
      ${saved ? `<button class="primary block" id="m-saved">Submit saved route (${saved.length})</button>` : ""}
      <button class="danger block" id="m-giveup">Give up (${pen} strokes)</button>
      <button class="block" data-close>Keep playing</button>
    </div>`);
  $("#m-giveup").addEventListener("click", () => {
    modal(null);
    send({ type: "giveUp" });
  });
  $("#m-saved")?.addEventListener("click", () => {
    modal(null);
    send({ type: "submit" });
  });
}

// ---------- Invites ----------
const inviteUrl = () => withRef(`${location.origin}/join/${room.code}`);
async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    modal(`<h2>Copy this</h2><input readonly value="${esc(text)}" id="m-copy"><div class="field"><button class="block" data-close>Done</button></div>`);
    $("#m-copy").select();
  }
}
async function shareInvite() {
  try {
    await navigator.share({ title: "Play 6° to the pin with me", text: `Join my 6° to the pin game! Room code ${room.code}`, url: inviteUrl() });
  } catch {}
}
function qrImage(text) {
  try {
    const qr = window.qrcode(0, "M");
    qr.addData(text);
    qr.make();
    return `<img alt="QR code for the invite link" src="${qr.createDataURL(6, 2)}">`;
  } catch {
    return "";
  }
}

// ---------- Lobby ----------
function settingsChips(s) {
  return `<div class="chips">
    <span class="chip">${icon(s.mode === "quick" ? "zap" : "flag")}${MODE_LABEL[s.mode]}</span>
    <span class="chip">${icon("sliders-horizontal")}${DIFF_LABEL[fixDiff(s.difficulty)]}</span>
    ${s.category && s.category !== "all" ? `<span class="chip">${icon("users")}${esc(categoryLabel(s.category))}</span>` : ""}
    <span class="chip">${icon("timer")}${s.timer ? timerLabel(s.timer) : "No timer"}</span>
    <span class="chip">${icon("clock")}${maxTime(s.timer, holesOf(s))}</span>
    ${s.format === "match" && s.mode !== "quick" ? `<span class="chip">${icon("swords")}Match play</span>` : ""}
    ${hcpOn(s) ? `<span class="chip">${icon("award")}With handicaps</span>` : ""}</div>`;
}

// ---------- Match play ----------
export const FORMAT_LABEL = { stroke: "Stroke play", match: "Match play" };
export const FORMAT_HINT = {
  stroke: "Fewest strokes over the round wins. Any number of players.",
  match: "Two players. Each hole is won by the fewer strokes (1 point) or halved (½ each). Most holes won takes the match.",
};
export const HCP_HINT = "Net results use each signed-in player's 6° Handicap, locked when the round starts (full for 18 holes, half for 9). Gross scores are always shown too.";
const hcpOn = (s) => s.handicap && s.format !== "match" && s.mode !== "quick";
const half = (n) => (n % 1 ? `${Math.floor(n) || ""}½` : String(n));
/** What happened on one hole of a match, from the viewer's side. */
function matchHoleLine(m, number) {
  const h = m.holes.find((x) => x.number === number);
  if (!h) return "";
  const name = (id) => m.players.find((p) => p.id === id)?.name ?? "";
  return h.winner === "halved" ? `Hole ${number} halved` : `${esc(name(h.winner))} wins hole ${number}`;
}
/** The match standing: status, points, holes won, lost and halved, and a strip of hole results. */
function matchCard(v, { line = "" } = {}) {
  const m = v.match;
  if (!m) return "";
  const done = m.result;
  const left = m.remaining;
  const sub = done
    ? left
      ? `Decided after hole ${done.decidedAt}. ${left} hole${left === 1 ? "" : "s"} left to play for the record.`
      : done.winner
        ? "Final result"
        : "All square after the last hole: a draw."
    : m.played
      ? `${left} hole${left === 1 ? "" : "s"} to play`
      : `${left} holes to play`;
  const rows = m.players
    .map((p) => {
      const lost = m.won[m.players.find((x) => x.id !== p.id).id];
      return `<tr class="${p.id === v.you.id ? "me" : ""} ${done?.winner === p.id ? "winner-row" : ""}"><td class="name">${avatar(p.name, "sm")}<span>${esc(p.name)}</span></td>
        <td><b>${half(m.points[p.id])}</b></td><td>${m.won[p.id]}</td><td>${lost}</td><td>${m.halved}</td></tr>`;
    })
    .join("");
  const total = m.played + m.remaining;
  const strip = Array.from({ length: total }, (_, i) => {
    const h = m.holes.find((x) => x.number === i + 1);
    if (!h) return `<i class="mh" title="Hole ${i + 1}">${i + 1}</i>`;
    if (h.winner === "halved") return `<i class="mh halved" title="Hole ${i + 1} halved">½</i>`;
    const first = h.winner === m.players[0].id;
    return `<i class="mh ${first ? "p1" : "p2"}" title="Hole ${i + 1}: ${esc(m.players[first ? 0 : 1].name)}">${esc(initial(m.players[first ? 0 : 1].name))}</i>`;
  }).join("");
  return `<div class="card match-card" id="match-card">
    <p class="eyebrow">${icon("swords")}Match play</p>
    <h3 class="match-status">${esc(done ? done.text : m.status)}</h3>
    <p class="small muted">${line ? `${line} · ` : ""}${sub}</p>
    <table class="standings match-table"><thead><tr><th class="name">Player</th><th>Points</th><th>Won</th><th>Lost</th><th>Halved</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="match-strip" aria-label="Hole by hole">${strip}</div>
  </div>`;
}
const initial = (name) => (String(name).trim()[0] || "?").toUpperCase();
/** One line for the play screen: the match standing before this hole. */
const matchLine = (v) =>
  v.match ? `<p class="match-line">${icon("swords")}<span>${esc(v.match.result ? v.match.result.text : v.match.status)}</span>${v.match.result ? "" : `<small>${v.match.remaining} to play</small>`}</p>` : "";

const roomModeName = (v) => (v.room.duel ? "Quick Duel" : v.room.course ? v.room.course.name : v.room.settings.format === "match" ? "Match play" : v.room.settings.mode === "quick" ? "Practice" : "Golf round");
function lobbyScreen(v) {
  const isHost = v.you.isHost;
  const s = v.room.settings;
  const players = v.players
    .map((p) => {
      const fresh = !seenPlayers.has(p.id);
      seenPlayers.add(p.id);
      return `<li class="${fresh ? "joined" : ""}">${avatar(p.name, "sm")}
      <span class="grow">${esc(p.name)}${p.id === v.you.id ? ' <span class="muted">(you)</span>' : ""}</span>
      ${p.isHost ? `<span class="tag">${icon("crown")}Host</span>` : ""}
      ${p.connected ? "" : '<span class="tag wait">Away</span>'}
      ${isHost && p.id !== v.you.id ? `<button class="icon-btn small" data-act="makeHost" data-id="${esc(p.id)}" aria-label="Make ${esc(p.name)} host">${icon("crown")}</button><button class="icon-btn small quiet" data-act="remove" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${icon("x")}</button>` : ""}</li>`;
    })
    .join("");
  const onCourse = v.room.course;
  const settingsBlock = onCourse
    ? `<div class="card" id="lobby-course"><h3>${icon("map")} ${esc(onCourse.name)}</h3>
        <div class="chips"><span class="chip">${icon("flag")}${MODE_LABEL[s.mode]}</span><span class="chip">${icon("timer")}${s.timer ? timerLabel(s.timer) : "No timer"}</span><span class="chip">${icon("clock")}${maxTime(s.timer, holesOf(s))}</span>${hcpOn(s) ? `<span class="chip">${icon("award")}With handicaps</span>` : ""}</div>
        <p class="muted small">Saved course ${esc(onCourse.code)}: its actors, pars, hole order and timer, exactly as published.</p></div>`
    : isHost
    ? `<details class="card settings-card" ${s.mode === "quick" ? "" : "open"}><summary><h3>Game settings</h3>${settingsChips(s)}</summary>
        <div class="field"><label>Game</label>${segmented("mode", ["quick", "nine", "eighteen"], s.mode, (o) => MODE_LABEL[o])}</div>
        <div class="field"><label>Difficulty</label>${segmented("difficulty", ["easy", "medium", "hard"], fixDiff(s.difficulty), (o) => DIFF_LABEL[o])}</div>
        <div class="field"><label for="setup-category">Actors</label><select id="setup-category" class="select">${categories()
          .map((c) => `<option value="${esc(c.id)}" ${c.id === (s.category ?? "all") ? "selected" : ""}>${esc(c.label)}</option>`)
          .join("")}</select></div>
        <div class="field"><label>Timer per ${s.mode === "quick" ? "challenge" : "hole"}</label>${segmented("timer", meta.rules.timerOptions, s.timer, timerLabel)}</div>
        ${s.mode === "quick" ? "" : `<div class="field"><label>Scoring</label>${segmented("format", ["stroke", "match"], s.format ?? "stroke", (o) => FORMAT_LABEL[o])}
          <p class="small muted hint-line">${FORMAT_HINT[s.format ?? "stroke"]}</p></div>
          ${s.format === "match" ? "" : `<div class="field"><label>Handicaps</label>${segmented("handicap", ["off", "on"], s.handicap ? "on" : "off", (o) => (o === "on" ? "Gross and net" : "Gross only"))}
          <p class="small muted hint-line">${HCP_HINT}</p></div>`}`}
      </details>`
    : `<div class="card"><h3>Game settings</h3>${settingsChips(s)}</div>`;
  app.innerHTML = `<section class="screen lobby">
    ${topbar({ center: '<span class="tb-title">Lobby</span>' })}
    ${hostNotice(v)}
    <div class="card invite center">
      <p class="eyebrow">Room code · tap to copy</p>
      <button class="room-code" data-act="copyCode" aria-label="Room code ${esc(v.room.code.split("").join(" "))}. Tap to copy.">${esc(v.room.code)}</button>
      <div class="qr">${qrImage(inviteUrl())}</div>
      <div class="row">
        <button class="grow" data-act="copyLink">${icon("link")}Copy invite link</button>
        ${navigator.share ? `<button class="grow" data-act="share">${icon("share-2")}Share</button>` : ""}
      </div>
      ${signedIn() ? `<button class="block field" data-act="inviteFriends">${icon("user-plus")}Invite a Clubhouse friend</button>` : ""}
    </div>
    <div class="card">
      <div class="row between"><h3>Players</h3><span class="muted small">${v.players.length} of ${meta.rules.maxPlayers ?? 12}</span></div>
      <ul class="players">${players}</ul>
      ${v.players.length < 2 ? `<p class="muted small waiting-dots">Waiting for friends to join</p>` : ""}
    </div>
    ${settingsBlock}
    ${
      isHost
        ? s.mode === "quick"
          ? challengePanel(v, false)
          : s.format === "match" && v.players.length !== 2
            ? `<div class="cta-bar"><button class="primary block big" disabled>${icon("swords")}Match play needs 2 players</button></div>
               <p class="center small muted">${v.players.length < 2 ? "Waiting for your opponent to join." : "Switch to stroke play for more than two players."}</p>`
            : `<div class="cta-bar"><button class="primary block big" data-act="start">${icon("flag")}Tee off${v.players.length > 1 ? ` · ${s.format === "match" ? "match play" : `${v.players.length} players`}` : ""}</button></div>`
        : `<p class="center muted waiting-dots">Waiting for ${esc(nameOf(v.room.hostId))} to ${s.mode === "quick" ? "set the first challenge" : "start"}</p>`
    }
  </section>`;
  if (isHost) {
    bindSegmented(app, onSegment(s));
    $("#setup-category")?.addEventListener("change", (e) => onSegment(s)("category", e.target.value));
  }
}

// ---------- Quick Play challenges ----------
const challengeDraft = { start: "", target: "", par: 6 };

const onSegment = (settings) => (k, val) => {
  if (k === "cpar") challengeDraft.par = Number(val);
  else send({ type: "settings", settings: { ...settings, [k]: k === "timer" ? Number(val) : k === "handicap" ? val === "on" : val } });
};

function challengePanel(v, next) {
  const actorBox = (field, label) => `<div class="field"><label for="c-${field}">${label}</label>
      <div class="row"><input id="c-${field}" class="grow" list="actor-list" maxlength="80" placeholder="Add actor"
        autocomplete="off" autocapitalize="words" value="${esc(challengeDraft[field])}">
      <button type="button" class="icon-btn dice" data-act="dice" data-for="${field}" aria-label="Random ${label.toLowerCase()}">${icon("dices")}</button></div></div>`;
  const solo = v.room.solo;
  return `<div class="card gold-edge challenge" id="challenge-card">
    <h3>${next ? "Next challenge" : "First challenge"}</h3>
    <button type="button" class="primary block big" data-act="randomChallenge">${icon("dices")}${solo ? "Next challenge" : "Random actors"}</button>
    <details class="custom" ${solo ? "" : "open"}><summary>${solo ? "Or pick your own actors" : "Or pick your own to challenge your friends"}</summary>
      ${actorBox("start", "Start actor")}
      ${actorBox("target", "Target actor")}
      <div class="field"><label>Par</label>${segmented("cpar", [4, 5, 6, 7], challengeDraft.par, (o) => `Par ${o}`)}</div>
      <button type="button" class="secondary block field" data-act="customChallenge">Start this challenge</button>
    </details>
    ${next ? `<button type="button" class="ghost block field" data-act="endSession">${solo ? "Finish for now" : "End session and see results"}</button>` : ""}
  </div>`;
}

function sendChallenge(challenge) {
  send({ type: room.view.room.phase === "lobby" ? "start" : "next", challenge });
}

function customChallenge() {
  const start = challengeDraft.start.trim();
  const target = challengeDraft.target.trim();
  if (!start || !target) return toast("Add a start actor and a target actor", "error");
  if (norm(start) === norm(target)) return toast("Pick two different actors", "error");
  sendChallenge({ kind: "custom", start, target, par: challengeDraft.par });
}

/** Fill one box with a random actor, drawn with the room's difficulty odds. */
async function rollActor(field) {
  const other = challengeDraft[field === "start" ? "target" : "start"];
  const difficulty = fixDiff(room.view?.room.settings.difficulty);
  let name;
  try {
    ({ name } = await api(`/api/random-actor?difficulty=${difficulty}&category=${room.view?.room.settings.category ?? "all"}&not=${encodeURIComponent(other)}`));
  } catch {
    const pool = meta.actors.filter((n) => norm(n) !== norm(other));
    name = pool[Math.floor(Math.random() * pool.length)];
  }
  if (!name) return;
  challengeDraft[field] = name;
  const el = $(`#c-${field}`);
  if (el) el.value = name;
}

app.addEventListener("input", (e) => {
  if (e.target.id === "c-start") challengeDraft.start = e.target.value;
  if (e.target.id === "c-target") challengeDraft.target = e.target.value;
});

// ---------- Playing ----------
/**
 * A timed course round's first hole, before Play: the same ticket cards with initials and dashes.
 * The server holds the names and the clock; Play reveals both at once, and a refresh never restarts it.
 */
function heldScreen(v) {
  const t = v.room.settings.timer;
  app.innerHTML = `<section class="screen play held">
    ${roomTopbar(v)}
    ${matchup("", "", v.current.par, v.current.held)}
    <div class="card center held-card">
      <p class="eyebrow">Hole ${v.current.number} of ${v.room.totalHoles} · Par ${v.current.par}</p>
      <p>${maxTimeTag(t, v.room.totalHoles)}</p>
      <p>Both actors are revealed when you press Play, and your <b>${timerLabel(t)}</b> clock starts at once.</p>
      <p class="small muted">Each later hole is revealed, with its clock, when you press Next hole.</p>
    </div>
    <div class="cta-bar"><button class="primary block big" data-act="beginTurn" id="play-hole">${icon("play")}Play</button></div>
  </section>`;
}

function playScreen(v) {
  loadBuild(v);
  app.innerHTML = `<section class="screen play">
    ${roomTopbar(v)}
    <div id="host-live"></div>
    ${matchup(v.current.start, v.current.target, v.current.par)}
    ${matchLine(v)}
    ${holeBar(v)}
    <div id="saved-line"></div>
    <div id="builder" class="builder"></div>
    <div id="status-live"></div>
    ${submitBar()}
  </section>`;
  renderBuilder();
  updatePlayLive();
  watchMatchup();
  // Put the cursor in the first empty box (not on phones, where the
  // keyboard would cover the starting and target actors).
  if (matchMedia("(pointer: fine)").matches) $("#d-movie")?.focus({ preventScroll: true });
}

const STATUS = {
  "to-play": ["Yet to play", "think"],
  thinking: ["Thinking", "think"],
  submitted: ["Submitted", "ok"],
  "gave-up": ["Gave up", "out"],
};

function playerStatusList(v) {
  if (v.room.solo) return "";
  const done = v.players.filter((p) => p.submitted).length;
  // A shared duel counts the players it waits for, including those yet to join.
  const turns = v.current?.turn ? v.room.duel.players : 0;
  const total = Math.max(v.players.length, turns);
  const missing = total - v.players.length;
  return `<div class="card statuses">
    <div class="row between"><h3>Players</h3><span class="muted small"><b>${done}</b> of ${total} ${turns ? "played" : "submitted"}</span></div>
    <progress max="${total}" value="${done}" aria-label="${done} of ${total} ${turns ? "played" : "submitted"}"></progress>
    <ul class="players">${v.players
      .map((p) => {
        let [label, cls] = STATUS[p.status] ?? STATUS.thinking;
        if (!p.connected && p.status === "thinking") [label, cls] = ["Disconnected", "off"];
        return `<li>${avatar(p.name, "sm")}<span class="grow">${esc(p.name)}${p.id === v.you.id ? ' <span class="muted">(you)</span>' : ""}</span>
          <span class="status ${cls}">${label}</span>
          ${v.you.isHost && p.id !== v.you.id && !passSeats() ? `<button class="icon-btn danger small" data-act="remove" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">${icon("x")}</button>` : ""}</li>`;
      })
      .join("")}</ul>
    ${missing > 0 ? `<p class="muted small waiting-dots">Waiting for ${missing} more player${missing === 1 ? "" : "s"} to open the link</p>` : ""}
    ${
      v.you.isHost && !passSeats()
        ? turns
          ? `<button class="small-btn ghost block" data-act="endHole">Reveal results now</button>
           <p class="small muted center">Anyone who hasn't played yet gets the ${v.room.rules.incompletePenalty}-stroke penalty.</p>`
          : `<button class="small-btn ghost block" data-act="endHole">End ${unit(v)} now</button>
           <p class="small muted center">${v.current.deadline ? "Disconnected players are skipped automatically after a minute." : "Untimed: the hole waits for everyone. End it here if someone has gone."}</p>`
        : ""
    }
  </div>`;
}

function updatePlayLive() {
  const v = room.view;
  const saved = v.mine.saved;
  const savedEl = $("#saved-line");
  if (savedEl)
    savedEl.innerHTML = saved
      ? `<div class="saved-line">${icon("check")}<span>Best saved: <b>${saved.length}</b> stroke${saved.length === 1 ? "" : "s"}</span>
         <small>${isSavedRoute(saved) ? "This route" : "You're trying a new route"}</small></div>`
      : "";
  const hostEl = $("#host-live");
  if (hostEl) hostEl.innerHTML = hostNotice(v);
  const status = $("#status-live");
  if (status) status.innerHTML = playerStatusList(v);
  refreshBuilder();
  updateTimers();
}

function waitingScreen(v) {
  const r = v.mine.submitted;
  const tier = scoreTier(r.strokes, v.current.par, r.status === "completed");
  app.innerHTML = `<section class="screen">
    ${roomTopbar(v)}
    <div id="host-live"></div>
    ${matchup(v.current.start, v.current.target, v.current.par)}
    ${matchLine(v)}
    <div class="card locked center tier-${tier}">
      <p class="eyebrow">${icon("lock")}Locked in</p>
      <div class="big-score">${r.strokes}</div>
      <p class="label">${r.status === "completed" ? esc(scoreName(r.strokes, v.current.par)) : r.status === "gave-up" ? "Gave up" : "No route"}</p>
    </div>
    ${r.route ? `<div class="card">${routeList(v.current.start, r.route)}</div>` : ""}
    ${shareLinkCard(v)}
    <div id="status-live"></div>
    <p class="center muted waiting-dots">Waiting for everyone to finish</p>
  </section>`;
  updatePlayLive();
}

// ---------- Quick Duel turns ----------
/** Pass & Play: the players seated on this device, in turn order (null for other games). */
function passSeats() {
  const seats = room.code ? store.get("pass:" + room.code) : null;
  return Array.isArray(seats) && seats.length > 1 ? seats : null;
}
/** Hand the phone to another Pass & Play player: reconnect as them. */
function switchSeat(seat) {
  if (!seat) return;
  const code = room.code;
  saveSession(code, seat);
  leaveRoom();
  enterRoom(code);
}
const shareLinkCard = (v) =>
  v.room.duel?.style === "async"
    ? `<div class="card invite center">
      <p class="eyebrow">Send this challenge</p>
      <p class="small muted">Up to ${v.room.duel.players} players. Each gets the same actors and the same clock.</p>
      <div class="row">
        <button class="grow" data-act="copyLink">${icon("link")}Copy link</button>
        ${navigator.share ? `<button class="grow" data-act="share">${icon("share-2")}Share</button>` : ""}
      </div></div>`
    : "";
/** Turn-based duel: the pairing stays hidden until the player starts, so everyone gets the same clock. */
function turnScreen(v) {
  const pass = Boolean(passSeats());
  const me = nameOf(v.you.id);
  const t = v.room.settings.timer;
  app.innerHTML = `<section class="screen duel-turn">
    ${roomTopbar(v)}
    <div class="card center turn-card">
      <span class="turn-icon">${icon(pass ? "smartphone" : "swords")}</span>
      <p class="eyebrow">${pass ? "Pass & Play" : "Quick Duel"}</p>
      <h2>${pass ? `${esc(me)}'s turn` : "Your turn"}</h2>
      <p class="muted">${pass ? `Hand the phone to ${esc(me)}. Everyone else, look away.` : "Everyone gets the same two actors. Results appear once all have played."}</p>
      ${settingsChips(v.room.settings)}
      <p class="small">${t ? `${icon("timer")} You'll have <b>${timerLabel(t)}</b> once you start.` : "Untimed: take as long as you need."}</p>
      <button class="primary block big" data-act="beginTurn">${icon("play")}${pass ? `Start ${esc(me)}'s turn` : "Start"}</button>
    </div>
    ${shareLinkCard(v)}
    <div id="status-live"></div>
  </section>`;
  updatePlayLive();
}
/** Pass & Play: a turn is locked in. Show nothing about it; pass the phone on. */
function passScreen(v) {
  const seats = passSeats();
  const done = new Set(v.players.filter((p) => p.submitted).map((p) => p.id));
  const next = seats.find((x) => !done.has(x.playerId) && x.playerId !== v.you.id);
  app.innerHTML = `<section class="screen duel-turn">
    ${roomTopbar(v)}
    <div class="card center turn-card locked">
      <span class="turn-icon">${icon("lock")}</span>
      <p class="eyebrow">Locked in</p>
      <h2>Thanks, ${esc(nameOf(v.you.id))}</h2>
      <p class="muted">Your route is hidden until everyone has played.</p>
      ${next ? `<button class="primary block big" data-act="passNext" data-id="${esc(next.playerId)}">${icon("smartphone")}Pass to ${esc(next.name)}</button>` : `<p class="waiting-dots muted">Revealing results</p>`}
    </div>
    <div id="status-live"></div>
  </section>`;
  updatePlayLive();
}

/** The hole bar (strokes, par, clock) pins just below the sticky header, never behind it. */
function pinBelowHeader() {
  const h = document.querySelector(".screen > .topbar")?.offsetHeight;
  if (h && document.documentElement.dataset.topbarH !== String(h)) {
    document.documentElement.dataset.topbarH = String(h);
    document.documentElement.style.setProperty("--topbar-h", `${h}px`);
  }
}

function updateTimers() {
  pinBelowHeader();
  const v = room.view;
  const deadline = v?.current?.deadline;
  document.querySelectorAll("[data-timer]").forEach((el) => {
    if (!deadline || v.room.phase !== "playing") return;
    const left = deadline - now();
    const text = left > 0 ? fmtClock(left) : "Time's up";
    if (el.dataset.shown !== text) {
      el.dataset.shown = text;
      el.innerHTML = `${icon("timer")}<span>${text}</span>`;
    }
    el.classList.toggle("warn", left < 60_000 && left >= 15_000);
    el.classList.toggle("low", left < 15_000);
  });
}
setInterval(updateTimers, 250);

// ---------- Records and the shortest known route ----------
/**
 * The achievements a route can earn in the connection database, most notable
 * first. Only the top one is shown large; the rest share one quiet line.
 */
const ACHIEVEMENTS = [
  { key: "record", icon: "trophy", gold: true, text: () => "New community record" },
  { key: "matched", icon: "medal", gold: true, text: () => "Community record matched" },
  { key: "personalBest", icon: "trending-down", text: () => "New personal best" },
  { key: "firstRoute", icon: "sparkles", text: () => "First route recorded for this pairing" },
  { key: "newConnections", icon: "waypoints", text: (n) => `${n} new connection${n === 1 ? "" : "s"} discovered` },
];
const strokesText = (n) => `${n} stroke${n === 1 ? "" : "s"}`;

/** Personal best, community record and shortest known route for a closed hole. */
function benchmarks(v, holeNumber, { canView = true } = {}) {
  const rec = v.records?.[holeNumber];
  if (!rec) return "";
  const mine = rec.mine;
  const earned = mine ? ACHIEVEMENTS.filter((a) => mine.achievements?.[a.key]) : [];
  const top = earned[0];
  const rest = earned.slice(1);
  const provisional = mine && mine.status !== "verified";
  const row = (label, value, note = "") =>
    `<div class="bm-row"><span>${label}</span><b>${value}</b>${note ? `<small>${note}</small>` : ""}</div>`;
  const none = `<span class="muted">No record yet</span>`;
  const course = Boolean(v.room.course) && v.room.phase !== "finished";
  return `<div class="card benchmarks" id="benchmarks">
    ${
      top
        ? `<div class="ach ${top.gold ? "gold" : ""}">${icon(top.icon)}<span><b>${esc(top.text(mine.achievements[top.key]))}</b>
            ${provisional ? `<small>Provisional: based on routes checked by players, not verified</small>` : ""}</span></div>
           ${rest.length ? `<p class="ach-more">${rest.map((a) => esc(a.text(mine.achievements[a.key]))).join(" · ")}</p>` : ""}`
        : ""
    }
    <div class="bm">
      ${row("Personal best", mine?.personalBest ? strokesText(mine.personalBest) : none)}
      ${row(rec.record?.timed ? "Community record (timed)" : "Community record", rec.record ? strokesText(rec.record.strokes) : none, rec.record?.provisional ? "provisional" : rec.record ? "verified" : "")}
    </div>
  </div>`;
}

// ---------- The shortest verified route, after a hole ----------
const solutions = new Map(); // "code:round:hole" → the server's answer
const solKey = (v, hole) => `${v.room.code}:${v.room.round}:${hole}`;
/** Eligible holes ask once; the server decides what may be shown (never mid-play, the Daily or ranked courses). */
function solutionSlot(v, hole, mine) {
  if (isDaily(v) || v.room.course) return "";
  const key = solKey(v, hole);
  if (!solutions.has(key)) {
    solutions.set(key, null);
    send({ type: "path", hole });
  }
  const msg = solutions.get(key);
  return `<div class="card sol" id="solution" data-hole="${hole}">${msg ? solutionHtml(v, msg, mine) : `<div class="loading small"><span class="spinner" aria-hidden="true"></span>Finding the shortest verified route…</div>`}</div>`;
}

/** Your route against the shortest the film records can verify, drawn with photos and the route rows. */
function solutionHtml(v, msg, mine) {
  const head = `<div class="sol-head">${icon("route")}<h3>Shortest verified route</h3></div>`;
  if (msg.error) return `${head}<p class="muted small">${esc(msg.error)}</p>`;
  if (!msg.route) return `${head}<p class="muted small">Our film records can't verify a route between ${esc(msg.start)} and ${esc(msg.target)} yet, so there's no shortest route to show.</p>`;
  const steps = msg.route.steps;
  const best = steps.length;
  const done = mine?.status === "completed";
  const yours = done ? mine.override ?? mine.strokes : null;
  const saved = yours === null ? 0 : yours - best;
  const verdict = !done
    ? `<p class="sol-verdict">Here's a route of ${strokesText(best)} for next time.</p>`
    : saved === 0
      ? `<p class="sol-verdict top">${icon("trophy")}You found the shortest route!</p>`
      : saved > 0
        ? `<p class="sol-verdict">You could have saved <b>${strokesText(saved)}</b>.</p>`
        : `<p class="sol-verdict">Your route is shorter than any our records can verify.</p>`;
  const chain = [msg.start, ...steps.map((s) => s.actor)];
  return `${head}
    <div class="sol-compare">
      <div class="sol-box"><small>Your route</small><b>${yours ?? "–"}</b><span>${yours === null ? "not completed" : yours === 1 ? "stroke" : "strokes"}</span>
        ${done && mine.verified !== undefined ? `<em class="${mine.verified ? "ok" : "warn"}">${icon(mine.verified ? "badge-check" : "triangle-alert")}${mine.verified ? "All verified" : "Not all verified"}</em>` : ""}</div>
      <div class="sol-box best"><small>Shortest verified</small><b>${best}</b><span>${best === 1 ? "stroke" : "strokes"}</span></div>
    </div>
    ${verdict}
    <div class="sol-chain" aria-hidden="true">${chain.map((n, i) => `${i ? `<span class="sol-arrow">${icon("chevron-right")}</span>` : ""}<span class="sol-actor">${avatar(n, i === chain.length - 1 ? "target" : i ? "" : "start", true)}<small>${esc(n.split(" ").slice(-1)[0])}</small></span>`).join("")}</div>
    ${routeList(msg.start, steps, { summary: esc(msg.target), label: "Shortest verified route" })}
    <p class="tiny muted">Every connection is in our film records. Other routes just as short may exist.</p>`;
}

/** The server's answer: kept for this hole, and drawn into the card if it's on screen. */
function showPath(msg) {
  const v = room.view;
  if (!v) return;
  solutions.set(solKey(v, msg.hole), msg);
  const el = $("#solution");
  if (el && Number(el.dataset.hole) === msg.hole) el.innerHTML = solutionHtml(v, msg, (v.results[msg.hole] || {})[v.you.id]);
}

// ---------- Results ----------
function myRound(v) {
  const mine = v.leaderboard.find((r) => r.id === v.you.id);
  if (!mine) return "";
  const done = mine.holes.filter((h) => h !== null).length;
  const pos = v.room.solo ? "" : ` · ${ordinal(mine.rank)} of ${v.leaderboard.length}`;
  return `<div class="rh-round">Round <b>${mine.strokes}</b> <span class="${parClass(mine.toPar)}">${toPar(mine.toPar)}</span> after ${done} ${done === 1 ? "hole" : "holes"}${pos}</div>`;
}
const ordinal = (n) => n + (["th", "st", "nd", "rd"][(n % 100 >> 3) ^ 1 && n % 10] || "th");

function resultHero(v, mine) {
  const par = v.current.par;
  if (!mine) return "";
  const strokes = mine.override ?? mine.strokes;
  const completed = mine.status === "completed" && mine.resolution !== "rejected";
  const tier = scoreTier(strokes, par, completed);
  return `<div class="result-hero tier-${tier}" id="hero">
    <div class="eyebrow">${isGolf(v) ? `Hole ${v.current.number}` : `Challenge ${v.current.number}`} · Par ${par}</div>
    <div class="rh-name">${esc(completed ? mine.label : mine.status === "gave-up" ? "Gave up" : mine.label)}</div>
    <div class="rh-line"><span class="rh-strokes"><b>${strokes}</b> stroke${strokes === 1 ? "" : "s"}</span>
      <span class="rh-topar ${parClass(strokes - par)}">${toPar(strokes - par)}</span></div>
    ${isGolf(v) ? myRound(v) : ""}
  </div>`;
}

function routesList(v) {
  const n = v.current.number;
  const results = v.results[n] || {};
  const rows = Object.entries(results)
    .map(([pid, r]) => ({ pid, r, strokes: r.override ?? r.strokes, secs: secsOf(r), ok: r.status === "completed" && r.resolution !== "rejected" }))
    .sort(byScoreThenTime);
  // The best route: lowest score, the faster active time breaking a tie (equal on both: shared).
  const top = rows.find((x) => x.ok);
  return rows
    .map(({ pid, r, strokes, secs, ok }) => {
      const mineRow = pid === v.you.id;
      const winner = ok && top && strokes === top.strokes && secs === top.secs;
      const disputed = (r.disputedBy || []).length > 0;
      const iDisputed = (r.disputedBy || []).includes(v.you.id);
      const canDispute = !v.room.solo && !mineRow && r.status === "completed" && !iDisputed && r.resolution !== "rejected";
      const open = openRoutes.has(pid) || winner || mineRow || disputed;
      return `<details class="result${winner ? " winner-row" : ""}${disputed ? " flagged" : ""}" data-pid="${esc(pid)}" ${open ? "open" : ""}>
        <summary class="result-head">${avatar(nameOf(pid), "sm")}
          <span class="who">${esc(nameOf(pid))}${mineRow ? ' <span class="muted">(you)</span>' : ""}${winner && !v.room.solo ? ` <span class="best">${icon("trophy")}Best route</span>` : ""}</span>
          <span class="label tier-${scoreTier(strokes, v.current.par, ok)}">${esc(r.label)}</span>${!v.room.solo && secs !== null ? `<span class="play-time" title="Active playing time">${clockTime(secs)}</span>` : ""}<span class="score">${strokes}</span></summary>
        ${r.route ? routeList(v.current.start, r.route) : `<p class="muted small">${r.status === "gave-up" ? "Gave up" : "No completed route"}</p>`}
        ${r.auto ? '<p class="small muted">Submitted automatically</p>' : ""}
        ${r.resolution ? `<p class="small gold">Host ${r.resolution === "upheld" ? "upheld this route" : r.resolution === "rejected" ? "rejected this route" : "corrected this score"}</p>` : ""}
        ${disputed ? `<div class="disputed">${icon("triangle-alert")}Challenged by ${esc(r.disputedBy.map(nameOf).join(", "))}${v.you.isHost ? ". Uphold it or reject it?" : ". The host will decide."}</div>` : ""}
        <div class="row wrap field">
          ${canDispute ? `<button class="small-btn ghost" data-act="dispute" data-id="${esc(pid)}">${icon("triangle-alert")}Challenge a link</button>` : ""}
          ${v.you.isHost && !v.room.solo && disputed ? `<button class="small-btn secondary" data-act="uphold" data-id="${esc(pid)}">${icon("check")}Uphold</button><button class="small-btn danger" data-act="reject" data-id="${esc(pid)}">${icon("x")}Reject</button>` : ""}
          ${v.you.isHost && !v.room.solo ? `<button class="small-btn ghost" data-act="adjust" data-id="${esc(pid)}">Correct score</button>` : ""}
        </div>
      </details>`;
    })
    .join("");
}

function revealScreen(v, redraw) {
  const n = v.current.number;
  const mine = (v.results[n] || {})[v.you.id];
  const golf = isGolf(v);
  const isLast = golf && n >= v.room.totalHoles;
  recordHole(v);
  checkUnlocks();
  if (!golf && mine && !isDaily(v)) claimResult(v.room.code, n);
  if (!golf && mine) track("complete", isDaily(v) ? "daily" : v.room.duel ? "duel" : "quick", `${v.room.code}:${n}`);
  if (n === 1 && mine) {
    const src = sharedSource(v.room.code);
    if (src) track("finish", src);
  }

  const fp = golf ? "" : firstPracticeCard(v, n, mine);
  const hostCta = golf
    ? `<div class="cta-bar"><button class="primary block big" data-act="advance">${isLast ? `${icon("trophy")}See final results` : `Next hole · ${n + 1} of ${v.room.totalHoles}${icon("arrow-right")}`}</button></div>`
    : fp || challengePanel(v, true);
  app.innerHTML = `<section class="screen reveal">
    ${roomTopbar(v)}
    ${hostNotice(v)}
    ${resultHero(v, mine)}
    ${golf ? "" : versusLine(v)}
    ${golf || !mine ? "" : shareButtons()}
    ${matchCard(v, { line: v.match ? matchHoleLine(v.match, n) : "" })}
    ${solutionSlot(v, n, mine)}
    ${benchmarks(v, n)}
    ${mine?.route && v.room.solo ? `<div class="card"><h3>Your route</h3>${routeList(v.current.start, mine.route)}</div>` : ""}
    ${v.room.solo ? "" : `<div class="card"><h3>Routes</h3><p class="muted small">Checked by the players. Spotted a wrong link? Challenge it, and the host decides.</p>${routesList(v)}</div>`}
    ${golf ? roomScorecard(v) : ""}
    ${!v.room.solo && !golf ? `<div class="card"><h3>Leaderboard</h3>${standingsTable(v)}</div>` : !golf && v.holes.length > 1 ? `<div class="card"><h3>This session</h3>${challengeList(v)}</div>` : ""}
    ${v.you.isHost ? hostCta : `<p class="center muted waiting-dots">Waiting for ${esc(nameOf(v.room.hostId))} to ${golf ? "continue" : "set the next challenge"}</p>`}
  </section>`;
  if (v.you.isHost) bindSegmented(app, onSegment(v.room.settings));

  // Celebrate once per hole.
  const key = `${v.room.code}:${v.room.round}:${n}`;
  // Remembered on the device, so a reload or a resumed round doesn't play it again.
  if (!redraw && mine && !played.has(key) && !alreadyPlayed("hole:" + key)) {
    played.add(key);
    const strokes = mine.override ?? mine.strokes;
    const tier = scoreTier(strokes, v.current.par, mine.status === "completed");
    sfx(TIER_SOUND[tier], "hole:" + key);
    if (tier === "great" || tier === "good") celebrate($("#hero"));
  }
}

function standingsTable(v) {
  return `<table class="standings"><thead><tr><th>#</th><th class="name">Player</th><th>Strokes</th><th>To par</th></tr></thead><tbody>${v.leaderboard
    .map(
      (r) => `<tr class="${r.id === v.you.id ? "me" : ""}"><td>${r.rank === 1 ? icon("trophy", "gold") : r.rank}</td><td class="name">${esc(r.name)}</td><td>${r.strokes}</td>
      <td class="${parClass(r.toPar)}">${toPar(r.toPar)}</td></tr>`,
    )
    .join("")}</tbody></table>`;
}

function challengeList(v) {
  return v.holes
    .map((h) => {
      const res = v.results[h.number] || {};
      const chips = v.leaderboard
        .map((r) => {
          const x = res[r.id];
          const n = x ? x.override ?? x.strokes : null;
          return `<span class="chip ${r.id === v.you.id ? "me" : ""}">${v.room.solo ? "" : esc(r.name) + " "}<b class="${n === null ? "" : parClass(n - h.par)}">${n ?? "–"}</b></span>`;
        })
        .join("");
      return `<div class="ch-row"><span class="grow small">${h.number}. ${esc(h.start)} → ${esc(h.target)} <span class="muted">· par ${h.par}</span></span>
        <span class="row wrap">${chips}</span></div>`;
    })
    .join("");
}

// ---------- Final results ----------
function finalScreen(v) {
  const lb = v.leaderboard;
  const winners = lb.filter((r) => r.rank === 1);
  const mine = lb.find((r) => r.id === v.you.id);
  const solo = v.room.solo;
  const match = v.match?.result;
  recordFinish(v);
  checkUnlocks();
  const recorded = isGolf(v) && mine ? claimResult(v.room.code) : null;
  // A live round on a course joins the player's library (solo attempts are added when they start).
  if (v.room.course?.code && !v.room.solo && mine && !sessionStorage.getItem("libPlayed:" + v.room.code)) (sessionStorage.setItem("libPlayed:" + v.room.code, "1"), markPlayed(v.room.course.code, v.room.course.name));
  if (isGolf(v) && mine) {
    // Anonymous count of finished games by mode (once per room per tab); official courses also by code.
    const code = v.room.course?.code;
    track("complete", code ? (/^WEEK/.test(code) ? "weekly" : "course") : match ? "match" : solo ? "golf" : "live_golf", v.room.code);
    if (code && (meta.official ?? []).some((c) => c.code === code)) track("complete", `official:${code}`, `${v.room.code}:o`);
  }
  if (v.room.course?.code) {
    const src = sharedSource(v.room.course.code);
    if (src) track("finish", src);
  }
  const podium = solo || match
    ? ""
    : `<div class="podium">${lb
        .slice(0, 3)
        .map((r, i) => `<div class="pod p${i + 1}"><span class="pod-rank">${r.rank === 1 ? icon("trophy") : ordinal(r.rank)}</span>${avatar(r.name)}<b>${esc(r.name)}</b><span>${r.strokes} · ${toPar(r.toPar)}</span></div>`)
        .join("")}</div>`;
  app.innerHTML = `<section class="screen final">
    ${topbar({ center: `<span class="tb-title">${v.room.course ? esc(v.room.course.name) : isGolf(v) ? "Final results" : "Results"}</span>` })}
    <div class="winner" id="winner">
      <img src="/img/mark.webp" alt="" width="80" height="80">
      <h2>${match ? esc(match.text) : solo ? (isGolf(v) ? "Round complete" : "Session complete") : winners.length > 1 ? `Tie: ${esc(winners.map((w) => w.name).join(" & "))}` : `${esc(winners[0]?.name ?? "")} wins!`}</h2>
      ${match ? `<p class="eyebrow">${match.winner === v.you.id ? "You won the match" : match.winner ? "Match lost" : "Honours even"} · your strokes</p>` : mine && !solo ? `<p class="eyebrow">${mine.rank === 1 ? "Your winning score" : `You finished ${ordinal(mine.rank)}`}</p>` : ""}
      ${mine ? `<div class="big-score">${mine.strokes}</div><p class="${parClass(mine.toPar)}">${toPar(mine.toPar)} against a par of ${mine.par}</p>` : ""}
    </div>
    ${podium}
    ${mine && isGolf(v) ? shareButtons("shareCard", "challengeCourse", "Share scorecard") : ""}
    ${matchCard(v)}
    ${isGolf(v) ? roomScorecard(v) : `<div class="card"><h3>Challenges</h3>${challengeList(v)}</div>`}
    ${solo || isGolf(v) ? "" : `<div class="card"><h3>Final leaderboard</h3>${standingsTable(v)}</div>`}
    ${roundBreakdown(v)}
    ${shortestPicker(v)}
    ${shareCourseCard(v)}
    ${isGolf(v) ? saveNudge("Keep this round and your trophies safe with a free account.") : ""}
    ${recorded && !solo && hcpOn(v.room.settings) ? '<div id="net-round"></div>' : ""}
    ${recorded ? '<div id="pp-round"></div>' : ""}
    ${
      v.room.course && !v.room.course.live
        ? isTourCode(v.room.course.code)
          ? `<a class="btn primary block big" href="/tour" data-link id="course-board">${icon("trophy")}Tour leaderboard</a>`
          : `<a class="btn primary block big" href="/c/${esc(v.room.course.code)}" data-link id="course-board">${icon("list-ordered")}Course leaderboard</a>`
        : v.you.isHost
        ? `<button class="primary block big" data-act="playAgain">${solo ? "Play again" : isGolf(v) ? "Play another round" : "New session"}</button>`
        : `<p class="center muted waiting-dots">Waiting for ${esc(nameOf(v.room.hostId))} to start another round</p>`
    }
    ${v.room.course?.live ? `<a class="btn block ghost field" href="/c/${esc(v.room.course.code)}" data-link id="course-page">${icon("map")}About this course</a>` : ""}
    <div class="field"><a class="btn block ghost" href="/" data-link>Back to home</a></div>
  </section>`;
  if (recorded) roundPoints(v.room.code, recorded);
  if (recorded && !solo && hcpOn(v.room.settings)) netRound(v.room.code, recorded);
  // Sizes set through the CSSOM: the page's CSP refuses inline style attributes.
  document.querySelectorAll(".rb-bar > i").forEach((el) => (el.style.flexGrow = el.dataset.n));
  document.querySelectorAll(".rb-hist i").forEach((el) => (el.style.height = el.dataset.h + "%"));
  // The round-complete fanfare, once per round on this device.
  const done = `round:${v.room.code}:${v.room.round}`;
  const fresh = !alreadyPlayed(done);
  sfx("round", done);
  if (fresh && (match ? match.winner === v.you.id : mine && (mine.rank === 1 || mine.toPar < 0))) celebrate($("#winner"));
}

/** Final screen: look up the shortest known route for any hole of the round. */
function shortestPicker(v) {
  const holes = v.holes.filter((h) => v.records?.[h.number]?.shortest);
  if (!holes.length) return "";
  return `<div class="card"><h3>Shortest known routes</h3>
    <p class="small muted">Built from every route players have submitted.</p>
    <div class="row wrap hole-links">${holes
      .map((h) => `<button class="small-btn ghost" data-act="shortest" data-hole="${h.number}" aria-label="Hole ${h.number}: ${esc(h.start)} to ${esc(h.target)}">${isGolf(v) ? `Hole ${h.number}` : `#${h.number}`} · ${v.records[h.number].shortest.strokes}</button>`)
      .join("")}</div></div>`;
}

/** A finished random solo golf round can become a course for friends. */
function canShareCourse(v) {
  return v.room.solo && isGolf(v) && !v.room.course && !isDaily(v) && v.room.phase === "finished";
}
function shareCourseCard(v) {
  if (!canShareCourse(v)) return "";
  if (v.sharedAs)
    return `<a class="nav-bar" href="/c/${esc(v.sharedAs)}" data-link id="shared-course">${icon("map")}<span>Shared as a course<small>Code ${esc(v.sharedAs)} · see the leaderboard and invite friends</small></span>${icon("chevron-right", "chev")}</a>`;
  return `<div class="card share-course">
    <div class="row"><span class="cc-icon">${icon("send")}</span><div class="grow"><h3>Share this course</h3>
    <p class="small muted">Challenge friends to the exact same ${v.room.totalHoles} holes. Your round becomes the first score on its leaderboard.</p></div></div>
    <button class="primary block" data-act="shareCourse">${icon("share-2")}Share this course</button></div>`;
}

function shareCourseModal() {
  const v = room.view;
  const name = store.get("name", "") || (nameOf(v.you.id) !== "You" ? nameOf(v.you.id) : "");
  modal(`<h2>Share this course</h2>
    <p class="small muted">Same actors, pars and settings as your round. Friends can't see the actors until they play.</p>
    <form id="sc-form">
      <div class="field"><label for="sc-name">Course name</label><input id="sc-name" maxlength="40" placeholder="e.g. Friday Night Nine" required></div>
      <div class="field"><label for="sc-desc">Description <span class="muted">(optional)</span></label><input id="sc-desc" maxlength="200" placeholder="A note for your friends"></div>
      <div class="field"><label for="sc-creator">Your name</label><input id="sc-creator" maxlength="20" autocomplete="nickname" required value="${esc(name)}" placeholder="Shown on the leaderboard"></div>
      ${visibilityField("private")}
      <div class="row field"><button type="button" class="grow" data-close>Cancel</button><button class="grow primary" id="sc-go">Publish course</button></div>
    </form>`);
  $("#sc-name").focus();
  let visibility = "private";
  bindSegmented($("#modal"), (k, val) => {
    if (k === "visibility") ((visibility = val), visHint(val));
  });
  $("#sc-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#sc-go");
    btn.disabled = true;
    const session = store.get("session:" + room.code) || {};
    try {
      const creator = $("#sc-creator").value.trim();
      store.set("name", creator);
      const r = await api("/api/courses", {
        kind: "round",
        room: room.code,
        playerId: session.pid,
        token: session.token,
        name: $("#sc-name").value.trim(),
        description: $("#sc-desc").value.trim(),
        creator,
        visibility,
      });
      rememberCourse(r.code, r.name, "created");
      modal(null);
      navigate(`/c/${r.code}?shared=1`);
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
    }
  });
}

/**
 * Your round: every hole you played in one result bucket. Only completed holes (not disputed away)
 * are scored as hole in one, under par, par or over par; unfinished, conceded and timed-out holes
 * are listed apart and never drawn as connections made.
 */
export function holeOutcomes(v, pid) {
  return v.holes.map((h) => {
    const r = (v.results[h.number] || {})[pid];
    const ok = Boolean(r && r.status === "completed" && r.resolution !== "rejected");
    const strokes = r ? r.override ?? r.strokes : null;
    const kind = ok ? holeKind(strokes, h.par) : "dnf";
    const miss = ok ? null : !r || r.resolution === "rejected" || r.status === "incomplete" && !r.auto ? "unfinished" : r.status === "gave-up" ? "conceded" : "timeout";
    return { h, ok, strokes, kind, miss };
  });
}

function roundBreakdown(v) {
  const rows = holeOutcomes(v, v.you.id);
  const total = rows.length;
  if (!total) return "";
  const n = (k) => rows.filter((r) => r.kind === k).length;
  const pct = (c) => (!c ? "0%" : c * 100 < total ? "<1%" : `${Math.round((c * 100) / total)}%`);
  const bands = [
    ["ace", "Hole in one", n("ace")],
    ["under", "Under par", n("under")],
    ["par", "Par", n("par")],
    ["over", "Over par", n("over")],
    ["dnf", "Not completed", n("dnf")],
  ];
  const misses = ["unfinished", "conceded", "timeout"].map((m) => [m, rows.filter((r) => r.miss === m).length]).filter(([, c]) => c);
  const missName = { unfinished: "unfinished", conceded: "conceded", timeout: v.room.settings.timer ? "out of time" : "closed" };
  const bar = `<div class="rb-bar" role="img" aria-label="${esc(bands.filter((b) => b[2]).map(([, l, c]) => `${l}: ${c} of ${total}`).join(", "))}">${bands
    .filter((b) => b[2])
    .map(([k, l, c]) => `<i class="rb-${k}" data-n="${c}" title="${esc(l)}: ${c}"></i>`)
    .join("")}</div>`;
  const legend = `<ul class="rb-legend">${bands
    .filter(([k, , c]) => k !== "dnf" || c)
    .map(([k, l, c]) => `<li class="${c ? "" : "zero"}"><span class="rb-sw rb-${k}"></span><span class="rb-l">${l}</span><b>${c}</b><span class="rb-p">${pct(c)}</span></li>`)
    .join("")}</ul>`;
  const missLine = misses.length
    ? `<p class="rb-misses">Not completed: ${misses.map(([m, c]) => `${c} ${missName[m]}`).join(", ")}. These holes take the penalty score and aren't counted as connections.</p>`
    : "";
  const done = rows.filter((r) => r.ok);
  let hist = "";
  if (done.length) {
    const top = Math.max(4, ...done.map((r) => r.strokes));
    const counts = Array.from({ length: top }, (_, i) => done.filter((r) => r.strokes === i + 1).length);
    const most = Math.max(...counts);
    hist = `<h4 class="rb-sub">Strokes per completed hole</h4><div class="rb-hist" role="img" aria-label="${esc(counts.map((c, i) => `${i + 1} ${i ? "strokes" : "stroke"}: ${c}`).join(", "))}">${counts
      .map((c, i) => `<div class="${c ? "" : "zero"}"><b>${c}</b><i data-h="${most ? Math.round((c / most) * 100) : 0}"></i><span>${i + 1}</span></div>`)
      .join("")}</div>`;
  }
  const best = done.slice().sort((a, b) => a.strokes - a.h.par - (b.strokes - b.h.par) || a.strokes - b.strokes || a.h.number - b.h.number)[0];
  const bestHtml = best
    ? `<h4 class="rb-sub">Best hole</h4><div class="rb-best ${resClass(best.strokes, best.h.par, true, true)}" id="rb-best"><span class="rb-hole"><span><small>HOLE</small>${best.h.number}</span></span>
        <span class="rb-who"><b>${esc(best.h.start)}</b><span class="small muted">to ${esc(best.h.target)}</span></span>
        <span class="rb-score"><b>${toPar(best.strokes - best.h.par)}</b>${best.strokes} ${best.strokes === 1 ? "stroke" : "strokes"} · par ${best.h.par}</span></div>`
    : "";
  return `<div class="card round-breakdown" id="round-breakdown"><h3>Your round</h3>${bar}${legend}${missLine}${hist}${bestHtml}</div>`;
}

// ---------- Daily Challenge result ----------
let dailyTick = null;
function dailyResultScreen(v) {
  const n = v.room.daily;
  const r = (v.results[v.current.number] || {})[v.you.id];
  const par = v.current.par;
  const completed = r && r.status === "completed";
  const strokes = r ? r.override ?? r.strokes : par;
  // The actors are kept with the result: the Daily page only learns them by playing.
  const record = recordDaily(n, { strokes, par, completed, route: r?.route ?? null, start: v.current.start, target: v.current.target, room: v.room.code });
  checkUnlocks();
  const recorded = r ? claimResult(v.room.code, v.current.number) : null;
  const streakNow = currentStreak(n);
  const mineToday = record.results[n];
  const tier = scoreTier(mineToday.strokes, par, mineToday.completed);
  const first = !played.has("daily:" + n);
  app.innerHTML = `<section class="screen reveal daily">
    ${roomTopbar(v)}
    <div class="result-hero tier-${tier}" id="hero">
      <div class="eyebrow">Daily Challenge #${n} · Par ${par}</div>
      <div class="rh-name">${esc(mineToday.completed ? scoreName(mineToday.strokes, par) : "Didn't finish")}</div>
      <div class="rh-line"><span class="rh-strokes"><b>${mineToday.strokes}</b> stroke${mineToday.strokes === 1 ? "" : "s"}</span>
        <span class="rh-topar ${parClass(mineToday.strokes - par)}">${toPar(mineToday.strokes - par)}</span></div>
      <div class="share-grid" aria-hidden="true">${dailySquares(mineToday)}</div>
    </div>
    <div class="card center">
      <div class="streak">${icon("flame")}<b>${streakNow}</b><span>day streak</span></div>
      <button class="primary block big" data-act="shareDaily">${icon("share-2")}Share result</button>
      ${STREAK_MILESTONES.includes(streakNow) ? `<button class="block field" data-act="shareStreak">${icon("flame")}Share your ${streakNow}-day streak</button>` : ""}
      <p class="small muted">Your share shows your score, not your route.</p>
      <p class="next-daily">Next challenge in <b id="daily-count">–</b></p>
    </div>
    <div id="bonus-invite"></div>
    ${saveNudge("Keep your streak safe on every device with a free account.")}
    ${recorded ? '<div id="pp-round"></div>' : ""}
    ${benchmarks(v, v.current.number)}
    <div class="card"><h3>Your route</h3>${mineToday.route ? routeList(v.current.start, mineToday.route) : '<p class="muted">No route this time.</p>'}</div>
  </section>`;
  if (recorded) roundPoints(v.room.code, recorded);
  bonusInvite($("#bonus-invite"), true);
  clearInterval(dailyTick);
  const tick = () => {
    const el = $("#daily-count");
    if (!el) return clearInterval(dailyTick);
    const next = DAILY_EPOCH + n * DAY_MS;
    el.textContent = fmtCountdown(next - now());
  };
  tick();
  dailyTick = setInterval(tick, 1000);
  if (first && !alreadyPlayed("daily:" + n)) {
    played.add("daily:" + n);
    sfx(TIER_SOUND[tier], "daily:" + n);
    if (tier === "great" || tier === "good") celebrate($("#hero"));
  }
}

const shareDaily = () => shareDailyResult(room.view.room.daily, room.view.current);

/** Share a daily result (score only, never the route). */
export const shareDailyResult = (n, d = null) => shareDailySheet(n, d);
const dailySquares = (r) =>
  r.completed ? "🟩".repeat(Math.min(r.strokes, r.par)) + (r.strokes > r.par ? "🟥".repeat(r.strokes - r.par) : "⬜".repeat(r.par - r.strokes)) : "🟥".repeat(r.par);

export { leaveRoom };
