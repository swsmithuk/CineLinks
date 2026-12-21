// Screens outside a game room: home, quick start, golf and friends setup,
// joining, the Daily Challenge page and personal stats.
import {
  $,
  api,
  app,
  avatar,
  chain,
  bindSegmented,
  DIFF_HINT,
  DIFF_LABEL,
  esc,
  fixDiff,
  fmtCountdown,
  meta,
  MODE_LABEL,
  navigate,
  segmented,
  store,
  timerLabel,
  toast,
  topbar,
  toPar,
  scoreName,
  DAILY_EPOCH,
} from "./core.js";
import { messageScreen, saveSession } from "./conn.js";
import { shareDailyResult } from "./room.js";
import { achievements, currentStreak, getDaily, getStats } from "./stats.js";

// ---------- Home ----------
let homeTick = null;
let dailyInfo = null;

export function homeScreen() {
  const recent = store.sessions().filter((s) => Date.now() - (s.at || 0) < 6 * 3600_000).slice(0, 2);
  app.innerHTML = `<section class="screen home">
    <header class="topbar home-top"><span></span><div class="row tb-right">
      <a class="icon-btn" href="/stats" data-link aria-label="Your stats">📊</a>
      <button class="icon-btn" data-ui="settings" aria-label="Settings">⚙️</button></div></header>
    <div class="hero">
      <h1 class="sr-only">CineLinks</h1>
      <img src="/img/logo.webp" alt="CineLinks logo" width="720" height="678">
      <p class="tagline">Connect the stars. <span>Beat the par.</span></p>
    </div>
    ${recent
      .map((s) => `<a class="btn block secondary rejoin" href="/room/${esc(s.code)}" data-link>↩ Back to your game · ${esc(s.code)}</a>`)
      .join("")}
    <a class="daily-tile" href="/daily" data-link id="daily-tile">
      <span class="dt-icon" aria-hidden="true">📅</span>
      <span class="dt-text"><b>Daily Challenge</b><small id="daily-sub">Same actors for everyone, every day</small></span>
      <span class="dt-go" id="daily-go">Play</span>
    </a>
    <nav class="modes" aria-label="Game modes">
      <button class="mode-tile primary-tile" data-home="quick">
        <span class="mt-icon" aria-hidden="true">⚡</span><b>Quick Play</b><small>One instant challenge</small></button>
      <a class="mode-tile" href="/golf" data-link>
        <span class="mt-icon" aria-hidden="true">⛳</span><b>Golf Mode</b><small>9 or 18 holes, solo</small></a>
      <a class="mode-tile" href="/create" data-link>
        <span class="mt-icon" aria-hidden="true">👥</span><b>Play with Friends</b><small>Create a game</small></a>
      <a class="mode-tile" href="/join" data-link>
        <span class="mt-icon" aria-hidden="true">🎟️</span><b>Join a Game</b><small>Enter a room code</small></a>
    </nav>
    <div class="home-links"><a href="/how" data-link>How to play</a><span aria-hidden="true">·</span><a href="/stats" data-link>Your stats</a></div>
  </section>`;
  $("[data-home=quick]").addEventListener("click", (e) => quickStart(e.currentTarget));
  loadDailyTile();
}

async function loadDailyTile() {
  try {
    dailyInfo = dailyInfo && dailyInfo.number === todayNumber() ? dailyInfo : await api("/api/daily");
  } catch {
    return;
  }
  const sub = $("#daily-sub");
  if (!sub) return;
  const done = getDaily().results[dailyInfo.number];
  const streak = currentStreak(dailyInfo.number);
  if (done) {
    $("#daily-go").textContent = "✓";
    $("#daily-tile").classList.add("done");
    clearInterval(homeTick);
    const tick = () => {
      const el = $("#daily-sub");
      if (!el) return clearInterval(homeTick);
      el.textContent = `#${dailyInfo.number} done · next in ${fmtCountdown(dailyInfo.nextAt - Date.now())}${streak ? ` · 🔥 ${streak}` : ""}`;
    };
    tick();
    homeTick = setInterval(tick, 1000);
  } else {
    sub.textContent = `#${dailyInfo.number} · Par ${dailyInfo.par}${streak ? ` · 🔥 ${streak} day streak` : ""}`;
  }
}

