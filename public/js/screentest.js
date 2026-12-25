// The Daily Screen Test: a daily sliding puzzle of a mystery actor's photo, at Easy (3 × 3), Standard
// (4 × 4, the default) or Expert (5 × 5): the same actor at every size. Slide the tiles back into place (drag, tap or
// arrow keys), then name the star. The puzzle, the checks and the Player Points live on the server
// (src/screentest.ts, Supabase); this file draws and plays it. Tiles are numbered in solved order; the
// last is the empty square. Moves are the directions tiles slide (U, D, L, R), saved as one string per
// size so a round can be replayed on any device.
import { $, api, app, clockTime, esc, icon, store, toast, topbar } from "./core.js";
import { accountsEnabled, rpcCall, signedIn } from "./account.js";
import { shareSheet, track } from "./share.js";

const SIZES = { 3: "Easy", 4: "Standard", 5: "Expert" };
const ALL = [3, 4, 5];
const VEC = { U: [0, -1], D: [0, 1], L: [-1, 0], R: [1, 0] };
const KEYS = { ArrowUp: "U", ArrowDown: "D", ArrowLeft: "L", ArrowRight: "R" };

/** Slide the tile moving in direction d into the empty square of an n × n board (as src/engine/screentest.ts). */
function slide(b, d, n) {
  const empty = n * n - 1, e = b.indexOf(empty), from = e + { U: n, D: -n, L: 1, R: -1 }[d];
  if (from < 0 || from >= b.length) return false;
  if ((d === "L" || d === "R") && Math.floor(from / n) !== Math.floor(e / n)) return false;
  b[e] = b[from];
  b[from] = empty;
  return true;
}
/** The direction the tile at position p would slide, or null if it isn't next to the gap. */
function dirOf(b, p, n) {
  const e = b.indexOf(n * n - 1);
  if (p === e + n) return "U";
  if (p === e - n) return "D";
  if (p === e + 1 && p % n) return "L";
  if (p === e - 1 && e % n) return "R";
  return null;
}
const replay = (start, moves, n) => {
  const b = [...start];
  for (const d of moves) if (!slide(b, d, n)) return null;
  return b;
};
const solved = (b) => b.every((t, i) => t === i);
const fmt = (ms) => clockTime(Math.floor((ms || 0) / 1000));
const solvePts = (d, size) => d.points.solve[size];
const maxPts = (d) => Math.max(...Object.values(d.points.solve)) + d.points.identify;
// This device's saves: the puzzle's question and answer, and each size's round.
const pKey = (n) => `st:${n}`;
const sKey = (n, size) => `st:${n}:${size}`;
const loadP = (n) => store.get(pKey(n), {});
function loadS(n, size) {
  const s = store.get(sKey(n, size), null);
  if (s) return s;
  // Before sizes, the round (always 5 × 5) was kept with the question.
  const old = size === 5 ? store.get(pKey(n), null) : null;
  return old?.moves ? { moves: old.moves, ms: old.ms, at: old.at, solved: old.solved, result: old.result } : { moves: "", ms: 0, at: 0 };
}
const chosenSize = () => (store.get("st:size", 4) === 5 ? 5 : 4);

let today = null; // the puzzle as served, cached for the page
async function puzzle() {
  if (!today || Date.now() >= today.nextAt) today = await api("/api/screen-test");
  return today;
}

/** The player's day: this device's saves, brought up to date with the account's (any device), whichever is later. */
async function dayState(d) {
  const p = loadP(d.number);
  const sizes = { 3: loadS(d.number, 3), 4: loadS(d.number, 4), 5: loadS(d.number, 5) };
  let stats = null;
  if (accountsEnabled() && signedIn()) {
    const r = await rpcCall("st_me", { p_number: d.number }).catch(() => null);
    if (r) {
      stats = r.stats;
      Object.assign(p, { named: r.named || p.named, identified: r.identified || p.identified, earned: r.earned });
      for (const size of ALL) {
        const v = r.sizes?.[size];
        if (v && (v.solved || (v.progress && Date.parse(v.updated_at) > (sizes[size].at || 0))))
          sizes[size] = { ...sizes[size], moves: v.progress || sizes[size].moves, ms: v.solved ? v.ms : v.elapsed_ms, solved: v.solved, result: v.solved ? { moves: v.moves, ms: v.ms } : sizes[size].result };
      }
    }
  }
  return { p, sizes, stats };
}

