// Everything shown inside a game room: lobby, play, waiting, results and
// final standings, for solo, multiplayer, Quick Play and the Daily Challenge.
import {
  $,
  api,
  app,
  avatar,
  bindSegmented,
  celebrate,
  chain,
  confirmModal,
  DAILY_EPOCH,
  DAY_MS,
  DIFF_LABEL,
  esc,
  fixDiff,
  fmtClock,
  fmtCountdown,
  matchup,
  meta,
  MODE_LABEL,
  modal,
  norm,
  parClass,
  scoreName,
  scoreTier,
  segmented,
  sfx,
  timerLabel,
  toast,
  topbar,
  toPar,
} from "./core.js";
import { leaveRoom, messageScreen, nameOf, now, room, send, setRoomHooks } from "./conn.js";
import { builderActions, holeBar, loadBuild, refreshBuilder, renderBuilder, submitBar } from "./builder.js";
import { currentStreak, getDaily, recordDaily, recordFinish, recordHole, shareText } from "./stats.js";

const isGolf = (v) => v.room.settings.mode !== "quick";
const isDaily = (v) => Boolean(v.room.daily);
const unit = (v) => (isGolf(v) ? "hole" : "challenge");
const seenPlayers = new Set();
const openRoutes = new Set();
const played = new Set(); // results already celebrated

// ---------- Rendering entry point ----------

function screenKey(v) {
  const r = v.room;
  if (r.phase === "playing") return `play:${r.round}:${v.current.number}:${v.mine.submitted ? 1 : 0}`;
  if (r.phase === "reveal") return `reveal:${r.round}:${v.current.number}`;
  return `${r.phase}:${r.round}`;
}

export function renderRoom(force = false) {
  const v = room.view;
  if (!v) return;
  // Solo games skip the lobby and start straight away.
  if (v.room.solo && v.room.phase === "lobby" && v.you.isHost && !room.autoStarted) {
    room.autoStarted = true;
    send({ type: "start", challenge: { kind: "random" } });
    app.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Setting up your ${isDaily(v) ? "Daily Challenge" : unit(v)}…</div>`;
    return;
  }
  if (v.room.phase === "playing") Object.assign(challengeDraft, { start: "", target: "" });
  if (v.room.phase !== "lobby") room.autoStarted = false;

  const key = screenKey(v);
  // While playing, live updates (other players, timers) never redraw the builder.
  if (!force && key === room.screenKey && v.room.phase === "playing") return updatePlayLive();
  const same = key === room.screenKey;
  const scrollKeep = same ? window.scrollY : 0;
  const active = document.activeElement;
  const focusId = same && active?.id ? active.id : null;
  const caret = focusId ? active.selectionStart : null;
  room.screenKey = key;

  if (v.room.phase === "lobby") lobbyScreen(v);
  else if (v.room.phase === "playing") v.mine.submitted ? waitingScreen(v) : playScreen(v);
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
  gone(reason, code) {
    if (reason === "removed") return messageScreen("You were removed from the game", `The host removed you from room ${code}.`, undefined, "🚪");
    if (reason === "expired") return messageScreen("This game has ended", "The room closed after a long time without play.", undefined, "🎞️");
    return messageScreen("Game not found", `Room ${code} no longer exists.`, undefined, "🔍");
  },
});

function hostNotice(v) {
  if (v.room.solo || v.you.isHost || v.room.hostConnected) return "";
  return `<div class="notice row between"><span>${esc(nameOf(v.room.hostId))} (host) has disconnected.</span>
    <button class="small-btn" data-act="claimHost">Take over</button></div>`;
}

function roomTopbar(v) {
  const pills = [];
  if (v.current && v.room.phase !== "lobby") {
    if (isDaily(v)) pills.push(`<span class="pill gold-pill">Daily #${v.room.daily}</span>`);
    else if (isGolf(v)) pills.push(`<span class="pill">Hole ${v.current.number}<small>/${v.room.totalHoles}</small></span>`);
    else pills.push(`<span class="pill">Challenge ${v.current.number}</span>`);
  }
  const card =
    v.room.phase !== "lobby" && isGolf(v)
      ? `<button class="small-btn ghost" data-act="scorecard" aria-label="Show scorecard">📋 Card</button>`
      : "";
  return topbar(pills.join("") + card, true);
}

