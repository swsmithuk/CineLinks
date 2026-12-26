// The connection builder. The player grows a route one link at a time:
//   1. type a movie the current actor was in;
//   2. choose Add actor (continue) or Hit target (the target is in it too);
//   3. confirm the actor with the tick, and the next movie box appears.
// Each confirmed link is checked against the film records (a mint tick, a red cross or a gold
// warning, with the reason); the server refuses impossible connections on submit.
import { $, $$, api, startTee, confirmModal, esc, icon, linkBody, norm, scoreName, sfx, store, toast } from "./core.js";
import { room, send } from "./conn.js";
import { attachSuggest, closest } from "./search.js";

const blankDraft = () => ({ movie: "", actor: "", step: "movie" });
let build = { key: null, links: [], draft: blankDraft(), done: false, editing: -1 };
let autosaveTimer = null;
let lastSaved = "";
let lastProgress = "[]";
let progressTimer = null;
let lastCount = 0;
let lastRows = 0; // rows drawn last time: only a newly added row animates in

const view = () => room.view;
const target = () => view().current.target;
const maxLinks = () => view().room.rules.maxConnections;

/** Load this hole's route from the device (or the server's saved copy). */
export function loadBuild(v) {
  // Per player: on a Pass & Play phone each player's route stays their own.
  const legacy = `route:${room.code}:${v.room.round}:${v.current.number}`;
  // A shuffled or skipped Quick Play pair keeps its number: the pair is part of the key.
  const key = `${legacy}:${v.you.id}${v.room.canSwap ? `:${v.current.start}>${v.current.target}` : ""}`;
  if (build.key === key) return;
  const saved = store.get(key) ?? (store.get("pass:" + room.code) ? null : store.get(legacy));
  build =
    saved && Array.isArray(saved.links)
      ? { key, links: saved.links, draft: { ...blankDraft(), ...(saved.draft || {}) }, done: Boolean(saved.done), editing: -1 }
      : { key, links: [], draft: blankDraft(), done: false, editing: -1 };
  // A route saved on the server comes back if this device has nothing (for
  // example after switching phones).
  if (!build.links.length && v.mine.saved) {
    build.links = v.mine.saved.map((s) => ({ movie: s.movie, actor: s.actor }));
    build.done = true;
  } else if (!build.links.length && v.mine.partial?.length) {
    // Unfinished connections autosaved from another device.
    build.links = v.mine.partial.map((s) => ({ movie: s.movie, actor: s.actor }));
  }
  lastSaved = "";
  lastProgress = JSON.stringify(v.mine.partial ?? []);
  lastCount = build.links.length;
  lastRows = build.links.length;
  tidyOldRoutes();
}

function persist() {
  store.set(build.key, { links: build.links, draft: build.draft, done: build.done });
}

/** Forget routes from rooms this device has left. */
export function tidyOldRoutes() {
  try {
    const live = new Set(store.sessions().map((s) => s.code));
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i) || "";
      const m = k.match(/^cinelinks:(?:route|links):([A-Z0-9]{5}):/);
      if (m && (k.startsWith("cinelinks:links:") || !live.has(m[1]))) localStorage.removeItem(k);
    }
  } catch {}
}

export const routeSteps = () => build.links.map((l) => ({ movie: l.movie.trim(), actor: l.actor.trim() }));
export const routeComplete = () =>
  build.done && build.links.length > 0 && routeSteps().every((s) => s.movie && s.actor);
/** True when the route on screen is the one saved on the server. */
export const isSavedRoute = (saved) =>
  Boolean(saved) && routeComplete() && JSON.stringify(routeSteps()) === JSON.stringify(saved.map((s) => ({ movie: s.movie, actor: s.actor })));

// ---------- Rendering ----------

/**
 * The hole-progress bar under the actor cards: strokes so far, a segment
 * per stroke against par (over-par strokes in red), par and the timer.
 * The target's name only appears here once the actor cards scroll away.
 */
/** Film-strip frames: par frames, strokes lit green, strokes past par added in a warning colour
 *  after a gold par mark, with a "+n" tag. Used in play and for past scores. */