// ---------- Status (the Home Daily card and the Daily page) ----------
/** Today's Screen Test for this player: which sizes are solved or in progress, and the PP earned and still available. */
export async function screenTestStatus() {
  const d = await puzzle();
  const { p, sizes } = await dayState(d);
  const done = ALL.filter((s) => sizes[s].solved);
  const got = done.length ? Math.max(...done.map((s) => solvePts(d, s))) : 0;
  return {
    number: d.number,
    // Still available: the rise to Expert's solving points, and naming the star if not yet asked.
    points: maxPts(d) - d.points.identify - got + (p.named ? 0 : d.points.identify),
    expertLeft: sizes[5].solved ? 0 : solvePts(d, 5) - got,
    max: maxPts(d),
    solved: done.length > 0,
    solvedSizes: done.map((s) => SIZES[s]),
    named: !!p.named,
    moves: Math.max(...ALL.map((z) => sizes[z].moves?.length ?? 0)),
    earned: p.earned ?? 0,
    result: done.length ? sizes[done[done.length - 1]].result : null,
  };
}

// ---------- Profile record ----------
export async function screenTestRecord(el) {
  if (!el || !accountsEnabled() || !signedIn()) return;
  const r = await rpcCall("st_me", {}).catch(() => null);
  if (!r?.stats?.solved) return;
  el.innerHTML = `<div class="card st-record-card"><h3>${icon("puzzle")}Daily Screen Test</h3>${recordHtml(r.stats)}</div>`;
}
const best = (s, size, k) => s.sizes?.[size]?.[k];
const recordHtml = (s) => `<div class="stats">
  <div class="stat"><b>${s.solved}</b><span>Solved</span></div>
  <div class="stat"><b>${s.streak}</b><span>Day streak</span></div>
  <div class="stat"><b>${s.best_streak}</b><span>Best streak</span></div>
  <div class="stat"><b>${s.identified}</b><span>Named first time</span></div></div>
  <table class="st-bests"><thead><tr><th></th><th>Solved</th><th>Best time</th><th>Fewest moves</th></tr></thead><tbody>
  ${ALL.map((z) => `<tr><th>${SIZES[z]} <small>${z} × ${z}</small></th><td>${best(s, z, "solved") ?? 0}</td><td>${best(s, z, "best_ms") != null ? fmt(best(s, z, "best_ms")) : "–"}</td><td>${best(s, z, "best_moves") ?? "–"}</td></tr>`).join("")}
  </tbody></table>`;