// ---------- Actions ----------

app.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (!b || !room.view) return;
  const id = b.dataset.id;
  const actions = {
    ...builderActions,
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
    scorecard: () => modal(`<div class="row between"><h2>Scorecard</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>${golfCard(room.view)}`, "wide"),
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
    leave: () => confirmModal("Leave this game?", "You can come back on this device while the game is running.", "Leave", () => (location.href = "/")),
    submitSaved: () => send({ type: "submit" }),
    giveUp: () => giveUpModal(),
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
const inviteUrl = () => `${location.origin}/join/${room.code}`;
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
    await navigator.share({ title: "Play CineLinks with me", text: `Join my CineLinks game! Room code ${room.code}`, url: inviteUrl() });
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
    <span class="chip">${s.mode === "quick" ? "⚡" : "⛳"} ${MODE_LABEL[s.mode]}</span>
    <span class="chip">🎚️ ${DIFF_LABEL[fixDiff(s.difficulty)]}</span>
    <span class="chip">⏱️ ${s.timer ? timerLabel(s.timer) : "No timer"}</span></div>`;
}

function lobbyScreen(v) {
  const isHost = v.you.isHost;
  const s = v.room.settings;
  const players = v.players
    .map((p) => {
      const fresh = !seenPlayers.has(p.id);
      seenPlayers.add(p.id);
      return `<li class="${fresh ? "joined" : ""}">${avatar(p.name, "sm")}
      <span class="grow">${esc(p.name)}${p.id === v.you.id ? ' <span class="muted">(you)</span>' : ""}</span>
      ${p.isHost ? '<span class="tag">👑 Host</span>' : ""}
      ${p.connected ? "" : '<span class="tag wait">Away</span>'}
      ${isHost && p.id !== v.you.id ? `<button class="icon-btn small" data-act="makeHost" data-id="${esc(p.id)}" aria-label="Make ${esc(p.name)} host">👑</button><button class="icon-btn danger small" data-act="remove" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">✕</button>` : ""}</li>`;
    })
    .join("");
  const settingsBlock = isHost
    ? `<details class="card settings-card" ${s.mode === "quick" ? "" : "open"}><summary><h3>Game settings</h3>${settingsChips(s)}</summary>
        <div class="field"><label>Game</label>${segmented("mode", ["quick", "nine", "eighteen"], s.mode, (o) => MODE_LABEL[o])}</div>
        <div class="field"><label>Difficulty</label>${segmented("difficulty", ["easy", "medium", "hard"], fixDiff(s.difficulty), (o) => DIFF_LABEL[o])}</div>
        <div class="field"><label>Timer per ${s.mode === "quick" ? "challenge" : "hole"}</label>${segmented("timer", meta.rules.timerOptions, s.timer, timerLabel)}</div>
      </details>`
    : `<div class="card"><h3>Game settings</h3>${settingsChips(s)}</div>`;
  app.innerHTML = `<section class="screen lobby">
    ${topbar(`<button class="small-btn ghost" data-act="leave">Leave</button>`)}
    ${hostNotice(v)}
    <div class="card invite center">
      <p class="eyebrow">Room code · tap to copy</p>
      <button class="room-code" data-act="copyCode" aria-label="Room code ${esc(v.room.code.split("").join(" "))}. Tap to copy.">${esc(v.room.code)}</button>
      <div class="qr">${qrImage(inviteUrl())}</div>
      <div class="row">
        <button class="grow" data-act="copyLink">🔗 Copy invite link</button>
        ${navigator.share ? '<button class="grow" data-act="share">📤 Share</button>' : ""}
      </div>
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
          : `<div class="cta-bar"><button class="primary block big" data-act="start">⛳ Tee off${v.players.length > 1 ? ` · ${v.players.length} players` : ""}</button></div>`
        : `<p class="center muted waiting-dots">Waiting for ${esc(nameOf(v.room.hostId))} to ${s.mode === "quick" ? "set the first challenge" : "start"}</p>`
    }
  </section>`;
  if (isHost) bindSegmented(app, onSegment(s));
}

// ---------- Quick Play challenges ----------
const challengeDraft = { start: "", target: "", par: 6 };

const onSegment = (settings) => (k, val) => {
  if (k === "cpar") challengeDraft.par = Number(val);
  else send({ type: "settings", settings: { ...settings, [k]: k === "timer" ? Number(val) : val } });
};

function challengePanel(v, next) {
  const actorBox = (field, label) => `<div class="field"><label for="c-${field}">${label}</label>
      <div class="row"><input id="c-${field}" class="grow" list="actor-list" maxlength="80" placeholder="Add actor"
        autocomplete="off" autocapitalize="words" value="${esc(challengeDraft[field])}">
      <button type="button" class="icon-btn dice" data-act="dice" data-for="${field}" aria-label="Random ${label.toLowerCase()}">🎲</button></div></div>`;
  const solo = v.room.solo;
  return `<div class="card gold-edge challenge" id="challenge-card">
    <h3>${next ? "Next challenge" : "First challenge"}</h3>
    <button type="button" class="primary block big" data-act="randomChallenge">🎲 ${solo ? "Next challenge" : "Random actors"}</button>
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
    ({ name } = await api(`/api/random-actor?difficulty=${difficulty}&not=${encodeURIComponent(other)}`));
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
function playScreen(v) {
  loadBuild(v);
  app.innerHTML = `<section class="screen play">
    ${roomTopbar(v)}
    <div id="host-live"></div>
    ${matchup(v.current.start, v.current.target, v.current.par)}
    ${holeBar(v)}
    <div id="saved-line"></div>
    <div id="builder" class="builder"></div>
    <div id="status-live"></div>
    ${submitBar()}
  </section>`;
  renderBuilder();
  updatePlayLive();
  // Put the cursor in the first empty box (not on phones, where the
  // keyboard would cover the starting and target actors).
  if (matchMedia("(pointer: fine)").matches) $("#d-movie")?.focus({ preventScroll: true });
}