export function filmFrames(n, par, lit = -1) {
  const segs = Math.max(par, n);
  return (
    Array.from(
      { length: segs },
      (_, i) => `<i class="${i < n ? (i < par ? "on" : "on over") : ""}${i === lit ? " lit" : ""}${i === par - 1 && segs > par ? " par-mark" : ""}"></i>`,
    ).join("") + (n > par ? `<em class="over-tag">+${n - par}</em>` : "")
  );
}

export function holeBar(v) {
  return `<div class="holebar" id="holebar">
    <div class="hb-target" aria-hidden="true">${icon("flag")}<span>${esc(v.current.target)}</span></div>
    <div class="hb-main">
      <div class="hb-strokes"><b id="stroke-count">${build.links.length}</b><span id="stroke-word">strokes</span></div>
      <div class="hb-track" id="pips" aria-hidden="true" data-n="${build.links.length}"></div>
      <div class="hb-par"><b>${v.current.par}</b><span>par</span></div>
    </div>
  </div>`;
}

/** Show the target in the progress bar only while the actor cards are off screen. */
let cardWatcher = null;
export function watchMatchup() {
  cardWatcher?.disconnect();
  const cards = $("#matchup");
  const bar = $("#holebar");
  if (!cards || !bar || !("IntersectionObserver" in window)) return;
  cardWatcher = new IntersectionObserver(([e]) => bar.classList.toggle("show-target", !e.isIntersecting), { threshold: 0 });
  cardWatcher.observe(cards);
}

/** Has the player started a connection (a film or actor typed, or a link added)? */
export const connectionStarted = () => build.links.length > 0 || Boolean(build.draft.movie.trim() || build.draft.actor.trim());
/** Solo Quick Play swaps the pair instead of giving up: Shuffle before a connection, Skip after. */
const swapButton = () => {
  const skip = connectionStarted();
  return `<button type="button" class="ghost give-up swap-btn" data-act="swapPair" data-skip="${skip}" aria-label="${skip ? "Skip to a new pair" : "Shuffle for a new pair"}">${icon("shuffle")}${skip ? "Skip" : "Shuffle"}</button>`;
};
export function submitBar() {
  const v = view();
  return `<div class="submit-bar" id="submit-bar">
    ${v?.room?.canSwap ? swapButton() : `<button type="button" class="ghost give-up" data-act="giveUp">Give up</button>`}
    <button type="button" class="primary grow" id="submit-route" data-act="submitRoute">Submit</button>
  </div>`;
}

function draftHtml(v, n) {
  const d = build.draft;
  const prev = n ? build.links[n - 1].actor : v.current.start;
  const next =
    d.step === "actor"
      ? `<div class="actor-step" id="draft-next">
          <button type="button" class="icon-btn step-back" data-act="cancelActor" aria-label="Back to Add actor or Hit target">${icon("chevron-left")}</button>
          <div class="slot actor grow">${icon("user", "ico")}
            <input id="d-actor" maxlength="80" placeholder="Add actor" value="${esc(d.actor)}"
              aria-label="Link ${n + 1}: an actor in ${esc(d.movie || "that movie")}" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>
          <button type="button" class="tick" id="add-link" data-act="addDraft" aria-label="Confirm actor" disabled>${icon("check")}</button>
        </div>`
      : `<div class="choice" id="draft-next" ${d.movie.trim() ? "" : "hidden"}>
          <button type="button" id="add-actor" data-act="chooseActor">${icon("user-plus")}<span>Add actor</span></button>
          <button type="button" id="hit-target" data-act="finishDraft" aria-label="Hit target: your claim that ${esc(target())} is also in this film">${icon("flag")}<span>Hit target</span></button>
        </div>`;
  return `<li class="r-draft" id="draft">
    <span class="r-num now" aria-hidden="true">${n + 1}</span>
    <div class="r-body">
      <div class="slot movie">${icon("clapperboard", "ico")}
        <input id="d-movie" maxlength="80" placeholder="Add movie" value="${esc(d.movie)}"
          aria-label="Link ${n + 1}: a movie ${esc(prev)} was in" autocomplete="off" autocapitalize="words" enterkeyhint="next"></div>
      ${next}
    </div>
  </li>`;
}