export const todayNumber = () => Math.floor((Date.now() - DAILY_EPOCH) / 86400000) + 1;

const playerName = () => store.get("name", "") || "You";

/** Quick Play: no name, no setup. One tap and the first challenge appears. */
export async function quickStart(btn) {
  if (btn) btn.disabled = true;
  const prefs = store.get("prefs", {});
  try {
    const r = await api("/api/rooms", {
      name: playerName(),
      solo: true,
      settings: { mode: "quick", difficulty: fixDiff(prefs.difficulty), timer: 0 },
    });
    saveSession(r.code, r);
    navigate(`/room/${r.code}`, location.pathname === "/quick");
  } catch (err) {
    toast(err.message, "error");
    if (btn) btn.disabled = false;
  }
}

// ---------- Golf Mode (solo) ----------
export function golfSetupScreen() {
  const prefs = store.get("prefs", {});
  const s = {
    mode: prefs.mode === "eighteen" ? "eighteen" : "nine",
    difficulty: fixDiff(prefs.difficulty),
    timer: prefs.timer ?? 0,
  };
  app.innerHTML = `<section class="screen">
    ${topbar()}
    <h2>Golf Mode</h2>
    <p class="muted">A solo round against par. Each hole starts where the last one finished.</p>
    <div class="hole-pick" data-seg="mode" role="group">
      <button type="button" data-value="nine" aria-pressed="${s.mode === "nine"}"><b>9</b><span>holes</span><small>Par 50</small></button>
      <button type="button" data-value="eighteen" aria-pressed="${s.mode === "eighteen"}"><b>18</b><span>holes</span><small>Par 100</small></button>
    </div>
    <div class="card">
      <div class="field"><label>Difficulty</label>${segmented("difficulty", ["easy", "medium", "hard"], s.difficulty, (o) => DIFF_LABEL[o])}
        <p class="small muted hint-line" id="diff-hint">${DIFF_HINT[s.difficulty]}</p></div>
      <div class="field"><label>Timer per hole</label>${segmented("timer", meta.rules.timerOptions, s.timer, timerLabel)}</div>
    </div>
    <div class="cta-bar"><button class="primary block big" id="tee-off">⛳ Tee off</button></div>
  </section>`;
  bindSegmented(app, (k, v) => {
    s[k] = k === "timer" ? Number(v) : v;
    if (k === "difficulty") $("#diff-hint").textContent = DIFF_HINT[v];
  });
  $("#tee-off").addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    store.set("prefs", { ...prefs, ...s });
    try {
      const r = await api("/api/rooms", { name: playerName(), solo: true, settings: s });
      saveSession(r.code, r);
      navigate(`/room/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      e.currentTarget.disabled = false;
    }
  });
}

// ---------- Play with Friends ----------
export function friendsSetupScreen() {
  const prefs = store.get("prefs", {});
  const s = { mode: prefs.fmode ?? "nine", difficulty: fixDiff(prefs.difficulty), timer: prefs.ftimer ?? 120 };
  app.innerHTML = `<section class="screen">
    ${topbar()}
    <h2>Play with Friends</h2>
    <p class="muted">Everyone gets the same actors. Different routes. Lowest score wins.</p>
    <form class="card" id="setup">
      <div class="field"><label for="name">Your name</label>
        <input id="name" maxlength="20" autocomplete="nickname" required value="${esc(store.get("name", ""))}" placeholder="So friends know it's you"></div>
      <div class="field"><label>Game</label>${segmented("mode", ["quick", "nine", "eighteen"], s.mode, (o) => MODE_LABEL[o])}</div>
      <div class="field"><label>Difficulty</label>${segmented("difficulty", ["easy", "medium", "hard"], s.difficulty, (o) => DIFF_LABEL[o])}</div>
      <div class="field"><label>Timer per ${s.mode === "quick" ? "challenge" : "hole"}</label>${segmented("timer", meta.rules.timerOptions, s.timer, timerLabel)}</div>
      <p class="small muted">You can change these in the lobby.</p>
      <div class="field"><button class="primary block big" type="submit">Create room</button></div>
    </form>
  </section>`;
  bindSegmented(app, (k, v) => (s[k] = k === "timer" ? Number(v) : v));
  $("#setup").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#name").value.trim();
    if (!name) return toast("Add your name so friends know who you are", "error");
    const btn = $("#setup button[type=submit]");
    btn.disabled = true;
    try {
      store.set("name", name);
      store.set("prefs", { ...prefs, fmode: s.mode, ftimer: s.timer, difficulty: s.difficulty });
      const r = await api("/api/rooms", { name, settings: s, solo: false });
      saveSession(r.code, r);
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
    ${topbar()}
    <h2>Join a Game</h2>
    <p class="muted">Enter the 5-character code from the host, or scan their QR code.</p>
    <form class="card" id="code-form">
      <label for="code">Room code</label>
      <input id="code" class="code-input" maxlength="5" autocomplete="off" autocapitalize="characters" spellcheck="false" required placeholder="ABCDE" inputmode="text">
      <div class="field"><button class="primary block big" type="submit">Find game</button></div>
    </form>
  </section>`;
  $("#code").focus();
  $("#code").addEventListener("input", (e) => (e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "")));
  $("#code-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const c = $("#code").value.trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(c)) return toast("Room codes are 5 letters and numbers", "error");
    navigate(`/join/${c}`);
  });
}