const STATUS = {
  thinking: ["Thinking", "think"],
  submitted: ["Submitted", "ok"],
  "gave-up": ["Gave up", "out"],
};

function playerStatusList(v) {
  if (v.room.solo) return "";
  const done = v.players.filter((p) => p.submitted).length;
  return `<div class="card statuses">
    <div class="row between"><h3>Players</h3><span class="muted small"><b>${done}</b> of ${v.players.length} submitted</span></div>
    <progress max="${v.players.length}" value="${done}" aria-label="${done} of ${v.players.length} submitted"></progress>
    <ul class="players">${v.players
      .map((p) => {
        let [label, cls] = STATUS[p.status] ?? STATUS.thinking;
        if (!p.connected && p.status === "thinking") [label, cls] = ["Disconnected", "off"];
        return `<li>${avatar(p.name, "sm")}<span class="grow">${esc(p.name)}${p.id === v.you.id ? ' <span class="muted">(you)</span>' : ""}</span>
          <span class="status ${cls}">${label}</span>
          ${v.you.isHost && p.id !== v.you.id ? `<button class="icon-btn danger small" data-act="remove" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">✕</button>` : ""}</li>`;
      })
      .join("")}</ul>
    ${
      v.you.isHost
        ? `<button class="small-btn ghost block" data-act="endHole">End ${unit(v)} now</button>
           <p class="small muted center">Disconnected players are skipped automatically after a minute.</p>`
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
      ? `<div class="saved-line"><span>✓ Best route saved: <b>${saved.length}</b> stroke${saved.length === 1 ? "" : "s"}</span>
         <button class="small-btn primary" data-act="submitSaved">Submit it</button></div>`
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
    ${v.current.deadline ? `<div class="center"><span class="pill timer" data-timer>–:––</span></div>` : ""}
    <div class="card locked center tier-${tier}">
      <p class="eyebrow">🔒 Locked in</p>
      <div class="big-score">${r.strokes}</div>
      <p class="label">${r.status === "completed" ? esc(scoreName(r.strokes, v.current.par)) : r.status === "gave-up" ? "Gave up" : "No route"}</p>
      ${r.route ? chain(v.current.start, r.route) : ""}
    </div>
    <div id="status-live"></div>
    <p class="center muted waiting-dots">Waiting for everyone to finish</p>
  </section>`;
  updatePlayLive();
}