// ---------- The puzzle ----------
/** The puzzle, mounted in root (the dedicated Daily bonus screen): a difficulty selector, then the board. */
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
  const me = signedIn() && accountsEnabled();
  const day = await dayState(d);
  if (!root.isConnected) return;
  root.classList.add("st-screen");
  root.innerHTML = `<div class="st-head"><h2>The Screen Test <span class="st-num">#${d.number}</span></h2>
      <p class="muted small">Slide the tiles to restore today's mystery star, then name them. Same star at every size; no clock to beat.</p></div>
    <div class="st-sizes" role="radiogroup" aria-label="Difficulty" id="st-sizes"></div>
    <div id="st-play"></div>
    <p class="tiny muted st-credit" id="st-credit">Photo: ${esc(d.credit.photographer)}, <a href="${esc(d.credit.licenceUrl)}" target="_blank" rel="noopener">${esc(d.credit.licence)}</a>, via Wikimedia Commons. The full credit appears with the answer.</p>
    <div id="st-record"></div>`;

  // The selector: each size, its grid and what it's worth now (solving both earns only the difference).
  const drawSizes = (current) => {
    const done = ALL.filter((s) => day.sizes[s].solved);
    const got = done.length ? Math.max(...done.map((s) => solvePts(d, s))) : 0;
    $("#st-sizes").innerHTML = ALL
      .map((size) => {
        const sol = day.sizes[size].solved;
        const worth = Math.max(0, solvePts(d, size) - got);
        const reward = sol ? `${icon("check")}Solved` : !me ? `+${solvePts(d, size)} PP signed in` : worth ? `${got ? "+" + worth + " more" : "+" + worth} PP` : "No extra PP";
        return `<button class="st-size${size === current ? " on" : ""}${sol ? " done" : ""}" role="radio" aria-checked="${size === current}" data-size="${size}">
          <span class="ss-grid ss-${size}" aria-hidden="true">${"<i></i>".repeat(size * size)}</span>
          <span class="ss-text"><b>${SIZES[size]}</b><small>${size} × ${size}${day.sizes[size].moves && !sol ? " · in progress" : ""}</small></span>
          <span class="ss-pts">${reward}</span></button>`;
      })
      .join("");
    $("#st-sizes").querySelectorAll("[data-size]").forEach((b) => b.addEventListener("click", () => Number(b.dataset.size) !== current && pick(Number(b.dataset.size))));
  };
  const pick = (size) => {
    store.set("st:size", size);
    drawSizes(size);
    playSize(d, day, size, me, () => drawSizes(size));
  };
  pick(chosenSize());
}

