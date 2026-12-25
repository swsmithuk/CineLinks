// The Daily Screen Test: a daily 5 × 5 sliding puzzle of a mystery actor's photo. Slide the tiles
// back into place (drag, tap or arrow keys), then name the star. The puzzle, the checks and the
// Player Points live on the server (src/screentest.ts, Supabase); this file draws and plays it.
// Tiles are numbered 0–24 in solved order; 24 is the empty square. Moves are the directions tiles
// slide (U, D, L, R), saved as one string so a round can be replayed on any device.
import { $, api, app, clockTime, esc, icon, store, toast, topbar } from "./core.js";
import { accountsEnabled, rpcCall, signedIn } from "./account.js";
import { shareSheet, track } from "./share.js";

const N = 5, EMPTY = 24;
const STEP = { U: N, D: -N, L: 1, R: -1 };
const VEC = { U: [0, -1], D: [0, 1], L: [-1, 0], R: [1, 0] };
const KEYS = { ArrowUp: "U", ArrowDown: "D", ArrowLeft: "L", ArrowRight: "R" };

/** Slide the tile moving in direction d into the empty square (as src/engine/screentest.ts). */
function slide(b, d) {
  const e = b.indexOf(EMPTY), from = e + STEP[d];
  if (from < 0 || from >= b.length) return false;
  if ((d === "L" || d === "R") && Math.floor(from / N) !== Math.floor(e / N)) return false;
  b[e] = b[from];
  b[from] = EMPTY;
  return true;
}
/** The direction the tile at position p would slide, or null if it isn't next to the gap. */
function dirOf(b, p) {
  const e = b.indexOf(EMPTY);
  if (p === e + N) return "U";
  if (p === e - N) return "D";
  if (p === e + 1 && p % N) return "L";
  if (p === e - 1 && e % N) return "R";
  return null;
}
const replay = (start, moves) => {
  const b = [...start];
  for (const d of moves) if (!slide(b, d)) return null;
  return b;
};
const solved = (b) => b.every((t, i) => t === i);
const key = (n) => `st:${n}`;
const fmt = (ms) => clockTime(Math.floor((ms || 0) / 1000));

let today = null; // the puzzle as served, cached for the page
async function puzzle() {
  if (!today || Date.now() >= today.nextAt) today = await api("/api/screen-test");
  return today;
}

// ---------- Status (the Home Daily card and the Daily page) ----------
/** Today's Screen Test for this player: solved, in progress or not started (this device, or the account's latest). */
export async function screenTestStatus() {
  const d = await puzzle();
  let s = store.get(key(d.number), null);
  if (accountsEnabled() && signedIn()) {
    const r = await rpcCall("st_me", { p_number: d.number }).catch(() => null);
    if (r && (r.solved || r.progress)) s = { ...(s ?? {}), moves: r.progress || s?.moves || "", solved: r.solved, named: r.named || s?.named, earned: r.earned, result: r.solved ? { moves: r.moves, ms: r.ms } : s?.result };
  }
  return { number: d.number, points: d.points.solve + d.points.identify, solved: !!s?.solved, named: !!s?.named, moves: s?.moves?.length ?? 0, earned: s?.earned ?? 0, result: s?.result ?? null };
}

// ---------- Profile record ----------
export async function screenTestRecord(el) {
  if (!el || !accountsEnabled() || !signedIn()) return;
  const r = await rpcCall("st_me", {}).catch(() => null);
  if (!r?.stats?.solved) return;
  el.innerHTML = `<div class="card st-record-card"><h3>${icon("puzzle")}Daily Screen Test</h3>${recordHtml(r.stats)}</div>`;
}
const recordHtml = (s) => `<div class="stats">
  <div class="stat"><b>${s.solved}</b><span>Solved</span></div>
  <div class="stat"><b>${s.streak}</b><span>Day streak</span></div>
  <div class="stat"><b>${s.best_streak}</b><span>Best streak</span></div>
  <div class="stat"><b>${s.best_ms != null ? fmt(s.best_ms) : "–"}</b><span>Best time</span></div>
  <div class="stat"><b>${s.best_moves ?? "–"}</b><span>Fewest moves</span></div>
  <div class="stat"><b>${s.identified}</b><span>Named first time</span></div></div>`;