export function renderBuilder() {
  const v = view();
  const el = $("#builder");
  if (!el || !v?.current) return;
  const t = target();
  const n = build.links.length;
  const fresh = n > lastRows ? n - 1 : -1;
  lastRows = n;

  const links = build.links
    .map((l, i) => {
      const goal = build.done && i === n - 1;
      if (build.editing === i) {
        return `<li class="r-link editing" data-i="${i}">
          <span class="r-num" aria-hidden="true">${i + 1}</span>
          <div class="r-body">
            <div class="slot movie">${icon("clapperboard", "ico")}
              <input id="e-movie" maxlength="80" placeholder="Add movie" value="${esc(l.movie)}" aria-label="Link ${i + 1}: movie" autocomplete="off" autocapitalize="words" enterkeyhint="next"></div>
            ${
              goal
                ? `<div class="r-goal-line">${icon("flag")}<span>${esc(t)}</span></div>`
                : `<div class="slot actor">${icon("user", "ico")}
              <input id="e-actor" maxlength="80" placeholder="Add actor" value="${esc(l.actor)}" aria-label="Link ${i + 1}: actor" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>`
            }
            <div class="row"><button type="button" class="small-btn ghost grow" data-act="cancelEdit">Cancel</button>
              <button type="button" class="small-btn secondary grow" data-act="saveEdit">Save</button></div>
          </div></li>`;
      }
      return `<li class="r-link${goal ? " goal" : ""}${i === fresh ? " fresh" : ""}" data-i="${i}">
        <span class="r-num" aria-hidden="true">${i + 1}</span>
        <div class="r-body">
          <button type="button" class="r-chips" data-act="editLink" data-i="${i}" aria-label="Edit link ${i + 1}: ${esc(l.movie)}, ${esc(l.actor)}">${linkBody(l.movie, l.actor, goal)}</button>
          <span class="r-check" data-ck="${i}" aria-live="polite"></span>
          <button type="button" class="r-del" data-act="removeLink" data-i="${i}" aria-label="Remove link ${i + 1}">${icon("x")}</button>
        </div></li>`;
    })
    .join("");

  const atLimit = n >= maxLinks();
  const draft = build.done
    ? ""
    : atLimit
      ? `<li class="r-draft limit"><p class="muted small">That's the ${maxLinks()}-link limit. Undo or remove a link to finish.</p></li>`
      : draftHtml(v, n);

  const end = build.done
    ? `<li class="r-node r-end reached" id="r-end"><span class="end-flag">${icon("flag")}</span>
        <span class="r-who" id="complete-banner"><b>Route complete</b><small>${n} stroke${n === 1 ? "" : "s"} · ${esc(scoreName(n, v.current.par))} · tap a link to edit</small></span></li>`
    : `<li class="r-node r-end" id="r-end" aria-label="Target"><span class="end-flag">${icon("flag")}</span></li>`;

  el.innerHTML = `
    <div class="route-head">
      <h3>Your route</h3>
      <div class="row">
        <button type="button" class="small-btn ghost" data-act="undoLink" ${n || build.draft.movie ? "" : "disabled"}>${icon("undo-2")}Undo</button>
        <button type="button" class="small-btn ghost" data-act="clearRoute" ${n ? "" : "disabled"}>Clear</button>
      </div>
    </div>
    <ol class="route${build.done ? " complete" : ""}">
      <li class="r-node r-start">${startTee()}<span class="r-who"><small>Start</small><b>${esc(v.current.start)}</b></span></li>
      ${links}
      ${draft}
      ${end}
    </ol>`;
  for (const id of ["d-movie", "e-movie"]) attachSuggest($("#" + id), "movie");
  for (const id of ["d-actor", "e-actor"]) attachSuggest($("#" + id), "actor");
  paintChecks();
  requestChecks();
  refreshBuilder();
}

// ---------- Checking links against the film records ----------
const checks = new Map(); // "from|movie|actor" → { status, reason, movie, missing }
let checking = "";
const fromOf = (i) => (i ? build.links[i - 1].actor : view().current.start);
const ckKey = (i) => `${norm(fromOf(i))}|${norm(build.links[i].movie)}|${norm(build.links[i].actor)}`;
const BADGE = {
  verified: ["ok", "check", "Verified in our film records"],
  invalid: ["bad", "x", "Not possible"],
  unknown: ["warn", "triangle-alert", "Can't be verified"],
};

