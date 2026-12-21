// CineLinks front end. Plain JavaScript, no build step.
// The server is the authority on game state; this file renders what it
// sends and forwards the player's actions over a WebSocket.

const $ = (sel, el = document) => el.querySelector(sel);
const app = $("#app");
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------- Storage ----------
const store = {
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

// ---------- Helpers ----------
const norm = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const toPar = (n) => (n === 0 ? "E" : n > 0 ? `+${n}` : `${n}`);
const parClass = (n) => (n < 0 ? "under" : n > 0 ? "over" : "even");
const MODE_LABEL = { quick: "Quick Play", nine: "9 holes", eighteen: "18 holes" };
const MODE_HINT = {
  quick: "One challenge at a time. Roll random actors, or pick your own to challenge friends.",
  nine: "Golf: nine holes, par 50, with a scorecard after every hole.",
  eighteen: "Golf: eighteen holes, par 100, with a scorecard after every hole.",
};
const isGolf = (v) => v.room.settings.mode !== "quick";
const DIFF_LABEL = { easy: "Easy", medium: "Medium", hard: "Hard" };
const DIFF_HINT = {
  easy: "Well-known, mostly recent stars.",
  medium: "Mostly big names, with some older films and a few lesser-known actors.",
  hard: "A mix: still mostly big names, plus classic-era stars and some deeper cuts.",
};
const fixDiff = (d) => (d === "standard" ? "medium" : DIFF_LABEL[d] ? d : "medium");
const timerLabel = (s) => (s === 0 ? "Untimed" : s < 60 ? `${s} sec` : `${s / 60} min`);
const fmtClock = (ms) => {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

function scoreName(strokes, par) {
  if (strokes === 1) return "Hole-in-one";
  const d = strokes - par;
  return { "-2": "Eagle", "-1": "Birdie", 0: "Par", 1: "Bogey", 2: "Double bogey", 3: "Triple bogey" }[d] ??
    (d < 0 ? `${-d} under par` : `${d} over par`);
}

let toastTimer;
function toast(message, kind = "") {
  const el = $("#toast");
  el.textContent = message;
  el.className = "toast " + kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3500);
}

function banner(text) {
  const el = $("#banner");
  el.textContent = text || "";
  el.hidden = !text;
}

function modal(html) {
  const el = $("#modal");
  if (!html) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<div class="modal-body" role="dialog" aria-modal="true">${html}</div>`;
  el.hidden = false;
  el.querySelector("button, input")?.focus();
}
$("#modal").addEventListener("click", (e) => {
  if (e.target.id === "modal" || e.target.closest("[data-close]")) modal(null);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#modal").hidden) modal(null);
});

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong"), { status: res.status });
  return data;
}

// ---------- Actor names for autocomplete ----------
let meta = { rules: { maxConnections: 10, incompletePenalty: 11, timerOptions: [0, 30, 60, 120, 180, 300] }, actors: [] };
async function loadMeta() {
  try {
    meta = await api("/api/meta");
    const list = document.createElement("datalist");
    list.id = "actor-list";
    list.innerHTML = meta.actors.map((n) => `<option value="${esc(n)}">`).join("");
    document.body.appendChild(list);
  } catch {}
}

// ---------- Router ----------
function navigate(path, replace = false) {
  history[replace ? "replaceState" : "pushState"]({}, "", path);
  route();
}
window.addEventListener("popstate", route);
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (a && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    navigate(a.getAttribute("href"));
  }
});

function route() {
  modal(null);
  const p = location.pathname;
  const roomMatch = p.match(/^\/room\/([A-Za-z0-9]{5})\/?$/);
  if (!roomMatch) leaveRoom();
  let m;
  if (p === "/" || p === "/index.html") return homeScreen();
  if (p === "/play") return setupScreen(true);
  if (p === "/create") return setupScreen(false);
  if (p === "/how") return howScreen();
  if ((m = p.match(/^\/join(?:\/([A-Za-z0-9]{5}))?\/?$/))) return joinScreen(m[1]?.toUpperCase());
  if (roomMatch) return enterRoom(roomMatch[1].toUpperCase());
  navigate("/", true);
}

const topbar = (right = "", compact = false) =>
  `<header class="topbar${compact ? " compact" : ""}"><a href="/" data-link class="brand"><img src="/img/mark.webp" alt="" width="36" height="36"><span class="wordmark"><span class="cine">Cine</span><span class="links">Links</span></span></a>${right}</header>`;

function segmented(name, options, value, labels) {
  return `<div class="segmented" role="group" data-seg="${name}">${options
    .map((o) => `<button type="button" data-value="${esc(o)}" aria-pressed="${String(o) === String(value)}">${esc(labels(o))}</button>`)
    .join("")}</div>`;
}

function bindSegmented(root, onChange) {
  root.querySelectorAll("[data-seg]").forEach((group) => {
    group.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-value]");
      if (!b) return;
      group.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      onChange(group.dataset.seg, b.dataset.value);
    });
  });
}

// ---------- Home ----------
function homeScreen() {
  const recent = store.sessions().filter((s) => Date.now() - (s.at || 0) < 6 * 3600_000).slice(0, 2);
  app.innerHTML = `<section class="screen">
    <div class="hero">
      <h1 class="sr-only">CineLinks</h1>
      <img src="/img/logo.webp" alt="CineLinks logo" width="720" height="678">
      <p class="tagline">Link two actors through their films.<br>Fewest strokes wins.</p>
    </div>
    ${recent
      .map(
        (s) => `<a class="btn block primary" href="/room/${esc(s.code)}" data-link>Return to game ${esc(s.code)}</a>`,
      )
      .join("")}
    <div class="menu">
      <a class="btn block ${recent.length ? "" : "primary"}" href="/create" data-link>Create a multiplayer game</a>
      <a class="btn block" href="/join" data-link>Join a game</a>
      <a class="btn block" href="/play" data-link>Play solo</a>
      <a class="btn block ghost" href="/how" data-link>How to play</a>
    </div>
  </section>`;
}

// ---------- Create / solo setup ----------
function setupScreen(solo) {
  const prefs = store.get("prefs", { mode: "nine", timer: 0, difficulty: "medium" });
  prefs.difficulty = fixDiff(prefs.difficulty);
  const settings = { ...prefs };
  app.innerHTML = `<section class="screen">
    ${topbar()}
    <h2>${solo ? "Play solo" : "Create a game"}</h2>
    <p class="muted">${solo ? "Play against par. No account needed." : "You'll get a room code and link to share with friends."}</p>
    <form class="card" id="setup">
      <div class="field"><label for="name">Your name</label>
        <input id="name" maxlength="20" autocomplete="nickname" required value="${esc(store.get("name", ""))}" placeholder="e.g. Sam"></div>
      <div class="field"><label>Game</label>${segmented("mode", ["quick", "nine", "eighteen"], settings.mode, (o) => MODE_LABEL[o])}
        <p class="small muted field" id="mode-hint">${MODE_HINT[settings.mode]}</p></div>
      <div class="field"><label>Timer per hole</label>${segmented("timer", meta.rules.timerOptions, settings.timer, timerLabel)}</div>
      <div class="field"><label>Difficulty</label>${segmented("difficulty", ["easy", "medium", "hard"], settings.difficulty, (o) => DIFF_LABEL[o])}
        <p class="small muted field" id="diff-hint">${DIFF_HINT[settings.difficulty]}</p></div>
      <div class="field"><button class="primary block" type="submit">${solo ? "Tee off" : "Create room"}</button></div>
    </form>
  </section>`;
  bindSegmented(app, (k, v) => {
    settings[k] = k === "timer" ? Number(v) : v;
    if (k === "mode") $("#mode-hint").textContent = MODE_HINT[v];
    if (k === "difficulty") $("#diff-hint").textContent = DIFF_HINT[v];
  });
  $("#setup").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#name").value.trim();
    if (!name) return toast("Please enter your name", "error");
    const btn = e.submitter || $("#setup button[type=submit]");
    btn.disabled = true;
    try {
      store.set("name", name);
      store.set("prefs", settings);
      const r = await api("/api/rooms", { name, settings, solo });
      saveSession(r.code, r);
      navigate(`/room/${r.code}`);
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
    }
  });
}

function saveSession(code, r) {
  store.set("session:" + code, { code, pid: r.playerId, token: r.token, name: r.name, at: Date.now() });
}

// ---------- Join ----------
async function joinScreen(code) {
  app.innerHTML = `<section class="screen">
    ${topbar()}
    <h2>Join a game</h2>
    <p class="muted" id="room-info">${code ? `Room ${esc(code)}` : "Enter the 5-character code from the host."}</p>
    <form class="card" id="join">
      <div class="field"><label for="code">Room code</label>
        <input id="code" class="code-input" maxlength="5" autocomplete="off" autocapitalize="characters" spellcheck="false" required value="${esc(code || "")}" placeholder="ABCDE"></div>
      <div class="field"><label for="name">Your name</label>
        <input id="name" maxlength="20" autocomplete="nickname" required value="${esc(store.get("name", ""))}" placeholder="e.g. Sam"></div>
      <div class="field"><button class="primary block" type="submit">Join game</button></div>
    </form>
  </section>`;
  if (code && store.get("session:" + code)) return navigate(`/room/${code}`, true);
  if (code) {
    api(`/api/rooms/${code}`)
      .then((i) => {
        $("#room-info").textContent =
          i.phase === "lobby"
            ? `Room ${code} · ${MODE_LABEL[i.settings.mode]} · ${i.players} player${i.players === 1 ? "" : "s"} waiting`
            : `Room ${code} has already started.`;
      })
      .catch(() => ($("#room-info").textContent = `Room ${code} was not found. Check the code.`));
    $("#name").focus();
  }
  $("#join").addEventListener("submit", async (e) => {
    e.preventDefault();
    const c = $("#code").value.trim().toUpperCase();
    const name = $("#name").value.trim();
    if (!/^[A-Z0-9]{5}$/.test(c)) return toast("Room codes are 5 letters and numbers", "error");
    if (!name) return toast("Please enter your name", "error");
    const btn = $("#join button[type=submit]");
    btn.disabled = true;
    try {
      store.set("name", name);
      const r = await api(`/api/rooms/${c}/join`, { name });
      saveSession(c, r);
      navigate(`/room/${c}`);
    } catch (err) {
      toast(err.status === 404 ? "Room not found. Check the code." : err.message, "error");
      btn.disabled = false;
    }
  });
}

// ---------- How to play ----------
function howScreen() {
  app.innerHTML = `<section class="screen how">
    ${topbar()}
    <h2>How to play</h2>
    <div class="card">
      <p>You get a <b>starting actor</b> and a <b>target actor</b>. Link them through films: name a movie the current actor was in, and a co-star from that movie. Keep going until you reach the target.</p>
      <p><b>Each link is one stroke.</b> Fewer strokes is better, just like golf.</p>
      <p class="muted small">Example: Tom Cruise → <i>A Few Good Men</i> → Kevin Bacon → <i>Apollo 13</i> → Tom Hanks is 2 strokes.</p>
    </div>
    <div class="card">
      <h3>Courses</h3>
      <ol>
        <li><b>Quick Play</b>: one link challenge at a time. The host rolls two random actors 🎲, or types in their own start and target actors to challenge friends, then picks the next one after the results. End the session whenever you like.</li>
        <li><b>9 holes</b> (par 50) or <b>18 holes</b> (par 100). A golf scorecard is shown between holes: birdies circled, bogeys boxed.</li>
        <li>The target of each hole becomes the start of the next, so you travel across the movie universe.</li>
        <li>Par 6 is the standard hole, a nod to six degrees of separation.</li>
      </ol>
      <table class="par-table"><tr><th>Par</th><th>Difficulty</th></tr>
        <tr><td>4</td><td>Easy: household names</td></tr><tr><td>5</td><td>Moderate</td></tr>
        <tr><td>6</td><td>Standard</td></tr><tr><td>7</td><td>Challenging: deeper cuts and different eras</td></tr></table>
    </div>
    <div class="card">
      <h3>Difficulty</h3>
      <ul>
        <li><b>Easy</b>: well-known, mostly recent stars.</li>
        <li><b>Medium</b>: mostly big names, with some older films and a few lesser-known actors.</li>
        <li><b>Hard</b>: still mostly big names, but with classic-era stars and some deeper cuts mixed in.</li>
      </ul>
    </div>
    <div class="card">
      <h3>Reached the target early?</h3>
      <p>Once you've typed a movie, tap <b>🎯 Target is in this movie too</b> under it if the target actor was also in that film. Your route ends there, and any links after it are removed.</p>
    </div>
    <div class="card">
      <h3>Scoring on a par 6</h3>
      <table class="par-table">
        <tr><td>1 stroke</td><td>Hole-in-one</td></tr><tr><td>4</td><td>Eagle</td></tr><tr><td>5</td><td>Birdie</td></tr>
        <tr><td>6</td><td>Par</td></tr><tr><td>7</td><td>Bogey</td></tr><tr><td>8</td><td>Double bogey</td></tr>
        <tr><td>No route</td><td>${meta.rules.incompletePenalty}-stroke penalty</td></tr></table>
      <p class="small muted">Routes can have up to ${meta.rules.maxConnections} links. Once you have a complete route it is saved, so you can hunt for a shorter one. If the timer runs out, your best saved route is submitted for you.</p>
    </div>
    <div class="card">
      <h3>Fair play</h3>
      <p>In this version, routes are checked by the players. After each hole everyone's routes are revealed. If you think a film or co-star is wrong, tap <b>Dispute</b>, and the host decides.</p>
    </div>
    <a class="btn block primary" href="/" data-link>Let's play</a>
  </section>`;
}

// ---------- Room connection ----------
const room = {
  code: null,
  session: null,
  ws: null,
  view: null,
  offset: 0,
  retries: 0,
  everOpened: false,
  closing: false,
  reconnectTimer: null,
  pingTimer: null,
  screenKey: null,
  autoStarted: false,
};

function leaveRoom() {
  if (!room.code) return;
  room.closing = true;
  clearTimeout(room.reconnectTimer);
  clearInterval(room.pingTimer);
  try {
    room.ws?.close(1000, "Left");
  } catch {}
  Object.assign(room, { code: null, session: null, ws: null, view: null, screenKey: null, retries: 0, everOpened: false });
  banner(null);
}

function enterRoom(code) {
  const session = store.get("session:" + code);
  if (!session) return navigate(`/join/${code}`, true);
  if (room.code === code && room.view) return renderRoom(true);
  leaveRoom();
  Object.assign(room, { code, session, closing: false, autoStarted: false });
  store.set("session:" + code, { ...session, at: Date.now() });
  app.innerHTML = `<p class="loading">Joining room ${esc(code)}…</p>`;
  connect();
}

function connect() {
  if (!room.code) return;
  const { pid, token } = room.session;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(
    `${proto}://${location.host}/api/rooms/${room.code}/ws?pid=${encodeURIComponent(pid)}&token=${encodeURIComponent(token)}`,
  );
  room.ws = ws;
  room.closing = false;
  ws.onopen = () => {
    room.retries = 0;
    room.everOpened = true;
    banner(null);
    clearInterval(room.pingTimer);
    room.pingTimer = setInterval(() => ws.readyState === 1 && ws.send("ping"), 25_000);
  };
  ws.onmessage = (e) => {
    if (e.data === "pong") return;
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch {
      return;
    }
    if (msg.type === "state") {
      room.view = msg;
      room.offset = msg.serverNow - Date.now();
      renderRoom();
    } else if (msg.type === "error") toast(msg.message, "error");
    else if (msg.type === "removed") room.removed = true;
  };
  ws.onclose = (e) => {
    clearInterval(room.pingTimer);
    if (room.closing || room.ws !== ws) return;
    if (e.code === 4003 || room.removed) {
      store.del("session:" + room.code);
      const code = room.code;
      leaveRoom();
      return messageScreen("You were removed from the game", `The host removed you from room ${code}.`);
    }
    if (e.code === 4004) {
      store.del("session:" + room.code);
      leaveRoom();
      return messageScreen("This game has ended", "The room expired after a period of inactivity.");
    }
    room.retries++;
    if (!room.everOpened && room.retries >= 3) return checkRoomAfterFailure();
    banner("Connection lost. Reconnecting…");
    const delay = Math.min(10_000, 500 * 2 ** room.retries);
    room.reconnectTimer = setTimeout(connect, delay);
  };
}