const tryAgain = (code) => `<a class="btn block" href="/join/${esc(code)}" data-link data-refresh>↻ Check again</a>`;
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
      return messageScreen("Room not found", `There's no game with the code ${code}. It may have expired, or the code may be mistyped.`, otherCode + home, "🔍");
    return messageScreen("Can't reach CineLinks", "Check your connection and try again.", tryAgain(code) + home, "📡");
  }
  if (info.solo) return messageScreen("That's a solo game", "This room is someone's solo round, so it can't be joined.", otherCode + home, "🎬");
  if (info.phase === "playing" || info.phase === "reveal") {
    return messageScreen(
      "Game in progress",
      `${info.host ?? "The host"}'s game is on ${info.settings.mode === "quick" ? `challenge ${info.hole}` : `hole ${info.hole} of ${info.holes}`}. New players can join when they start the next round.`,
      tryAgain(code) + `<a class="btn block primary" href="/" data-link>Play something while you wait</a>`,
      "🎬",
    );
  }
  if (info.phase === "finished")
    return messageScreen(
      "This game has finished",
      `If ${info.host ?? "the host"} starts another round, you'll be able to join.`,
      tryAgain(code) + home,
      "🏁",
    );
  if (info.full) return messageScreen("This room is full", `Rooms hold up to ${meta.rules.maxPlayers ?? 12} players.`, home, "🎟️");

  // Waiting room: the game hasn't started, so joining is open.
  app.innerHTML = `<section class="screen">
    ${topbar()}
    <div class="card invite center">
      <p class="eyebrow">You're invited to</p>
      <div class="room-code static">${esc(code)}</div>
      <p class="muted">${esc(info.host ?? "A friend")}'s game · ${MODE_LABEL[info.settings.mode]} · ${DIFF_LABEL[fixDiff(info.settings.difficulty)]}</p>
      <div class="who-row">${info.names.slice(0, 8).map((n) => avatar(n, "sm")).join("")}<span class="muted small">${info.players} waiting</span></div>
    </div>
    <form class="card" id="join">
      <label for="name">Your name</label>
      <input id="name" maxlength="20" autocomplete="nickname" required value="${esc(store.get("name", ""))}" placeholder="So friends know it's you">
      <div class="field"><button class="primary block big" type="submit">Join game</button></div>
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
export async function dailyScreen() {
  app.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Loading today's challenge…</div>`;
  let d;
  try {
    d = await api("/api/daily");
  } catch {
    return messageScreen("Can't reach CineLinks", "Check your connection and try again.", `<a class="btn block" href="/daily" data-link>↻ Try again</a>${home}`, "📡");
  }
  dailyInfo = d;
  const mine = getDaily().results[d.number];
  // An unfinished attempt on this device carries on where it left off.
  const live = store.get("daily:room");
  if (!mine && live?.number === d.number && store.get("session:" + live.code)) return navigate(`/room/${live.code}`, true);
  const streak = currentStreak(d.number);
  app.innerHTML = `<section class="screen daily">
    ${topbar()}
    <p class="eyebrow center">Daily Challenge #${d.number}</p>
    <h2 class="center">${mine ? "Today's result" : "Today's challenge"}</h2>
    <div class="matchup">
      <div class="actor-card">${avatar(d.start, "lg")}<span class="label">Start</span><span class="name">${esc(d.start)}</span></div>
      <div class="vs"><span class="reel" aria-hidden="true"></span><span class="par-chip">Par ${d.par}</span></div>
      <div class="actor-card target">${avatar(d.target, "lg")}<span class="label">⛳ Target</span><span class="name">${esc(d.target)}</span></div>
    </div>
    ${
      mine
        ? `<div class="card center"><p class="big-score">${mine.strokes}</p>
            <p>${mine.completed ? `${esc(scoreName(mine.strokes, mine.par))} · ${toPar(mine.strokes - mine.par)}` : "Didn't finish"}</p>
            ${mine.route ? chain(d.start, mine.route) : ""}
            <button class="primary block big field" id="share-daily">📤 Share result</button>
            <p class="small muted">Your share shows your score, not your route.</p></div>`
        : `<div class="cta-bar"><button class="primary block big" id="play-daily">▶ Play today's challenge</button></div>
           <p class="small muted center">One attempt counts. Everyone gets the same actors today.</p>`
    }
    <div class="card daily-meta">
      <div><b>🔥 ${streak}</b><span>day streak</span></div>
      <div><b>${getDaily().maxStreak}</b><span>best streak</span></div>
      <div><b id="next-daily">–</b><span>next challenge</span></div>
    </div>
  </section>`;
  const tick = () => {
    const el = $("#next-daily");
    if (!el) return clearInterval(homeTick);
    el.textContent = fmtCountdown(d.nextAt - Date.now());
  };
  clearInterval(homeTick);
  tick();
  homeTick = setInterval(tick, 1000);
  $("#share-daily")?.addEventListener("click", () => shareDailyResult(d.number));
  $("#play-daily")?.addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    try {
      const r = await api("/api/rooms", { name: playerName(), daily: true });
      saveSession(r.code, r);
      store.set("daily:room", { number: d.number, code: r.code });
      navigate(`/room/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      e.currentTarget.disabled = false;
    }
  });
}

// ---------- Personal stats ----------
export function statsScreen() {
  const s = getStats();
  const d = getDaily();
  const avg = s.completed ? (s.strokes / s.completed).toFixed(1) : "–";
  const best = (m) => (s.best[m] ? `${s.best[m].strokes} (${toPar(s.best[m].toPar)})` : "–");
  const tile = (n, label) => `<div class="stat"><b>${esc(n)}</b>${esc(label)}</div>`;
  app.innerHTML = `<section class="screen">
    ${topbar()}
    <h2>Your stats</h2>
    <p class="muted small">Kept on this device only. No account needed.</p>
    <div class="card"><div class="stats">
      ${tile(s.completed, "Challenges finished")}
      ${tile(avg, "Average strokes")}
      ${tile(best("nine"), "Best 9-hole round")}
      ${tile(best("eighteen"), "Best 18-hole round")}
      ${tile(currentStreak(todayNumber()), "Daily streak")}
      ${tile(d.maxStreak, "Best streak")}
      ${tile(s.wins, "Multiplayer wins")}
      ${tile(s.games, "Multiplayer games")}
    </div></div>
    <div class="card"><h3>Scoring</h3><div class="stats">
      ${tile(s.aces, "Holes in one")}
      ${tile(s.condors + s.albatrosses, "Albatrosses")}
      ${tile(s.eagles, "Eagles")}
      ${tile(s.birdies, "Birdies")}
      ${tile(s.pars, "Pars")}
      ${tile(s.bogeys + s.worse, "Bogeys or worse")}
    </div></div>
    <div class="card"><h3>Achievements</h3><ul class="badges">${achievements()
      .map((a) => `<li class="${a.got ? "got" : ""}"><span aria-hidden="true">${a.icon}</span><b>${esc(a.name)}</b><small>${esc(a.how)}</small></li>`)
      .join("")}</ul></div>
  </section>`;
}