function updateTimers() {
  const v = room.view;
  const deadline = v?.current?.deadline;
  document.querySelectorAll("[data-timer]").forEach((el) => {
    if (!deadline || v.room.phase !== "playing") return;
    const left = deadline - now();
    el.textContent = left > 0 ? `⏱ ${fmtClock(left)}` : "Time's up";
    el.classList.toggle("low", left <= 10_000);
  });
}
setInterval(updateTimers, 250);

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
    .map(([pid, r]) => ({ pid, r, strokes: r.override ?? r.strokes, ok: r.status === "completed" && r.resolution !== "rejected" }))
    .sort((a, b) => a.strokes - b.strokes);
  const best = Math.min(...rows.filter((x) => x.ok).map((x) => x.strokes));
  return rows
    .map(({ pid, r, strokes, ok }) => {
      const mineRow = pid === v.you.id;
      const winner = ok && strokes === best;
      const disputed = (r.disputedBy || []).length > 0;
      const iDisputed = (r.disputedBy || []).includes(v.you.id);
      const canDispute = !v.room.solo && !mineRow && r.status === "completed" && !iDisputed && r.resolution !== "rejected";
      const open = openRoutes.has(pid) || winner || mineRow || disputed;
      return `<details class="result${winner ? " winner-row" : ""}${disputed ? " flagged" : ""}" data-pid="${esc(pid)}" ${open ? "open" : ""}>
        <summary class="result-head">${avatar(nameOf(pid), "sm")}
          <span class="who">${esc(nameOf(pid))}${mineRow ? ' <span class="muted">(you)</span>' : ""}${winner && !v.room.solo ? ' <span class="best">🏆 Best route</span>' : ""}</span>
          <span class="label tier-${scoreTier(strokes, v.current.par, ok)}">${esc(r.label)}</span><span class="score">${strokes}</span></summary>
        ${r.route ? chain(v.current.start, r.route) : `<p class="muted small">${r.status === "gave-up" ? "Gave up" : "No completed route"}</p>`}
        ${r.auto ? '<p class="small muted">Submitted automatically</p>' : ""}
        ${r.resolution ? `<p class="small gold">Host ${r.resolution === "upheld" ? "upheld this route" : r.resolution === "rejected" ? "rejected this route" : "corrected this score"}</p>` : ""}
        ${disputed ? `<div class="disputed">⚠️ Challenged by ${esc(r.disputedBy.map(nameOf).join(", "))}${v.you.isHost ? ". Uphold it or reject it?" : ". The host will decide."}</div>` : ""}
        <div class="row wrap field">
          ${canDispute ? `<button class="small-btn ghost" data-act="dispute" data-id="${esc(pid)}">⚠️ Challenge a link</button>` : ""}
          ${v.you.isHost && !v.room.solo && disputed ? `<button class="small-btn secondary" data-act="uphold" data-id="${esc(pid)}">✓ Uphold</button><button class="small-btn danger" data-act="reject" data-id="${esc(pid)}">✕ Reject</button>` : ""}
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

  const hostCta = golf
    ? `<div class="cta-bar"><button class="primary block big" data-act="advance">${isLast ? "🏆 See final results" : `Next hole · ${n + 1} of ${v.room.totalHoles} →`}</button></div>`
    : challengePanel(v, true);
  app.innerHTML = `<section class="screen reveal">
    ${roomTopbar(v)}
    ${hostNotice(v)}
    ${resultHero(v, mine)}
    ${mine?.route ? `<div class="card"><h3>Your route</h3>${chain(v.current.start, mine.route)}</div>` : ""}
    ${v.room.solo ? "" : `<div class="card"><h3>Everyone's routes</h3><p class="muted small">Routes are checked by the players. Spotted a wrong link? Challenge it, and the host decides.</p>${routesList(v)}</div>`}
    ${golf ? golfCard(v) : ""}
    ${!v.room.solo ? `<div class="card"><h3>${isLast ? "Final standings" : "Leaderboard"}</h3>${standingsTable(v)}</div>` : !golf && v.holes.length > 1 ? `<div class="card"><h3>This session</h3>${challengeList(v)}</div>` : ""}
    ${v.you.isHost ? hostCta : `<p class="center muted waiting-dots">Waiting for ${esc(nameOf(v.room.hostId))} to ${golf ? "continue" : "set the next challenge"}</p>`}
  </section>`;
  if (v.you.isHost) bindSegmented(app, onSegment(v.room.settings));

  // Celebrate once per hole.
  const key = `${v.room.code}:${v.room.round}:${n}`;
  if (!redraw && mine && !played.has(key)) {
    played.add(key);
    const strokes = mine.override ?? mine.strokes;
    const tier = scoreTier(strokes, v.current.par, mine.status === "completed");
    sfx({ great: "great", good: "good", par: "meh", over: "meh", bad: "bad" }[tier]);
    if (tier === "great" || tier === "good") celebrate($("#hero"));
  }
}

function standingsTable(v) {
  return `<table class="standings"><thead><tr><th>#</th><th class="name">Player</th><th>Strokes</th><th>To par</th></tr></thead><tbody>${v.leaderboard
    .map(
      (r) => `<tr class="${r.id === v.you.id ? "me" : ""}"><td>${r.rank === 1 ? "🏆" : r.rank}</td><td class="name">${esc(r.name)}</td><td>${r.strokes}</td>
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

// ---------- Golf scorecard ----------
function golfMark(n, par) {
  if (n === null || n === undefined) return "";
  const d = n - par;
  const cls = n === 1 ? "ace" : d <= -2 ? "eagle" : d === -1 ? "birdie" : d === 0 ? "par" : d === 1 ? "bogey" : "dbl";
  return `<span class="gm ${cls}">${n}</span>`;
}

/**
 * A paper-style golf card. Front nine (OUT) and, on 18-hole rounds, back
 * nine (IN). Under each score is the running total against par. Pars of
 * holes not yet played stay blank: future holes are kept secret.
 */
export function golfCard(v) {
  const total = v.room.totalHoles;
  const par = new Map(v.holes.map((h) => [h.number, h.par]));
  const current = v.current?.number;
  const nines = total > 9 ? [[1, 9, "Out"], [10, 18, "In"]] : [[1, total, "Out"]];
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const cur = (n) => (n === current ? ' class="cur"' : "");
  const running = new Map(
    v.leaderboard.map((r) => {
      let acc = 0;
      return [r.id, r.holes.map((h, i) => (h === null || h === undefined ? null : (acc += h - (par.get(i + 1) ?? 0))))];
    }),
  );
  const tables = nines
    .map(([a, b, label], idx) => {
      const nums = range(a, b);
      const last = idx === nines.length - 1;
      const parSum = nums.reduce((t, n) => t + (par.get(n) || 0), 0);
      const rows = v.leaderboard
        .map((r) => {
          const sum = nums.reduce((t, n) => t + (r.holes[n - 1] ?? 0), 0);
          const anyPlayed = nums.some((n) => r.holes[n - 1] !== null && r.holes[n - 1] !== undefined);
          const run = running.get(r.id);
          return `<tr class="${r.id === v.you.id ? "me" : ""}"><td class="name"><span class="pos">${r.rank}</span>${esc(r.name)}</td>
            ${nums
              .map((n) => {
                const t = run[n - 1];
                return `<td${cur(n)}>${golfMark(r.holes[n - 1], par.get(n))}${t === null || t === undefined ? "" : `<small class="run ${parClass(t)}">${toPar(t)}</small>`}</td>`;
              })
              .join("")}
            <td class="tot">${anyPlayed ? sum : ""}</td>
            ${last ? `<td class="tot">${r.strokes}<small class="${parClass(r.toPar)}">${toPar(r.toPar)}</small></td>` : ""}</tr>`;
        })
        .join("");
      return `<div class="gc-scroll"><table class="gc-table">
        <tr class="gc-hole"><th class="name">Hole</th>${nums.map((n) => `<th${cur(n)}>${n}</th>`).join("")}<th class="tot">${label}</th>${last ? '<th class="tot">Tot</th>' : ""}</tr>
        <tr class="gc-par"><td class="name">Par</td>${nums.map((n) => `<td${cur(n)}>${par.get(n) ?? ""}</td>`).join("")}<td class="tot">${parSum || ""}</td>${last ? `<td class="tot">${v.room.coursePar}</td>` : ""}</tr>
        ${rows}</table></div>`;
    })
    .join("");
  return `<div class="golfcard">
    <div class="gc-head"><img src="/img/mark.webp" alt="" width="28" height="28"><span>Scorecard</span><span class="gc-room">${v.room.totalHoles} holes · Par ${v.room.coursePar}</span></div>
    ${tables}
    <div class="gc-legend"><span><span class="gm ace">1</span>Hole in one</span><span><span class="gm eagle">3</span>Eagle+</span><span><span class="gm birdie">5</span>Birdie</span>
      <span><span class="gm bogey">7</span>Bogey</span><span><span class="gm dbl">8</span>Double+</span></div>
  </div>`;
}

// ---------- Final results ----------
function finalScreen(v) {
  const lb = v.leaderboard;
  const winners = lb.filter((r) => r.rank === 1);
  const mine = lb.find((r) => r.id === v.you.id);
  const solo = v.room.solo;
  recordFinish(v);
  const podium = solo
    ? ""
    : `<div class="podium">${lb
        .slice(0, 3)
        .map((r, i) => `<div class="pod p${i + 1}">${avatar(r.name)}<b>${esc(r.name)}</b><span>${r.strokes} · ${toPar(r.toPar)}</span><i>${["🥇", "🥈", "🥉"][r.rank - 1] ?? r.rank}</i></div>`)
        .join("")}</div>`;
  app.innerHTML = `<section class="screen final">
    ${topbar(`<a class="small-btn btn ghost" href="/" data-link>Home</a>`)}
    <div class="winner" id="winner">
      <img src="/img/mark.webp" alt="" width="80" height="80">
      <h2>${solo ? (isGolf(v) ? "Round complete" : "Session complete") : winners.length > 1 ? `Tie: ${esc(winners.map((w) => w.name).join(" & "))}` : `${esc(winners[0]?.name ?? "")} wins!`}</h2>
      ${mine && !solo ? `<p class="eyebrow">${mine.rank === 1 ? "🏆 Your score" : `You finished ${ordinal(mine.rank)}`}</p>` : ""}
      ${mine ? `<div class="big-score">${mine.strokes}</div><p class="${parClass(mine.toPar)}">${toPar(mine.toPar)} against a par of ${mine.par}</p>` : ""}
    </div>
    ${podium}
    ${isGolf(v) ? golfCard(v) : `<div class="card"><h3>Challenges</h3>${challengeList(v)}</div>`}
    ${solo ? "" : `<div class="card"><h3>Final leaderboard</h3>${standingsTable(v)}</div>`}
    <div class="card"><h3>${solo ? "Your round" : "Round stats"}</h3><div class="stats">${summaryStats(v)}</div></div>
    ${
      v.you.isHost
        ? `<button class="primary block big" data-act="playAgain">${solo ? "Play again" : isGolf(v) ? "Play another round" : "New session"}</button>`
        : `<p class="center muted waiting-dots">Waiting for ${esc(nameOf(v.room.hostId))} to start another round</p>`
    }
    <div class="field"><a class="btn block ghost" href="/" data-link>Back to home</a></div>
  </section>`;
  if (mine && (mine.rank === 1 || mine.toPar < 0)) {
    sfx("great");
    celebrate($("#winner"));
  }
}

function summaryStats(v) {
  let birdies = 0, holeInOnes = 0, pars = 0, incompletes = 0, best = null;
  for (const h of v.holes) {
    for (const [pid, r] of Object.entries(v.results[h.number] || {})) {
      const s = r.override ?? r.strokes;
      const completed = r.status === "completed" && r.resolution !== "rejected";
      if (!completed) {
        incompletes++;
        continue;
      }
      if (s === 1) holeInOnes++;
      if (s < h.par) birdies++;
      if (s === h.par) pars++;
      if (!best || s - h.par < best.diff) best = { diff: s - h.par, pid, hole: h.number };
    }
  }
  const stat = (n, label) => `<div class="stat"><b>${esc(n)}</b>${esc(label)}</div>`;
  return [
    stat(birdies, "Birdies or better"),
    stat(pars, "Pars"),
    stat(holeInOnes, "Holes in one"),
    stat(incompletes, "Unfinished"),
    best ? stat(toPar(best.diff), `Best: ${v.room.solo ? "" : nameOf(best.pid) + ", "}#${best.hole}`) : "",
  ].join("");
}

// ---------- Daily Challenge result ----------
let dailyTick = null;
function dailyResultScreen(v) {
  const n = v.room.daily;
  const r = (v.results[v.current.number] || {})[v.you.id];
  const par = v.current.par;
  const completed = r && r.status === "completed";
  const strokes = r ? r.override ?? r.strokes : par;
  const record = recordDaily(n, { strokes, par, completed, route: r?.route ?? null });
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
      <div class="share-grid" aria-hidden="true">${shareText(n, mineToday, "").split("\n")[1]}</div>
    </div>
    <div class="card"><h3>Your route</h3>${mineToday.route ? chain(v.current.start, mineToday.route) : '<p class="muted">No route this time.</p>'}</div>
    <div class="card center">
      <div class="streak"><b>🔥 ${currentStreak(n)}</b><span>day streak</span></div>
      <button class="primary block big" data-act="shareDaily">📤 Share result</button>
      <p class="small muted">Your share shows your score, not your route.</p>
      <p class="next-daily">Next challenge in <b id="daily-count">–</b></p>
    </div>
    <a class="btn block" href="/" data-link>Back to home</a>
  </section>`;
  clearInterval(dailyTick);
  const tick = () => {
    const el = $("#daily-count");
    if (!el) return clearInterval(dailyTick);
    const next = DAILY_EPOCH + n * DAY_MS;
    el.textContent = fmtCountdown(next - now());
  };
  tick();
  dailyTick = setInterval(tick, 1000);
  if (first) {
    played.add("daily:" + n);
    sfx(tier === "great" ? "great" : tier === "good" ? "good" : "meh");
    if (tier === "great" || tier === "good") celebrate($("#hero"));
  }
}

const shareDaily = () => shareDailyResult(room.view.room.daily);

/** Share a daily result (score only, never the route). */
export async function shareDailyResult(n) {
  const r = getDaily().results[n];
  if (!r) return;
  const text = shareText(n, r, `${location.origin}/daily`);
  if (navigator.share) {
    try {
      await navigator.share({ text });
    } catch {}
    return;
  }
  copyText(text, "Result copied: paste it to your friends");
}

export { leaveRoom };