/** Ask the server about any link not checked yet (one request for the whole route). */
function requestChecks() {
  const v = view();
  if (!v?.current || !build.links.length) return;
  if (build.links.every((_, i) => checks.has(ckKey(i)))) return;
  const steps = build.links.map((l) => ({ movie: l.movie, actor: l.actor }));
  const sig = JSON.stringify([v.current.start, steps]);
  if (checking === sig) return;
  checking = sig;
  const start = v.current.start;
  api("/api/check-route", { start, steps })
    .then((r) => {
      r.checks?.forEach((c, i) => checks.set(`${norm(i ? steps[i - 1].actor : start)}|${norm(steps[i].movie)}|${norm(steps[i].actor)}`, c));
      paintChecks();
    })
    .catch(() => {})
    .finally(() => (checking = ""));
}

/** Badges and reasons, drawn in place: the boxes being typed in are never redrawn. */
function paintChecks() {
  for (const el of $$("#builder .r-check[data-ck]")) {
    const i = Number(el.dataset.ck);
    if (!build.links[i]) continue;
    const c = checks.get(ckKey(i));
    const li = el.closest(".r-link");
    li.querySelector(".r-why")?.remove();
    li.classList.remove("has-why", "is-bad", "is-warn", "is-ok");
    if (!c) {
      el.innerHTML = "";
      continue;
    }
    const [cls, ic, label] = BADGE[c.status] ?? BADGE.unknown;
    el.className = `r-check ${cls}`;
    el.innerHTML = `${icon(ic)}<span class="sr-only">${label}</span>`;
    el.title = label;
    li.classList.add(`is-${cls}`);
    if (c.status === "verified") continue;
    const kind = c.missing?.kind;
    const guess = kind ? closest(kind, c.missing.name) : null;
    li.classList.add("has-why");
    el.closest(".r-body").insertAdjacentHTML(
      "beforeend",
      `<p class="r-why ${cls}">${esc(c.reason ?? "")}${
        guess ? ` <button type="button" class="dym" data-act="useGuess" data-i="${i}" data-kind="${kind}" data-guess="${esc(guess)}">Did you mean <b>${esc(guess)}</b>?</button>` : ""
      }${c.status === "invalid" ? " Tap the link to fix it." : ""}</p>`,
    );
  }
}

/** "Did you mean?": the player taps the suggestion, and the link is checked again. */
function useGuess(b) {
  const i = Number(b.dataset.i);
  const l = build.links[i];
  if (!l) return;
  if (b.dataset.kind === "movie") l.movie = b.dataset.guess;
  else if (!(build.done && i === build.links.length - 1)) l.actor = b.dataset.guess;
  commit();
}
const invalidLink = () => build.links.findIndex((_, i) => checks.get(ckKey(i))?.status === "invalid");

/** Update counts and buttons without redrawing (typing is never interrupted). */
export function refreshBuilder() {
  const v = view();
  if (!v?.current) return;
  const n = build.links.length;
  const par = v.current.par;
  const counter = $("#stroke-count");
  if (counter) {
    counter.textContent = String(n);
    if (n !== lastCount) {
      counter.classList.remove("bump");
      void counter.offsetWidth; // restart the animation
      counter.classList.add("bump");
      lastCount = n;
    }
    counter.classList.toggle("over", n > par);
    $("#stroke-word").textContent = n === 1 ? "stroke" : "strokes";
  }
  const pips = $("#pips");
  if (pips) {
    // A film strip: one frame per stroke. The frame a new stroke lights flashes once.
    const segs = Math.max(par, n);
    const lit = n > (Number(pips.dataset.n) || 0) ? n - 1 : -1;
    pips.dataset.n = String(n);
    pips.setAttribute("aria-label", `${n} of par ${par}`);
    pips.innerHTML = filmFrames(n, par, lit);
  }

  const swap = $(".swap-btn");
  if (swap && String(connectionStarted()) !== swap.dataset.skip) swap.outerHTML = swapButton();
  const choice = $(".choice#draft-next");
  if (choice) choice.hidden = !build.draft.movie.trim();
  const tick = $("#add-link");
  if (tick) {
    const typed = build.draft.actor.trim();
    const reaches = typed && norm(typed) === norm(target());
    tick.disabled = !typed || !build.draft.movie.trim();
    tick.classList.toggle("reaches", Boolean(reaches));
    tick.setAttribute("aria-label", reaches ? `Hit target: ${target()}` : "Confirm actor");
  }

  const btn = $("#submit-route");
  if (btn) {
    const complete = routeComplete();
    const saved = v.mine.saved;
    btn.disabled = !complete && !saved;
    btn.textContent = complete
      ? `Submit · ${n} stroke${n === 1 ? "" : "s"}`
      : saved
        ? `Submit saved · ${saved.length} stroke${saved.length === 1 ? "" : "s"}`
        : "Submit";
  }
}