async function checkRoomAfterFailure() {
  const code = room.code;
  try {
    await api(`/api/rooms/${code}`);
    room.reconnectTimer = setTimeout(connect, 5000);
    banner("Can't reach the game. Still trying…");
  } catch (err) {
    if (err.status === 404) {
      store.del("session:" + code);
      leaveRoom();
      messageScreen("Game not found", `Room ${code} no longer exists.`);
    } else {
      room.reconnectTimer = setTimeout(connect, 5000);
      banner("You appear to be offline. Retrying…");
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && room.code && room.ws && room.ws.readyState > 1) {
    clearTimeout(room.reconnectTimer);
    connect();
  }
});
window.addEventListener("online", () => {
  if (room.code && room.ws && room.ws.readyState > 1) {
    clearTimeout(room.reconnectTimer);
    connect();
  }
});

function send(msg) {
  if (room.ws?.readyState === 1) room.ws.send(JSON.stringify(msg));
  else toast("Reconnecting… try again in a moment", "error");
}

function messageScreen(title, text) {
  app.innerHTML = `<section class="screen">${topbar()}<div class="card center"><h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
    <a class="btn primary" href="/" data-link>Back to home</a></div></section>`;
}

// ---------- Room rendering ----------
const me = () => room.view.players.find((p) => p.id === room.view.you.id);
const nameOf = (id) => room.view.players.find((p) => p.id === id)?.name ?? "Former player";
const now = () => Date.now() + room.offset;