/** One size's round: the board, its controls and saves, then the question and the reveal. */
async function playSize(d, day, size, me, redraw) {
  const N = size, EMPTY = N * N - 1;
  const root = $("#st-play");
  const img = new Image();
  img.src = d.photo;
  const ready = img.decode().catch(() => null);
  const start = d.boards?.[N] ?? (N === 5 ? d.board : null);
  let s = day.sizes[N];
  let board = start && replay(start, s.moves || "", N);
  if (!board) (board = [...start]), (s = day.sizes[N] = { moves: "", ms: 0, at: 0 }); // a stale save from an older puzzle
  const st = { board, moves: s.moves || "", ms: s.ms || 0, t0: null, done: solved(board) && !!s.moves };

  root.innerHTML = `<div class="st-bar" aria-live="off"><span>${icon("timer")}<b id="st-time">${fmt(st.ms)}</b></span><span>${icon("move")}<b id="st-moves">${st.moves.length}</b> moves</span>
      <span class="st-pts">${me ? (day.p.named ? "" : `Name the star: +${d.points.identify} PP`) : `<a href="/profile" data-link>Sign in</a> for up to +${maxPts(d)} PP`}</span></div>
    <div class="st-frame"><div class="st-board${st.done ? " solved" : ""}" id="st-board" tabindex="0" role="application"
      aria-label="Sliding puzzle, ${N} by ${N}. Use the arrow keys to slide a tile into the gap, or drag or tap a tile next to it."></div></div>
    <p class="st-help tiny muted center">${icon("hand")} Drag or tap a tile next to the gap · arrow keys work too</p>
    <p class="sr-only" id="st-live" aria-live="polite"></p>
    <div id="st-after"></div>`;

  const el = $("#st-board");
  el.style.setProperty("--n", N);
  const tiles = [];
  for (let t = 0; t <= EMPTY; t++) {
    const div = document.createElement("div");
    div.className = "st-tile" + (t === EMPTY ? " st-blank" : "");
    div.dataset.t = t;
    div.style.setProperty("--img", `url("${d.photo}")`);
    div.style.backgroundPosition = `${((t % N) * 100) / (N - 1)}% ${(Math.floor(t / N) * 100) / (N - 1)}%`;
    el.append(div);
    tiles[t] = div;
  }
  const place = () => st.board.forEach((t, p) => (tiles[t].style.setProperty("--c", p % N), tiles[t].style.setProperty("--r", Math.floor(p / N))));
  place();
  await ready;
  if (!el.isConnected) return;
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
  const keep = () => (day.sizes[N] = { ...day.sizes[N], moves: st.moves, ms: Math.round(now()), at: Date.now() });
  const save = () => {
    store.set(sKey(d.number, N), keep());
    if (!me || st.done) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 2000);
  };
  function flush() {
    clearTimeout(saveTimer);
    if (!st.done && st.moves) store.set(sKey(d.number, N), keep());
    if (me && !st.done && st.moves) rpcCall("st_save", { p_number: d.number, p_progress: st.moves, p_elapsed: Math.round(now()), p_size: N }).catch(() => {});
  }

  function move(dir) {
    if (st.done || !slide(st.board, dir, N)) return false;
    if (st.t0 == null) st.t0 = performance.now();
    st.moves += dir;
    place();
    $("#st-moves").textContent = st.moves.length;
    $("#st-live").textContent = `${st.moves.length} moves`;
    if (st.moves.length === 1) redraw();
    if (solved(st.board)) finish();
    else save();
    return true;
  }

  // Drag (pointer events: mouse, touch and pen), with taps on a tile next to the gap.
  let drag = null;
  el.addEventListener("pointerdown", (e) => {
    const tileEl = e.target.closest(".st-tile");
    if (!tileEl || st.done || e.button > 0) return;
    const dir = dirOf(st.board, st.board.indexOf(Number(tileEl.dataset.t)), N);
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
    day.sizes[N] = { moves: st.moves, ms: Math.round(st.ms), at: Date.now(), solved: true, result: { moves: st.moves.length, ms: Math.round(st.ms) } };
    store.set(sKey(d.number, N), day.sizes[N]);
    track("screen_test", `solved_${N}`);
    const r = await api("/api/screen-test/solve", { number: d.number, size: N, moves: st.moves, ms: Math.round(st.ms) }).catch((err) => (toast(err.message || "Your solve couldn't be saved."), null));
    if (r) {
      day.sizes[N].result = { moves: r.moves, ms: r.ms };
      if (r.earned != null) day.p.earned = r.earned;
      if (r.stats) day.stats = r.stats;
      store.set(sKey(d.number, N), day.sizes[N]);
      store.set(pKey(d.number), day.p);
    }
    redraw();
    after();
  }

  // After solving: name the star (once a day, whichever size), then the reveal.
  function after() {
    const box = $("#st-after");
    if (!box) return;
    const p = day.p;
    if (!p.named) {
      const wrong = p.wrong ?? [];
      box.innerHTML = `<div class="card st-ask"><h3>${icon("clapperboard")}Who's in today's Screen Test?</h3>
        <div class="st-choices">${d.choices.map((c) => `<button class="btn st-choice${wrong.includes(c) ? " wrong" : ""}" data-choice="${esc(c)}" ${wrong.includes(c) ? "disabled" : ""}>${esc(c)}</button>`).join("")}</div>
        <p class="small muted" id="st-ask-note">${wrong.length ? "Not this time. Pick again to see who it is." : me ? `Name them at the first attempt for +${d.points.identify} PP.` : "Name the star at the first attempt."}</p>
        <button class="link small" id="st-reveal">Show me who it is</button></div>`;
      box.querySelectorAll("[data-choice]").forEach((b) => b.addEventListener("click", () => guess({ choice: b.dataset.choice }, b)));
      $("#st-reveal").addEventListener("click", () => guess({ reveal: true }));
      return;
    }
    const r = day.sizes[N].result ?? { moves: st.moves.length, ms: st.ms };
    // The next harder size still to solve, if any (from Expert, or with every harder one done, none).
    const other = ALL.find((z) => z > N && !day.sizes[z].solved);
    const got = Math.max(...ALL.filter((z) => day.sizes[z].solved).map((z) => solvePts(d, z)));
    const more = other ? Math.max(0, solvePts(d, other) - got) : 0;
    box.innerHTML = `<div class="card st-reveal">
      <p class="st-eyebrow">${p.identified ? `${icon("badge-check")}Named at the first attempt` : "Today's star"}</p>
      <h3 class="st-name">${esc(p.name ?? "")}</h3>
      <div class="st-sum"><span><b>${SIZES[N]}</b>${N} × ${N}</span><span><b>${fmt(r.ms)}</b>Time</span><span><b>${r.moves}</b>Moves</span>${me ? `<span><b>+${p.earned ?? 0}</b>PP earned</span>` : ""}</div>
      ${me ? "" : `<p class="small muted">${icon("award")} <a href="/profile" data-link>Sign in</a> to earn up to +${maxPts(d)} Player Points a day and keep your streak.</p>`}
      <a class="btn primary block big" href="/daily" data-link id="st-back">${icon("calendar-days")}Back to the Daily Challenge</a>
      ${!other ? "" : `<button class="btn block field" id="st-other">${icon("puzzle")}Try ${SIZES[other]} (${other} × ${other})${me && more ? ` · +${more} PP more` : ""}</button>`}
      <button class="btn block field" id="st-share">${icon("share-2")}Share your result</button>
      <p class="tiny muted">A new Screen Test every day at midnight UTC.</p></div>`;
    if (p.credit) $("#st-credit").innerHTML = `Photo: <a href="${esc(p.credit.source)}" target="_blank" rel="noopener">${esc(p.credit.attribution)}</a>`;
    $("#st-other")?.addEventListener("click", () => $(`.st-size[data-size="${other}"]`)?.click());
    $("#st-share").addEventListener("click", () => {
      track("share", "screen_test");
      shareSheet({
        title: "Share your Screen Test",
        text: `🎬 The Daily Screen Test #${d.number} · ${SIZES[N]} ${N}×${N}\n🧩 Solved in ${fmt(r.ms)} · ${r.moves} moves\n${p.identified ? "⭐ Named the star first time" : "🎞️ Mystery star found"}`,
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
      r = await api("/api/screen-test/guess", { number: d.number, size: N, moves: st.moves, ...body });
    } catch (err) {
      box(false);
      return toast(err.message || "That answer couldn't be checked. Please try again.");
    }
    const p = day.p;
    if (!r.correct && !r.name) {
      p.wrong = [...(p.wrong ?? []), body.choice];
      store.set(pKey(d.number), p);
      return after();
    }
    Object.assign(p, { named: true, name: r.name, credit: r.credit, identified: r.identified ?? (r.correct && !(p.wrong ?? []).length), earned: r.earned ?? p.earned });
    if (r.stats) day.stats = r.stats;
    store.set(pKey(d.number), p);
    if (r.correct) btn?.classList.add("right");
    setTimeout(after, r.correct ? 500 : 0);
  }
  const box = (busy) => document.querySelectorAll(".st-choice, #st-reveal").forEach((b) => (b.disabled = busy || b.classList.contains("wrong")));

  async function record() {
    if (!me) return;
    const stats = day.stats ?? (await rpcCall("st_me", { p_number: d.number }).catch(() => null))?.stats;
    if (stats && $("#st-record")) $("#st-record").innerHTML = `<div class="card"><h3 class="small-h">Your Screen Test record</h3>${recordHtml(stats)}</div>`;
  }

  if (st.done) {
    el.classList.add("solved");
    // Back on a solved puzzle: the answer comes back from the server once named (another device).
    if (day.p.named && !day.p.name) {
      const r = await api("/api/screen-test/guess", { number: d.number, size: N, moves: st.moves, reveal: true }).catch(() => null);
      if (r?.name) (day.p.name = r.name), (day.p.credit = r.credit), store.set(pKey(d.number), day.p);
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