// ---------- Actions ----------

function focusField(sel) {
  const el = $(sel);
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest" });
}

function commit(changed = true) {
  persist();
  renderBuilder();
  if (changed) scheduleAutosave();
}

function finishRoute() {
  build.done = true;
  build.draft = blankDraft();
  build.editing = -1;
  commit();
  sfx("target");
  $("#r-end")?.classList.add("pop");
  document.activeElement?.blur?.(); // put the keyboard away
  $("#r-end")?.scrollIntoView({ block: "center", behavior: "smooth" });
}

/** Step 2A: the player is carrying on, so ask for the next actor. */
export function chooseActor() {
  if (!build.draft.movie.trim()) return toast("Add a movie first", "error");
  build.draft.step = "actor";
  persist();
  renderBuilder();
  focusField("#d-actor");
}

export function cancelActor() {
  build.draft.step = "movie";
  build.draft.actor = "";
  persist();
  renderBuilder();
  focusField("#d-movie");
}

/** Step 3A: confirm the actor. Typing the target here finishes the route. */
export function addDraft() {
  const movie = build.draft.movie.trim();
  const actor = build.draft.actor.trim();
  if (!movie) return toast("Add a movie first", "error");
  if (!actor) return;
  if (build.links.length >= maxLinks()) return;
  const reaches = norm(actor) === norm(target());
  build.links.push({ movie, actor: reaches ? target() : actor });
  build.draft = blankDraft();
  if (reaches) return finishRoute();
  sfx("connect");
  commit();
  focusField("#d-movie");
}

/** Step 3B: Hit target. The player says the target is in this movie too. */
export function finishDraft() {
  const movie = build.draft.movie.trim();
  if (!movie) return toast("Add a movie first", "error");
  build.links.push({ movie, actor: target() });
  finishRoute();
}

export function removeLink(i) {
  const n = build.links.length;
  if (i < 0 || i >= n) return;
  if (build.done && i === n - 1) build.done = false;
  build.links.splice(i, 1);
  build.editing = -1;
  if (!build.links.length) build.done = false;
  commit();
}

/** Step back one move. */
export function undoLink() {
  const d = build.draft;
  if (build.done) {
    // Un-hit the target: the movie goes back, with the two choices.
    const last = build.links.pop();
    build.done = false;
    build.draft = { movie: last.movie, actor: "", step: "movie" };
  } else if (d.step === "actor") {
    build.draft = { ...d, actor: "", step: "movie" };
  } else if (d.movie) {
    build.draft = blankDraft();
  } else if (build.links.length) {
    const last = build.links.pop();
    build.draft = { movie: last.movie, actor: last.actor, step: "actor" };
  }
  build.editing = -1;
  commit();
  focusField(build.draft.step === "actor" ? "#d-actor" : "#d-movie");
}

export function editLink(i) {
  build.editing = i;
  renderBuilder();
  focusField("#e-movie");
}

export function cancelEdit() {
  build.editing = -1;
  renderBuilder();
}