// ---------- The puzzle ----------
/** The puzzle, mounted in root (the dedicated Daily bonus screen). */
export async function mountScreenTest(root) {
  if (!root) return;
  root.innerHTML = `<div class="loading"><span class="spinner" aria-hidden="true"></span>Loading today's Screen Test…</div>`;
  let d;
  try {
    d = await puzzle();
  } catch {
    root.innerHTML = `<p class="notice">Today's Screen Test couldn't be loaded. Please try again.</p>`;
    return;
  }
  const img = new Image();
  img.src = d.photo;
  const ready = img.decode().catch(() => null);
  const me = signedIn() && accountsEnabled();
  // Progress: this device's, or the account's from another device, whichever was saved last.
  let s = store.get(key(d.number), null) ?? { moves: "", ms: 0, at: 0 };
  let server = null;
  if (me) {
    server = await rpcCall("st_me", { p_number: d.number }).catch(() => null);
    if (server && (server.solved || (server.progress && Date.parse(server.updated_at) > (s.at || 0)))) {
      s = { ...s, moves: server.progress || s.moves, ms: server.solved ? server.ms : server.elapsed_ms, solved: server.solved, named: server.named || s.named,
        earned: server.earned, identified: server.identified, result: server.solved ? { moves: server.moves, ms: server.ms } : s.result };
    }
  }
  let board = replay(d.board, s.moves || "");
  if (!board) (board = [...d.board]), (s = { moves: "", ms: 0, at: 0 }); // a stale save from an older puzzle
  const st = { d, board, moves: s.moves || "", ms: s.ms || 0, t0: null, done: solved(board) && !!s.moves, s, server };
  const pts = d.points.solve + d.points.identify;

  if (!root.isConnected) return;
  root.classList.add("st-screen");
  root.innerHTML = `<div class="st-head"><h2>The Screen Test <span class="st-num">#${d.number}</span></h2>
      <p class="muted small">Slide the tiles to restore today's mystery star, then name them. No clock to beat.</p></div>
    <div class="st-bar" aria-live="off"><span>${icon("timer")}<b id="st-time">${fmt(st.ms)}</b></span><span>${icon("move")}<b id="st-moves">${st.moves.length}</b> moves</span>
      <span class="st-pts">${me ? `+${d.points.solve} PP · +${d.points.identify} naming` : `<a href="/profile" data-link>Sign in</a> for +${pts} PP`}</span></div>
    <div class="st-frame"><div class="st-board${st.done ? " solved" : ""}" id="st-board" tabindex="0" role="application"
      aria-label="Sliding puzzle, 5 by 5. Use the arrow keys to slide a tile into the gap, or drag or tap a tile next to it."></div></div>
    <p class="st-help tiny muted center">${icon("hand")} Drag or tap a tile next to the gap · arrow keys work too</p>
    <p class="sr-only" id="st-live" aria-live="polite"></p>
    <div id="st-after"></div>
    <p class="tiny muted st-credit" id="st-credit">Photo: ${esc(d.credit.photographer)}, <a href="${esc(d.credit.licenceUrl)}" target="_blank" rel="noopener">${esc(d.credit.licence)}</a>, via Wikimedia Commons. The full credit appears with the answer.</p>
    <div id="st-record"></div>`;

  const el = $("#st-board");
  const tiles = [];
  for (let t = 0; t < 25; t++) {
    const div = document.createElement("div");
    div.className = "st-tile" + (t === EMPTY ? " st-blank" : "");
    div.dataset.t = t;
    div.style.setProperty("--img", `url("${d.photo}")`);
    div.style.backgroundPosition = `${(t % N) * 25}% ${Math.floor(t / N) * 25}%`;
    el.append(div);
    tiles[t] = div;
  }
  const place = () => st.board.forEach((t, p) => (tiles[t].style.setProperty("--c", p % N), tiles[t].style.setProperty("--r", Math.floor(p / N))));
  place();
  await ready;
  el.classList.add("ready");

  // Time counts only while the puzzle is open and on screen, from the first move to the last.
  const now = () => st.ms + (st.t0 != null ? performance.now() - st.t0 : 0);
  const tick = setInterval(() => {
    if (!document.body.contains(el)) return clearInterval(tick), flush();
    if (st.t0 != null) $("#st-time").textContent = fmt(now());
  }, 500);
  const pause = () => {
    if (st.t0 != null) (st.ms = now()), (st.t0 = null);
  };
  const onVis = () => {
    if (!document.body.contains(el)) return document.removeEventListener("visibilitychange", onVis);
    if (document.hidden) pause(), flush();
    else if (st.moves && !st.done) st.t0 = performance.now();
  };
  document.addEventListener("visibilitychange", onVis);
  if (st.moves && !st.done) st.t0 = performance.now();

  let saveTimer = null;
  const save = () => {
    store.set(key(d.number), { ...st.s, moves: st.moves, ms: Math.round(now()), at: Date.now() });
    if (!me || st.done) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 2000);
  };
  function flush() {
    clearTimeout(saveTimer);
    if (me && !st.done && st.moves) rpcCall("st_save", { p_number: d.number, p_progress: st.moves, p_elapsed: Math.round(now()) }).catch(() => {});
  }

  function move(dir) {
    if (st.done || !slide(st.board, dir)) return false;
    if (st.t0 == null) st.t0 = performance.now();
    st.moves += dir;
    place();
    $("#st-moves").textContent = st.moves.length;
    $("#st-live").textContent = `${st.moves.length} moves`;
    if (solved(st.board)) finish();
    else save();
    return true;
  }

  // Drag (pointer events: mouse, touch and pen), with taps on a tile next to the gap.
  let drag = null;
  el.addEventListener("pointerdown", (e) => {
    const tileEl = e.target.closest(".st-tile");
    if (!tileEl || st.done || e.button > 0) return;
    const dir = dirOf(st.board, st.board.indexOf(Number(tileEl.dataset.t)));
    e.preventDefault();
    if (!dir) {
      tileEl.classList.remove("st-nope");
      void tileEl.offsetWidth;
      tileEl.classList.add("st-nope");
      return;
    }
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* capture is a nicety: moves still track on the board */
    }
    drag = { tileEl, dir, x: e.clientX, y: e.clientY, step: el.clientWidth / N, d: 0, moved: 0, id: e.pointerId };
    tileEl.classList.add("dragging");
  });
  el.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    const [vx, vy] = VEC[drag.dir];
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
    drag.d = Math.min(Math.max(dx * vx + dy * vy, 0), drag.step);
    drag.tileEl.style.setProperty("--dx", `${vx * drag.d}px`);
    drag.tileEl.style.setProperty("--dy", `${vy * drag.d}px`);
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { tileEl, dir, d: dist, step, moved } = drag;
    drag = null;
    tileEl.classList.remove("dragging");
    tileEl.style.setProperty("--dx", "0px");
    tileEl.style.setProperty("--dy", "0px");
    // A tap, or a drag past a third of the way: the tile snaps into the gap; otherwise it springs back.
    if (e.type === "pointerup" && (moved < 6 || dist > step * 0.33)) move(dir);
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("keydown", (e) => {
    const dir = KEYS[e.key];
    if (!dir) return;
    e.preventDefault();
    if (!move(dir) && !st.done) $("#st-live").textContent = "No tile can slide that way";
  });

  async function finish() {
    pause();
    st.done = true;
    el.classList.add("solved", "celebrate");
    $("#st-live").textContent = `Solved in ${st.moves.length} moves`;
    st.s = { ...st.s, moves: st.moves, ms: Math.round(st.ms), at: Date.now(), solved: true, result: { moves: st.moves.length, ms: Math.round(st.ms) } };
    store.set(key(d.number), st.s);
    track("screen_test", "solved");
    const r = await api("/api/screen-test/solve", { number: d.number, moves: st.moves, ms: Math.round(st.ms) }).catch((err) => (toast(err.message || "Your solve couldn't be saved."), null));
    if (r) {
      st.s.result = { moves: r.moves, ms: r.ms };
      if (r.earned != null) st.s.earned = r.earned;
      if (r.stats) st.stats = r.stats;
      store.set(key(d.number), st.s);
    }
    after();
  }

  // After solving: name the star, then the reveal.
  function after() {
    const box = $("#st-after");
    if (!box) return;
    if (!st.s.named) {
      const wrong = st.s.wrong ?? [];
      box.innerHTML = `<div class="card st-ask"><h3>${icon("clapperboard")}Who's in today's Screen Test?</h3>
        <div class="st-choices">${d.choices.map((c) => `<button class="btn st-choice${wrong.includes(c) ? " wrong" : ""}" data-choice="${esc(c)}" ${wrong.includes(c) ? "disabled" : ""}>${esc(c)}</button>`).join("")}</div>
        <p class="small muted" id="st-ask-note">${wrong.length ? "Not this time. Pick again to see who it is." : me ? `Name them at the first attempt for +${d.points.identify} PP.` : "Name the star at the first attempt."}</p>
        <button class="link small" id="st-reveal">Show me who it is</button></div>`;
      box.querySelectorAll("[data-choice]").forEach((b) => b.addEventListener("click", () => guess({ choice: b.dataset.choice }, b)));
      $("#st-reveal").addEventListener("click", () => guess({ reveal: true }));
      return;
    }
    const r = st.s.result ?? { moves: st.moves.length, ms: st.ms };
    box.innerHTML = `<div class="card st-reveal">
      <p class="st-eyebrow">${st.s.identified ? `${icon("badge-check")}Named at the first attempt` : "Today's star"}</p>
      <h3 class="st-name">${esc(st.s.name ?? "")}</h3>
      <div class="st-sum"><span><b>${fmt(r.ms)}</b>Time</span><span><b>${r.moves}</b>Moves</span>${me ? `<span><b>+${st.s.earned ?? 0}</b>PP earned</span>` : ""}</div>
      ${me ? "" : `<p class="small muted">${icon("award")} <a href="/profile" data-link>Sign in</a> to earn up to +${pts} Player Points a day and keep your streak.</p>`}
      <a class="btn primary block big" href="/daily" data-link id="st-back">${icon("calendar-days")}Back to the Daily Challenge</a>
      <button class="btn block field" id="st-share">${icon("share-2")}Share your result</button>
      <p class="tiny muted">A new Screen Test every day at midnight UTC.</p></div>`;
    if (st.s.credit) $("#st-credit").innerHTML = `Photo: <a href="${esc(st.s.credit.source)}" target="_blank" rel="noopener">${esc(st.s.credit.attribution)}</a>`;
    $("#st-share").addEventListener("click", () => {
      track("share", "screen_test");
      shareSheet({
        title: "Share your Screen Test",
        text: `🎬 The Daily Screen Test #${d.number}\n🧩 Solved in ${fmt(r.ms)} · ${r.moves} moves\n${st.s.identified ? "⭐ Named the star first time" : "🎞️ Mystery star found"}`,
        url: `${location.origin}/daily/bonus`,
        note: "Shows your time and moves, never the star.",
      });
    });
    record();
  }

  async function guess(body, btn) {
    box(true);
    let r;
    try {
      r = await api("/api/screen-test/guess", { number: d.number, moves: st.moves, ...body });
    } catch (err) {
      box(false);
      return toast(err.message || "That answer couldn't be checked. Please try again.");
    }
    if (!r.correct && !r.name) {
      st.s.wrong = [...(st.s.wrong ?? []), body.choice];
      store.set(key(d.number), st.s);
      return after();
    }
    st.s = { ...st.s, named: true, name: r.name, credit: r.credit, identified: r.identified ?? (r.correct && !(st.s.wrong ?? []).length), earned: r.earned ?? st.s.earned };
    if (r.stats) st.stats = r.stats;
    store.set(key(d.number), st.s);
    if (r.correct) btn?.classList.add("right");
    setTimeout(after, r.correct ? 500 : 0);
  }
  const box = (busy) => document.querySelectorAll(".st-choice, #st-reveal").forEach((b) => (b.disabled = busy || b.classList.contains("wrong")));

  async function record() {
    if (!me) return;
    const stats = st.stats ?? (await rpcCall("st_me", { p_number: d.number }).catch(() => null))?.stats;
    if (stats && $("#st-record")) $("#st-record").innerHTML = `<div class="card"><h3 class="small-h">Your Screen Test record</h3>${recordHtml(stats)}</div>`;
  }

  if (st.done) {
    el.classList.add("solved");
    // Back on a solved puzzle: the answer comes back from the server once named (another device).
    if (st.s.named && !st.s.name) {
      const r = await api("/api/screen-test/guess", { number: d.number, moves: st.moves, reveal: true }).catch(() => null);
      if (r?.name) (st.s.name = r.name), (st.s.credit = r.credit), store.set(key(d.number), st.s);
    }
    after();
  }
}

/** The dedicated Daily bonus screen: the biggest board the screen allows, no sticky buttons, a way back to the main challenge. */
export function screenTestScreen() {
  app.innerHTML = `<section class="screen st-page">
    ${topbar({ center: '<span class="tb-title">Daily bonus</span>' })}
    <a class="st-skip small" href="/daily" data-link>${icon("chevron-left")}Skip to the Daily Challenge</a>
    <div id="st-root"></div>
  </section>`;
  return mountScreenTest($("#st-root"));
}