function screenKey(v) {
  const r = v.room;
  if (r.phase === "playing") return `play:${r.round}:${v.current.number}:${v.mine.submitted ? 1 : 0}`;
  if (r.phase === "reveal") return `reveal:${r.round}:${v.current.number}`;
  return `${r.phase}:${r.round}`;
}

function renderRoom(force = false) {
  const v = room.view;
  if (!v) return;
  // A solo game skips the lobby.
  if (v.room.solo && v.room.phase === "lobby" && v.you.isHost && !room.autoStarted) {
    room.autoStarted = true;
    send({ type: "start", challenge: { kind: "random" } });
  }
  if (v.room.phase === "playing") Object.assign(challengeDraft, { start: "", target: "" });
  if (v.room.phase !== "lobby") room.autoStarted = false;

  const key = screenKey(v);
  if (!force && key === room.screenKey && v.room.phase === "playing") return updatePlayLive();
  const scrollKeep = key === room.screenKey ? window.scrollY : 0;
  // Keep the cursor where it was if the same screen is redrawn while typing.
  const active = document.activeElement;
  const focusId = key === room.screenKey && active?.id ? active.id : null;
  const caret = focusId ? active.selectionStart : null;
  room.screenKey = key;
  if (v.room.phase === "lobby") lobbyScreen(v);
  else if (v.room.phase === "playing") v.mine.submitted ? waitingScreen(v) : playScreen(v);
  else if (v.room.phase === "reveal") revealScreen(v);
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

function hostNotice(v) {
  if (v.room.solo || v.you.isHost || v.room.hostConnected) return "";
  return `<div class="card small row between"><span class="muted">${esc(nameOf(v.room.hostId))} (host) has disconnected.</span>
    <button class="small-btn" data-act="claimHost">Take over as host</button></div>`;
}

function roomTopbar(v, extra = "") {
  const pills = [];
  if (v.current && v.room.phase !== "lobby")
    pills.push(
      isGolf(v)
        ? `<span class="pill">Hole ${v.current.number}/${v.room.totalHoles}</span>`
        : `<span class="pill">Challenge ${v.current.number}</span>`,
    );
  return topbar(`<div class="row">${pills.join("")}${extra}${
    v.room.phase !== "lobby" && isGolf(v)
      ? `<button class="small-btn ghost" data-act="scorecard" aria-label="Show scorecard">Scorecard</button>`
      : ""
  }</div>`, true);
}

// Shared click handling for every room screen.
app.addEventListener("click", (e) => {
  const b = e.target.closest("[data-act]");
  if (!b || !room.view) return;
  const act = b.dataset.act;
  const id = b.dataset.id;
  const actions = {
    start: () => send({ type: "start" }),
    advance: () => send({ type: "advance" }),
    endHole: () => confirmModal("End this hole now?", "Players who haven't submitted get their best saved route, or the penalty.", "End hole", () => send({ type: "endHole" })),
    playAgain: () => send({ type: "playAgain" }),
    claimHost: () => send({ type: "claimHost" }),
    remove: () => confirmModal(`Remove ${nameOf(id)}?`, "They will be taken out of the game.", "Remove", () => send({ type: "remove", playerId: id })),
    makeHost: () => confirmModal(`Make ${nameOf(id)} the host?`, "They will control the game.", "Make host", () => send({ type: "transferHost", playerId: id })),
    dispute: () => send({ type: "dispute", playerId: id }),
    uphold: () => send({ type: "resolve", playerId: id, decision: "upheld" }),
    reject: () => send({ type: "resolve", playerId: id, decision: "rejected" }),
    adjust: () => adjustModal(id),
    scorecard: () => modal(`<div class="row between"><h2>Scorecard</h2><button class="icon-btn" data-close aria-label="Close">✕</button></div>${golfCard(room.view)}`),
    // Quick Play challenges
    randomChallenge: () => sendChallenge({ kind: "random" }),
    customChallenge: () => customChallenge(),
    dice: () => rollActor(b.dataset.for),
    endSession: () =>
      confirmModal("End the session?", "Everyone will see the final standings.", "End session", () => send({ type: "endSession" })),
    copyLink: () => copyInvite(),
    share: () => shareInvite(),
    leave: () => confirmModal("Leave this game?", "You can come back with the same device while the game is running.", "Leave", () => navigate("/")),
    // Route builder
    addLink: () => addLink(),
    removeLink: () => removeLink(Number(b.dataset.i)),
    finishHere: () => finishHere(Number(b.dataset.i)),
    clearRoute: () => clearRoute(),
    submitRoute: () => submitBuilt(),
    submitSaved: () => send({ type: "submit" }),
    giveUp: () => giveUpModal(),
  };
  actions[act]?.();
});

function confirmModal(title, text, okLabel, onOk) {
  modal(`<h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
    <div class="row"><button class="grow" data-close>Cancel</button><button class="grow primary" id="m-ok">${esc(okLabel)}</button></div>`);
  $("#m-ok").addEventListener("click", () => {
    modal(null);
    onOk();
  });
}

function adjustModal(id) {
  const max = room.view.room.rules.incompletePenalty;
  modal(`<h2>Correct ${esc(nameOf(id))}'s score</h2>
    <label for="m-strokes">Strokes for this hole (1–${max})</label>
    <input id="m-strokes" type="number" inputmode="numeric" min="1" max="${max}" value="">
    <div class="row field"><button class="grow" data-close>Cancel</button><button class="grow primary" id="m-ok">Save score</button></div>`);
  $("#m-ok").addEventListener("click", () => {
    const n = Number($("#m-strokes").value);
    if (!Number.isInteger(n) || n < 1 || n > max) return toast(`Enter a number from 1 to ${max}`, "error");
    modal(null);
    send({ type: "resolve", playerId: id, decision: "adjusted", strokes: n });
  });
}

// ---------- Lobby ----------
function inviteUrl() {
  return `${location.origin}/join/${room.code}`;
}
async function copyInvite() {
  try {
    await navigator.clipboard.writeText(inviteUrl());
    toast("Invite link copied");
  } catch {
    modal(`<h2>Invite link</h2><input readonly value="${esc(inviteUrl())}" id="m-link"><div class="field"><button class="block" data-close>Done</button></div>`);
    $("#m-link").select();
  }
}
async function shareInvite() {
  try {
    await navigator.share({ title: "Join my CineLinks game", text: `Join my CineLinks game. Room code ${room.code}`, url: inviteUrl() });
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

function lobbyScreen(v) {
  const isHost = v.you.isHost;
  const s = v.room.settings;
  const players = v.players
    .map(
      (p) => `<li><span class="dot ${p.connected ? "" : "off"}" title="${p.connected ? "Connected" : "Disconnected"}"></span>
      <span class="grow">${esc(p.name)}${p.id === v.you.id ? ' <span class="muted">(you)</span>' : ""}</span>
      ${p.isHost ? '<span class="tag">Host</span>' : ""}
      ${isHost && p.id !== v.you.id ? `<button class="icon-btn small" data-act="makeHost" data-id="${esc(p.id)}" aria-label="Make ${esc(p.name)} host">★</button><button class="icon-btn danger small" data-act="remove" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">✕</button>` : ""}</li>`,
    )
    .join("");
  const settingsBlock = isHost
    ? `<div class="field"><label>Game</label>${segmented("mode", ["quick", "nine", "eighteen"], s.mode, (o) => MODE_LABEL[o])}</div>
       <p class="small muted field">${MODE_HINT[s.mode]}</p>
       <div class="field"><label>Timer per ${s.mode === "quick" ? "challenge" : "hole"}</label>${segmented("timer", meta.rules.timerOptions, s.timer, timerLabel)}</div>
       <div class="field"><label>Difficulty</label>${segmented("difficulty", ["easy", "medium", "hard"], fixDiff(s.difficulty), (o) => DIFF_LABEL[o])}
         <p class="small muted field">${DIFF_HINT[fixDiff(s.difficulty)]}</p></div>`
    : `<p>${MODE_LABEL[s.mode]} · ${timerLabel(s.timer)} · ${DIFF_LABEL[fixDiff(s.difficulty)]}</p><p class="small muted">${DIFF_HINT[fixDiff(s.difficulty)]}</p><p class="small muted">${MODE_HINT[s.mode]}</p>`;
  app.innerHTML = `<section class="screen">
    ${topbar(`<button class="small-btn ghost" data-act="leave">Leave</button>`)}
    ${hostNotice(v)}
    <div class="card gold-edge center">
      <p class="muted small">Room code</p>
      <div class="room-code" aria-label="Room code ${esc(v.room.code.split("").join(" "))}">${esc(v.room.code)}</div>
      <div class="qr">${qrImage(inviteUrl())}</div>
      <div class="row">
        <button class="grow" data-act="copyLink">Copy invite link</button>
        ${navigator.share ? '<button class="grow" data-act="share">Share</button>' : ""}
      </div>
    </div>
    <div class="card">
      <h3>Players (${v.players.length})</h3>
      <ul class="players">${players}</ul>
    </div>
    <div class="card">
      <h3>Settings</h3>
      ${settingsBlock}
    </div>
    ${
      isHost
        ? s.mode === "quick"
          ? challengePanel(v, false)
          : `<button class="primary block" data-act="start">Start game${v.players.length > 1 ? ` with ${v.players.length} players` : ""}</button>`
        : `<p class="center muted">Waiting for ${esc(nameOf(v.room.hostId))} to ${s.mode === "quick" ? "set the first challenge" : "start the game"}…</p>`
    }
  </section>`;
  if (isHost) bindSegmented(app, onSegment(s));
}

// ---------- Quick Play challenges ----------
const challengeDraft = { start: "", target: "", par: 6 };

/** Segmented-control handler for host screens: settings, or the challenge par. */
const onSegment = (settings) => (k, val) => {
  if (k === "cpar") challengeDraft.par = Number(val);
  else send({ type: "settings", settings: { ...settings, [k]: k === "timer" ? Number(val) : val } });
};

function challengePanel(v, next) {
  const actorBox = (field, label) => `<div class="field"><label for="c-${field}">${label}</label>
      <div class="row"><input id="c-${field}" class="grow" list="actor-list" maxlength="80" placeholder="Add actor"
        autocomplete="off" autocapitalize="words" value="${esc(challengeDraft[field])}">
      <button type="button" class="icon-btn dice" data-act="dice" data-for="${field}" aria-label="Random ${label.toLowerCase()}">🎲</button></div></div>`;
  return `<div class="card gold-edge" id="challenge-card">
    <h3>${next ? "Next challenge" : "First challenge"}</h3>
    <button type="button" class="primary block" data-act="randomChallenge">🎲 Random actors</button>
    <p class="center muted small or">or pick your own to challenge your friends</p>
    ${actorBox("start", "Start actor")}
    ${actorBox("target", "Target actor")}
    <div class="field"><label>Par</label>${segmented("cpar", [4, 5, 6, 7], challengeDraft.par, (o) => `Par ${o}`)}</div>
    <button type="button" class="secondary block field" data-act="customChallenge">Start this challenge</button>
    ${next ? `<button type="button" class="ghost block field" data-act="endSession">End session and see results</button>` : ""}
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
    const pool = meta.actors.filter((n) => norm(n) !== norm(other)); // offline fallback
    name = pool[Math.floor(Math.random() * pool.length)];
  }
  if (!name) return;
  challengeDraft[field] = name;
  const el = $(`#c-${field}`);
  if (el) el.value = name;
}

app.addEventListener("input", (e) => {
  const id = e.target.id;
  if (id === "c-start") challengeDraft.start = e.target.value;
  if (id === "c-target") challengeDraft.target = e.target.value;
});

/** Quick Play results so far: each challenge with everyone's strokes. */
function challengeList(v) {
  return v.holes
    .map((h) => {
      const res = v.results[h.number] || {};
      const chips = v.leaderboard
        .map((r) => {
          const x = res[r.id];
          const n = x ? x.override ?? x.strokes : null;
          return `<span class="chip ${r.id === v.you.id ? "me" : ""}">${esc(r.name)} <b class="${n === null ? "" : parClass(n - h.par)}">${n ?? "–"}</b></span>`;
        })
        .join("");
      return `<div class="result"><div class="result-head"><span class="who">${h.number}. ${esc(h.start)} → ${esc(h.target)}</span>
        <span class="label">Par ${h.par}</span></div><div class="row wrap field">${chips}</div></div>`;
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
 * A paper-style golf card: front nine (OUT) and, on 18-hole courses, back
 * nine (IN). Birdies are circled, bogeys boxed, as on a real card. Pars of
 * holes not yet played stay blank: future holes are kept secret.
 */
function golfCard(v) {
  const total = v.room.totalHoles;
  const par = new Map(v.holes.map((h) => [h.number, h.par]));
  const current = v.current?.number;
  const nines = total > 9 ? [[1, 9, "Out"], [10, 18, "In"]] : [[1, total, "Out"]];
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const cur = (n) => (n === current ? ' class="cur"' : "");
  const tables = nines
    .map(([a, b, label], idx) => {
      const nums = range(a, b);
      const last = idx === nines.length - 1;
      const parSum = nums.reduce((t, n) => t + (par.get(n) || 0), 0);
      const rows = v.leaderboard
        .map((r) => {
          const sum = nums.reduce((t, n) => t + (r.holes[n - 1] ?? 0), 0);
          const played = nums.some((n) => r.holes[n - 1] !== null && r.holes[n - 1] !== undefined);
          return `<tr class="${r.id === v.you.id ? "me" : ""}"><td class="name">${esc(r.name)}</td>
            ${nums.map((n) => `<td${cur(n)}>${golfMark(r.holes[n - 1], par.get(n))}</td>`).join("")}
            <td class="tot">${played ? sum : ""}</td>
            ${last ? `<td class="tot">${r.strokes}<small class="${parClass(r.toPar)}">${toPar(r.toPar)}</small></td>` : ""}</tr>`;
        })
        .join("");
      return `<table class="gc-table">
        <tr class="gc-hole"><th class="name">Hole</th>${nums.map((n) => `<th${cur(n)}>${n}</th>`).join("")}<th class="tot">${label}</th>${last ? '<th class="tot">Tot</th>' : ""}</tr>
        <tr class="gc-par"><td class="name">Par</td>${nums.map((n) => `<td${cur(n)}>${par.get(n) ?? ""}</td>`).join("")}<td>${parSum || ""}</td>${last ? `<td>${v.room.coursePar}</td>` : ""}</tr>
        ${rows}</table>`;
    })
    .join("");
  return `<div class="golfcard">
    <div class="gc-head"><img src="/img/mark.webp" alt="" width="30" height="30"><span>Scorecard</span><span class="gc-room">Room ${esc(v.room.code)}</span></div>
    ${tables}
    <div class="gc-legend"><span><span class="gm eagle">3</span>Eagle</span><span><span class="gm birdie">5</span>Birdie</span>
      <span><span class="gm bogey">7</span>Bogey</span><span><span class="gm dbl">8</span>Double+</span></div>
  </div>`;
}

// ---------- Playing ----------
// A route is a list of links. Each link is a movie plus the co-star it leads
// to. The last link always leads to the target, so it has no actor box.
// Boxes for par-many links are laid out ready to fill in.
const build = { key: null, links: [] };
let autosaveTimer = null;
let lastSaved = "";

const blankLinks = (n) => Array.from({ length: n }, () => ({ movie: "", actor: "" }));

function buildKey(v) {
  return `links:${room.code}:${v.room.round}:${v.current.number}`;
}
function loadBuild(v) {
  const key = buildKey(v);
  if (build.key === key) return;
  build.key = key;
  const saved = store.get(key, null);
  build.links =
    Array.isArray(saved) && saved.length ? saved : blankLinks(Math.min(v.current.par, v.room.rules.maxConnections));
  lastSaved = "";
}
function persistBuild() {
  store.set(build.key, build.links);
}

/** The route in the form the server takes: [{movie, actor}], ending on the target. */
function routeSteps() {
  const target = room.view.current.target;
  return build.links.map((l, i) => ({
    movie: l.movie.trim(),
    actor: i === build.links.length - 1 ? target : l.actor.trim(),
  }));
}
const routeComplete = () => build.links.length > 0 && routeSteps().every((s) => s.movie && s.actor);
/** Index of a link whose co-star is already the target, if any (reached it early). */
const reachedTargetAt = () =>
  build.links.findIndex(
    (l, i) => i < build.links.length - 1 && l.actor.trim() && norm(l.actor) === norm(room.view.current.target),
  );

function matchup(v) {
  return `<div class="matchup">
    <div class="actor-card"><span class="label">Start</span><span class="name">${esc(v.current.start)}</span></div>
    <span class="arrow" aria-hidden="true">→</span>
    <div class="actor-card target"><span class="label">Target</span><span class="name">${esc(v.current.target)}</span></div>
  </div>`;
}

function timerPill(v) {
  if (!v.current.deadline) return `<span class="pill">Par ${v.current.par}</span>`;
  return `<span class="pill">Par ${v.current.par}</span><span class="pill timer" data-timer>${fmtClock(v.current.deadline - now())}</span>`;
}

function playScreen(v) {
  loadBuild(v);
  app.innerHTML = `<section class="screen">
    ${roomTopbar(v, timerPill(v))}
    <div id="host-live"></div>
    ${matchup(v)}
    <div id="saved-line"></div>
    <div id="builder"></div>
    <div class="card field"><div id="status-live"></div></div>
  </section>`;
  renderBuilder();
  updatePlayLive();
}

function renderBuilder() {
  const v = room.view;
  const el = $("#builder");
  if (!el || !v?.current) return;
  const max = v.room.rules.maxConnections;
  const n = build.links.length;
  const target = v.current.target;
  const rows = build.links
    .map((l, i) => {
      const last = i === n - 1;
      return `<li class="conn" data-i="${i}">
        <span class="bullet" aria-hidden="true">${i + 1}</span>
        <div class="conn-body">
          <div class="conn-top"><span class="label">Link ${i + 1}</span>
            ${n > 1 ? `<button type="button" class="del" data-act="removeLink" data-i="${i}" aria-label="Delete link ${i + 1}">✕ Delete</button>` : ""}
          </div>
          <div class="slot movie"><span class="ico" aria-hidden="true">🎬</span>
            <input data-field="movie" data-i="${i}" maxlength="80" placeholder="Add movie" value="${esc(l.movie)}"
              aria-label="Link ${i + 1}: movie" autocomplete="off" autocapitalize="words" enterkeyhint="next"></div>
          ${
            last
              ? `<div class="into-target">→ <b>${esc(target)}</b><span class="muted small">target</span></div>`
              : `<button type="button" class="finish-here" data-act="finishHere" data-i="${i}" hidden>
                  🎯 <span><b>${esc(target)}</b> is in this movie too: finish here</span></button>
                <div class="slot actor"><span class="ico" aria-hidden="true">★</span>
                <input data-field="actor" data-i="${i}" maxlength="80" list="actor-list" placeholder="Add actor" value="${esc(l.actor)}"
                  aria-label="Link ${i + 1}: co-star" autocomplete="off" autocapitalize="words" enterkeyhint="next"></div>`
          }
        </div></li>`;
    })
    .join("");
  el.innerHTML = `
    <div class="ladder-head">
      <span class="strokes"><b id="stroke-count">0</b> <span class="muted" id="stroke-word"></span>
        <span class="pips" id="pips" aria-hidden="true"></span></span>
      <button type="button" class="small-btn ghost" data-act="clearRoute">Clear all</button>
    </div>
    <ol class="ladder">
      <li class="node start"><span class="bullet" aria-hidden="true">S</span><span class="who"><small>Start</small>${esc(v.current.start)}</span></li>
      ${rows}
      <li class="node end"><span class="bullet" aria-hidden="true">⚑</span><span class="who"><small>Target</small>${esc(target)}</span></li>
    </ol>
    <button type="button" class="add-conn" data-act="addLink" ${n >= max ? "disabled" : ""}>+ Add a link${n >= max ? ` (limit ${max})` : ""}</button>
    <div class="submit-bar">
      <div class="row">
        <button type="button" class="danger" data-act="giveUp">Give up</button>
        <button type="button" class="primary grow" id="submit-route" data-act="submitRoute">Submit</button>
      </div>
      <p class="hint" id="submit-hint"></p>
    </div>`;
  refreshBuilder();
}

/** Update counts, buttons and hints without redrawing (so typing is never interrupted). */
function refreshBuilder() {
  const v = room.view;
  const btn = $("#submit-route");
  if (!btn) return;
  const n = build.links.length;
  const complete = routeComplete();
  // The counter only counts links that are filled in, so it ticks up as you go.
  const filledFlags = build.links.map((l, i) => Boolean(l.movie.trim() && (i === n - 1 || l.actor.trim())));
  const filled = filledFlags.filter(Boolean).length;
  const counter = $("#stroke-count");
  if (counter.textContent !== String(filled)) {
    counter.textContent = String(filled);
    counter.classList.remove("bump");
    void counter.offsetWidth; // restart the animation
    counter.classList.add("bump");
  }
  counter.classList.toggle("over", filled > v.current.par);
  $("#stroke-word").textContent = `stroke${filled === 1 ? "" : "s"} · par ${v.current.par}`;
  $("#pips").innerHTML = filledFlags.map((f) => `<span class="pip${f ? " on" : ""}"></span>`).join("");
  btn.disabled = !complete;
  btn.textContent = complete ? `Submit ${n} stroke${n === 1 ? "" : "s"}` : "Submit";
  const empty = build.links.reduce(
    (c, l, i) => c + (l.movie.trim() ? 0 : 1) + (i < n - 1 && !l.actor.trim() ? 1 : 0),
    0,
  );
  $("#submit-hint").textContent = complete
    ? `${scoreName(n, v.current.par)}. Saved. Delete links to try for fewer strokes.`
    : `${empty} box${empty === 1 ? "" : "es"} left to fill`;
  // "Target is in this movie" appears on every link once its movie is filled
  // in, and is highlighted if the co-star typed there is the target.
  const hit = reachedTargetAt();
  document.querySelectorAll(".finish-here").forEach((b) => {
    const i = Number(b.dataset.i);
    b.hidden = !build.links[i]?.movie.trim();
    b.classList.toggle("hit", i === hit);
  });
  document.querySelectorAll(".conn").forEach((li) => {
    const i = Number(li.dataset.i);
    const l = build.links[i];
    li.classList.toggle("filled", Boolean(l && l.movie.trim() && (i === n - 1 || l.actor.trim())));
  });
}

// Completed routes are saved on the server as soon as they are finished, so
// a timeout or a lost connection never costs the player a finished route.
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    const v = room.view;
    if (!build.key || !routeComplete() || v?.room.phase !== "playing" || v.mine.submitted) return;
    const steps = routeSteps();
    const sig = JSON.stringify(steps);
    if (sig === lastSaved) return;
    lastSaved = sig;
    send({ type: "save", route: steps });
  }, 500);
}

app.addEventListener("input", (e) => {
  const f = e.target.closest?.("input[data-field]");
  if (!f || !build.key) return;
  const link = build.links[Number(f.dataset.i)];
  if (!link) return;
  link[f.dataset.field] = f.value;
  persistBuild();
  refreshBuilder();
  scheduleAutosave();
});

// Enter moves to the next box.
app.addEventListener("keydown", (e) => {
  const f = e.target.closest?.("input[data-field]");
  if (!f || e.key !== "Enter") return;
  e.preventDefault();
  const inputs = [...document.querySelectorAll("input[data-field]")];
  const next = inputs[inputs.indexOf(f) + 1];
  if (next) next.focus();
  else f.blur();
});

function addLink() {
  if (build.links.length >= room.view.room.rules.maxConnections) return;
  build.links.push({ movie: "", actor: "" });
  persistBuild();
  renderBuilder();
  // The link that used to be last now needs its co-star.
  $(`input[data-field=actor][data-i="${build.links.length - 2}"]`)?.focus();
}

function removeLink(i) {
  if (build.links.length <= 1) return;
  build.links.splice(i, 1);
  persistBuild();
  renderBuilder();
  scheduleAutosave();
}

/** End the route at link i: its movie leads straight to the target. */
function finishHere(i) {
  const apply = () => {
    build.links = build.links.slice(0, i + 1);
    build.links[i].actor = "";
    persistBuild();
    renderBuilder();
    scheduleAutosave();
    const n = i + 1;
    toast(`Route ends at link ${n}: ${n} stroke${n === 1 ? "" : "s"}`);
  };
  const later = build.links.slice(i + 1).some((l) => l.movie.trim() || l.actor.trim());
  if (later)
    confirmModal(
      "Finish at this link?",
      `${room.view.current.target} is in this movie, so your route ends here. The links after it will be removed.`,
      "Finish here",
      apply,
    );
  else apply();
}

function clearRoute() {
  confirmModal("Clear your route?", "All boxes will be emptied. Any saved route stays saved.", "Clear", () => {
    build.links = blankLinks(Math.min(room.view.current.par, room.view.room.rules.maxConnections));
    persistBuild();
    renderBuilder();
  });
}

function submitBuilt() {
  if (!routeComplete()) return toast("Fill in every movie and actor first", "error");
  clearTimeout(autosaveTimer); // a late save after submitting would be refused
  send({ type: "submit", route: routeSteps() });
}

function giveUpModal() {
  const saved = room.view.mine.saved;
  modal(`<h2>Give up this hole?</h2>
    <p class="muted">You'll take the ${room.view.room.rules.incompletePenalty}-stroke penalty.</p>
    ${saved ? `<p>You have a saved route of <b>${saved.length}</b> strokes. Submit that instead?</p>` : ""}
    <div class="stack">
      ${saved ? `<button class="primary block" id="m-saved">Submit saved route (${saved.length})</button>` : ""}
      <button class="danger block" id="m-giveup">Give up (${room.view.room.rules.incompletePenalty} strokes)</button>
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

function playerStatusList(v) {
  if (v.room.solo) return "";
  const done = v.players.filter((p) => p.submitted).length;
  return `<div class="row between"><h3>Players</h3><span class="muted small">${done} of ${v.players.length} submitted</span></div>
    <ul class="players">${v.players
      .map(
        (p) => `<li><span class="dot ${p.connected ? "" : "off"}"></span><span class="grow">${esc(p.name)}${p.id === v.you.id ? ' <span class="muted">(you)</span>' : ""}</span>
        ${p.submitted ? '<span class="tag ok">Submitted</span>' : '<span class="tag wait">Playing</span>'}
        ${v.you.isHost && p.id !== v.you.id ? `<button class="icon-btn danger small" data-act="remove" data-id="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">✕</button>` : ""}</li>`,
      )
      .join("")}</ul>`;
}

function hostHoleControls(v) {
  if (!v.you.isHost || v.room.solo) return "";
  return `<div class="field"><button class="block ghost" data-act="endHole">End hole now</button>
    <p class="small muted center">Use this if a player has left or the game is stuck.</p></div>`;
}

function updatePlayLive() {
  const v = room.view;
  const saved = v.mine.saved;
  const savedEl = $("#saved-line");
  if (savedEl)
    savedEl.innerHTML = saved
      ? `<div class="saved-line"><span>Saved route: <b>${saved.length}</b> stroke${saved.length === 1 ? "" : "s"}</span>
         <button class="small-btn primary" data-act="submitSaved">Submit it</button></div>`
      : "";
  const hostEl = $("#host-live");
  if (hostEl) hostEl.innerHTML = hostNotice(v);
  const status = $("#status-live");
  if (status) {
    status.innerHTML = playerStatusList(v) + hostHoleControls(v);
    status.parentElement.hidden = !status.innerHTML.trim();
  }
  updateTimers();
}

function waitingScreen(v) {
  const r = v.mine.submitted;
  const routeText = r.route ? routeLine(v.current.start, r.route) : `<span class="muted">No route: ${r.strokes} strokes</span>`;
  app.innerHTML = `<section class="screen">
    ${roomTopbar(v, timerPill(v))}
    <div id="host-live"></div>
    ${matchup(v)}
    <div class="card gold-edge center">
      <p class="muted small">Your score is locked in</p>
      <div class="big-score">${r.strokes}</div>
      <p class="label">${r.status === "completed" ? esc(scoreName(r.strokes, v.current.par)) : "Penalty"}</p>
      <p class="route-text">${routeText}</p>
    </div>
    <div class="card"><div id="status-live"></div></div>
    <p class="center muted">Waiting for everyone to finish…</p>
  </section>`;
  updatePlayLive();
}

function routeLine(start, route) {
  return [`<b>${esc(start)}</b>`, ...route.map((s) => `<i>${esc(s.movie)}</i> → <b>${esc(s.actor)}</b>`)].join(" → ");
}

function updateTimers() {
  const v = room.view;
  const deadline = v?.current?.deadline;
  document.querySelectorAll("[data-timer]").forEach((el) => {
    if (!deadline || v.room.phase !== "playing") return;
    const left = deadline - now();
    el.textContent = left > 0 ? fmtClock(left) : "Time's up";
    el.classList.toggle("low", left <= 10_000);
  });
}
setInterval(updateTimers, 250);

// ---------- Reveal ----------
function revealScreen(v) {
  const n = v.current.number;
  const results = v.results[n] || {};
  const mine = results[v.you.id];
  const rows = Object.entries(results)
    .map(([pid, r]) => ({ pid, r, strokes: r.override ?? r.strokes }))
    .sort((a, b) => a.strokes - b.strokes);
  const golf = isGolf(v);
  const isLast = golf && n >= v.room.totalHoles;
  const list = rows
    .map(({ pid, r, strokes }) => {
      const mineRow = pid === v.you.id;
      const disputed = (r.disputedBy || []).length > 0;
      const iDisputed = (r.disputedBy || []).includes(v.you.id);
      const canDispute = !v.room.solo && !mineRow && r.status === "completed" && !iDisputed && r.resolution !== "rejected";
      const route = r.route ? routeLine(v.current.start, r.route) : r.status === "gave-up" ? "Gave up" : "No completed route";
      return `<div class="result">
        <div class="result-head"><span class="who">${esc(nameOf(pid))}${mineRow ? ' <span class="muted">(you)</span>' : ""}</span>
          <span class="label">${esc(r.label)}</span><span class="score">${strokes}</span></div>
        <div class="route-text">${route}</div>
        ${r.auto ? '<p class="small muted">Submitted automatically</p>' : ""}
        ${r.resolution ? `<p class="small gold">Host ${r.resolution === "upheld" ? "upheld this route" : r.resolution === "rejected" ? "rejected this route" : "corrected this score"}</p>` : ""}
        ${disputed ? `<div class="disputed">Disputed by ${esc(r.disputedBy.map(nameOf).join(", "))}${v.you.isHost ? "" : ". The host will decide."}</div>` : ""}
        <div class="row wrap field">
          ${canDispute ? `<button class="small-btn ghost" data-act="dispute" data-id="${esc(pid)}">Dispute</button>` : ""}
          ${v.you.isHost && !v.room.solo && disputed ? `<button class="small-btn" data-act="uphold" data-id="${esc(pid)}">Uphold</button><button class="small-btn danger" data-act="reject" data-id="${esc(pid)}">Reject</button>` : ""}
          ${v.you.isHost && !v.room.solo ? `<button class="small-btn ghost" data-act="adjust" data-id="${esc(pid)}">Correct score</button>` : ""}
        </div>
      </div>`;
    })
    .join("");
  const myStrokes = mine ? mine.override ?? mine.strokes : null;
  const celebrate = mine && mine.status === "completed" && myStrokes < v.current.par;
  app.innerHTML = `<section class="screen">
    ${roomTopbar(v, `<span class="pill">Par ${v.current.par}</span>`)}
    ${hostNotice(v)}
    <h2>${golf ? "Hole" : "Challenge"} ${n} results</h2>
    ${matchup(v)}
    ${mine ? `<div class="card gold-edge center">${celebrate ? `<div class="celebrate">${esc(mine.label)}!</div>` : `<p class="label">${esc(mine.label)}</p>`}
      <div class="big-score">${myStrokes}</div><p class="muted small">Your strokes on this ${golf ? "hole" : "challenge"}</p></div>` : ""}
    ${golf ? golfCard(v) : ""}
    <div class="card"><h3>${v.room.solo ? "Your route" : "Everyone's routes"}</h3>${list}</div>
    ${
      golf
        ? v.room.solo
          ? ""
          : `<div class="card"><h3>${isLast ? "Final standings" : "Leaderboard"}</h3>${standingsTable(v)}</div>`
        : v.holes.length > 1 || !v.room.solo
          ? `<div class="card"><h3>Session so far</h3>${standingsTable(v)}</div>`
          : ""
    }
    ${
      v.you.isHost
        ? golf
          ? `<button class="primary block" data-act="advance">${isLast ? "See final results" : `Tee off hole ${n + 1} →`}</button>`
          : challengePanel(v, true)
        : `<p class="center muted">Waiting for ${esc(nameOf(v.room.hostId))} to ${golf ? "continue" : "set the next challenge"}…</p>`
    }
  </section>`;
  if (v.you.isHost) bindSegmented(app, onSegment(v.room.settings));
}

function standingsTable(v) {
  return `<table><thead><tr><th>#</th><th class="name">Player</th><th>Strokes</th><th>To par</th></tr></thead><tbody>${v.leaderboard
    .map(
      (r) => `<tr class="${r.id === v.you.id ? "me" : ""}"><td>${r.rank}</td><td class="name">${esc(r.name)}</td><td>${r.strokes}</td>
      <td class="${parClass(r.toPar)}">${toPar(r.toPar)}</td></tr>`,
    )
    .join("")}</tbody></table>`;
}

// ---------- Final results ----------
function finalScreen(v) {
  const lb = v.leaderboard;
  const winners = lb.filter((r) => r.rank === 1);
  const mine = lb.find((r) => r.id === v.you.id);
  const stats = summaryStats(v);
  const solo = v.room.solo;
  app.innerHTML = `<section class="screen">
    ${topbar(`<a class="small-btn btn ghost" href="/" data-link>Home</a>`)}
    <div class="winner">
      <img src="/img/mark.webp" alt="" width="88" height="88">
      <h2>${solo ? (isGolf(v) ? "Round complete" : "Session complete") : winners.length > 1 ? `Tie: ${esc(winners.map((w) => w.name).join(" & "))}` : `${esc(winners[0]?.name ?? "")} wins!`}</h2>
      ${mine ? `<div class="big-score">${mine.strokes}</div><p class="${parClass(mine.toPar)}">${toPar(mine.toPar)} against a par of ${mine.par}</p>` : ""}
    </div>
    ${solo ? "" : `<div class="card"><h3>Final leaderboard</h3>${standingsTable(v)}</div>`}
    ${isGolf(v) ? golfCard(v) : `<div class="card"><h3>Challenges</h3>${challengeList(v)}</div>`}
    <div class="card"><h3>${solo ? "Your round" : "Round stats"}</h3><div class="stats">${stats}</div></div>
    ${
      v.you.isHost
        ? `<button class="primary block" data-act="playAgain">${solo ? "Play again" : isGolf(v) ? "Play another round" : "New session"}</button>`
        : `<p class="center muted">Waiting for ${esc(nameOf(v.room.hostId))} to start another round…</p>`
    }
    <div class="field"><a class="btn block ghost" href="/" data-link>Back to home</a></div>
  </section>`;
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
      if (!best || s - h.par < best.diff) best = { diff: s - h.par, pid, hole: h.number, label: r.label };
    }
  }
  const stat = (n, label) => `<div class="stat"><b>${esc(n)}</b>${esc(label)}</div>`;
  return [
    stat(birdies, "Birdies or better"),
    stat(pars, "Pars"),
    stat(holeInOnes, "Holes-in-one"),
    stat(incompletes, "Incomplete holes"),
    best ? stat(toPar(best.diff), `Best hole: ${v.room.solo ? "" : nameOf(best.pid) + ", "}hole ${best.hole}`) : "",
  ].join("");
}

// ---------- Start ----------
loadMeta().finally(route);