export function saveEdit() {
  const i = build.editing;
  const l = build.links[i];
  if (!l) return cancelEdit();
  const movie = ($("#e-movie")?.value || "").trim();
  const isGoal = build.done && i === build.links.length - 1;
  const actor = isGoal ? l.actor : ($("#e-actor")?.value || "").trim();
  if (!movie || !actor) return toast("Each link needs a movie and an actor", "error");
  build.links[i] = { movie, actor };
  // Typing the target here makes this link the last one.
  if (!isGoal && norm(actor) === norm(target())) {
    const cut = build.links.length - (i + 1);
    build.links = build.links.slice(0, i + 1);
    build.links[i].actor = target();
    if (cut) toast(`Route shortened to ${i + 1} stroke${i ? "s" : ""}`);
    build.editing = -1;
    return finishRoute();
  }
  build.editing = -1;
  commit();
}

export function clearRoute() {
  confirmModal("Clear your route?", "Every link will be removed. Your best saved route stays saved.", "Clear", () => {
    build.links = [];
    build.draft = blankDraft();
    build.done = false;
    build.editing = -1;
    commit(false);
    focusField("#d-movie");
  });
}

/** The one Submit button: the route on screen if it's complete, otherwise the saved one. */
export function submitBuilt() {
  const bad = invalidLink();
  if (routeComplete() && bad >= 0) return toast(`Connection ${bad + 1} isn't possible. Tap it to fix it first.`, "error");
  if (routeComplete()) {
    clearTimeout(autosaveTimer); // a late save after submitting would be refused
    return send({ type: "submit", route: routeSteps() });
  }
  if (view().mine.saved) return send({ type: "submit" });
  toast(`Your route has to reach ${target()} first`, "error");
}

// A finished route is saved on the server straight away, so a timeout or a
// lost connection never costs the player a route they had completed. The
// server keeps the shortest one.
function scheduleAutosave(wait = 0) {
  if (!wait) scheduleProgress();
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    const v = view();
    // Give the link checks a moment (at most ~3 s), so an impossible link isn't sent.
    if (wait < 6 && build.links.some((_, i) => !checks.has(ckKey(i)))) return scheduleAutosave(wait + 1);
    if (!build.key || !routeComplete() || v?.room.phase !== "playing" || v.mine.submitted || invalidLink() >= 0) return;
    const steps = routeSteps();
    const sig = JSON.stringify(steps);
    if (sig === lastSaved) return;
    lastSaved = sig;
    send({ type: "save", route: steps });
  }, 400);
}

/** Unfinished connections go to the server too (never scored), so another device can pick up here. */
function scheduleProgress() {
  clearTimeout(progressTimer);
  progressTimer = setTimeout(() => {
    const v = view();
    if (!build.key || v?.room.phase !== "playing" || v.mine.submitted) return;
    const steps = routeSteps().filter((x) => x.movie && x.actor);
    const sig = JSON.stringify(steps);
    if (sig === lastProgress) return;
    lastProgress = sig;
    send({ type: "progress", route: steps });
  }, 1200);
}

// Typing in the draft boxes.
document.addEventListener("input", (e) => {
  const id = e.target.id;
  if (id !== "d-movie" && id !== "d-actor") return;
  build.draft[id === "d-movie" ? "movie" : "actor"] = e.target.value;
  persist();
  refreshBuilder();
});

// Enter on a movie goes on to Add actor; Enter on an actor confirms it.
document.addEventListener("keydown", (e) => {
  const id = e.target.id;
  if (e.key === "Escape" && id === "d-actor") return cancelActor();
  if (e.key !== "Enter") return;
  if (id === "d-movie") {
    e.preventDefault();
    if (build.draft.movie.trim()) build.draft.step === "actor" ? focusField("#d-actor") : chooseActor();
  } else if (id === "d-actor") {
    e.preventDefault();
    if (build.draft.actor.trim()) addDraft();
  } else if (id === "e-movie") {
    e.preventDefault();
    ($("#e-actor") || e.target).focus();
    if (!$("#e-actor")) saveEdit();
  } else if (id === "e-actor") {
    e.preventDefault();
    saveEdit();
  }
});

export const builderActions = {
  chooseActor,
  cancelActor,
  addDraft,
  finishDraft,
  removeLink: (b) => removeLink(Number(b.dataset.i)),
  undoLink,
  editLink: (b) => editLink(Number(b.dataset.i)),
  cancelEdit,
  saveEdit,
  clearRoute,
  submitRoute: submitBuilt,
  useGuess,
};
