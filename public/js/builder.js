// The connection builder: the player grows a route one link at a time,
// from the starting actor towards the target. No empty boxes to delete:
// there is only ever the next link to fill, and the player says when a
// movie is their final connection. Nothing here checks film facts; routes
// are reviewed by the other players after each hole.
import { $, avatar, celebrate, confirmModal, esc, norm, scoreName, sfx, store, toast } from "./core.js";
import { room, send } from "./conn.js";

const blankDraft = () => ({ movie: "", actor: "" });
let build = { key: null, links: [], draft: blankDraft(), done: false, editing: -1 };
let autosaveTimer = null;
let lastSaved = "";
let lastCount = 0;

const view = () => room.view;
const target = () => view().current.target;
const maxLinks = () => view().room.rules.maxConnections;

/** Load this hole's route from the device (or the server's saved copy). */
export function loadBuild(v) {
  const key = `route:${room.code}:${v.room.round}:${v.current.number}`;
  if (build.key === key) return;
  const saved = store.get(key);
  build =
    saved && Array.isArray(saved.links)
      ? { key, links: saved.links, draft: saved.draft || blankDraft(), done: Boolean(saved.done), editing: -1 }
      : { key, links: [], draft: blankDraft(), done: false, editing: -1 };
  // A route saved on the server comes back if this device has nothing (for
  // example after switching phones).
  if (!build.links.length && v.mine.saved) {
    build.links = v.mine.saved.map((s) => ({ movie: s.movie, actor: s.actor }));
    build.done = true;
  }
  lastSaved = "";
  lastCount = build.links.length;
  tidyOldRoutes();
}

function persist() {
  store.set(build.key, { links: build.links, draft: build.draft, done: build.done });
}

/** Forget routes from rooms this device has left. */
function tidyOldRoutes() {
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

// ---------- Rendering ----------

/** The sticky bar: target, strokes against par, timer. */
export function holeBar(v) {
  const par = v.current.par;
  return `<div class="holebar" id="holebar">
    <div class="hb-target">${avatar(v.current.target, "sm")}<span><small>⛳ Target</small><b>${esc(v.current.target)}</b></span></div>
    <div class="hb-score"><span class="hb-strokes"><b id="stroke-count">${build.links.length}</b><small id="stroke-word">/ par ${par}</small></span>
      <span class="pips" id="pips" aria-hidden="true"></span></div>
    ${v.current.deadline ? `<span class="pill timer" data-timer>–:––</span>` : ""}
  </div>`;
}

export function submitBar() {
  return `<div class="submit-bar" id="submit-bar">
    <p class="hint" id="submit-hint"></p>
    <div class="row">
      <button type="button" class="ghost danger-text" data-act="giveUp">Give up</button>
      <button type="button" class="primary grow" id="submit-route" data-act="submitRoute">Submit</button>
    </div>
  </div>`;
}

export function renderBuilder() {
  const v = view();
  const el = $("#builder");
  if (!el || !v?.current) return;
  const t = target();
  const n = build.links.length;

  const links = build.links
    .map((l, i) => {
      const goal = build.done && i === n - 1;
      if (build.editing === i) {
        return `<li class="r-link editing" data-i="${i}">
          <span class="r-num" aria-hidden="true">${i + 1}</span>
          <div class="r-body">
            <div class="slot movie"><span class="ico" aria-hidden="true">🎬</span>
              <input id="e-movie" maxlength="80" placeholder="Add movie" value="${esc(l.movie)}" aria-label="Link ${i + 1}: movie" autocomplete="off" autocapitalize="words" enterkeyhint="next"></div>
            ${
              goal
                ? `<div class="r-goal-line">⛳ ${esc(t)}</div>`
                : `<div class="slot actor"><span class="ico" aria-hidden="true">★</span>
              <input id="e-actor" maxlength="80" list="actor-list" placeholder="Add actor" value="${esc(l.actor)}" aria-label="Link ${i + 1}: actor" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>`
            }
            <div class="row"><button type="button" class="small-btn ghost grow" data-act="cancelEdit">Cancel</button>
              <button type="button" class="small-btn secondary grow" data-act="saveEdit">Save link</button></div>
          </div></li>`;
      }
      return `<li class="r-link${goal ? " goal" : ""}" data-i="${i}">
        <span class="r-num" aria-hidden="true">${i + 1}</span>
        <div class="r-body">
          <button type="button" class="r-chips" data-act="editLink" data-i="${i}" aria-label="Edit link ${i + 1}: ${esc(l.movie)}, ${esc(l.actor)}">
            <span class="ch movie">${esc(l.movie)}</span>
            <span class="ch actor${goal ? " goal" : ""}">${goal ? "⛳ " : ""}${esc(l.actor)}</span>
          </button>
          <button type="button" class="r-del" data-act="removeLink" data-i="${i}" aria-label="Remove link ${i + 1}">✕</button>
        </div></li>`;
    })
    .join("");

  const atLimit = n >= maxLinks();
  const draft = build.done
    ? ""
    : atLimit
      ? `<li class="r-draft limit"><p class="muted small">That's the ${maxLinks()}-link limit. Remove or undo a link to finish your route.</p></li>`
      : `<li class="r-draft" id="draft">
          <span class="r-num now" aria-hidden="true">${n + 1}</span>
          <div class="r-body">
            <div class="slot movie"><span class="ico" aria-hidden="true">🎬</span>
              <input id="d-movie" maxlength="80" placeholder="Add movie" value="${esc(build.draft.movie)}"
                aria-label="Link ${n + 1}: a movie ${esc(n ? build.links[n - 1].actor : v.current.start)} was in" autocomplete="off" autocapitalize="words" enterkeyhint="next"></div>
            <div class="draft-next" id="draft-next" hidden>
              <div class="slot actor"><span class="ico" aria-hidden="true">★</span>
                <input id="d-actor" maxlength="80" list="actor-list" placeholder="Add actor" value="${esc(build.draft.actor)}"
                  aria-label="Link ${n + 1}: an actor in that movie" autocomplete="off" autocapitalize="words" enterkeyhint="next"></div>
              <button type="button" class="secondary block" id="add-link" data-act="addDraft">Add link</button>
              <div class="or-line"><span>or</span></div>
              <button type="button" class="final-btn" data-act="finishDraft"><span class="fb-kicker">⛳ Hit target</span><span>${esc(t)} is in this film too</span></button>
            </div>
          </div>
        </li>`;

  const strokes = n;
  el.innerHTML = `
    <div class="route-head">
      <h3>Your route</h3>
      <div class="row">
        <button type="button" class="small-btn ghost" data-act="undoLink" ${n || build.draft.movie ? "" : "disabled"}>↶ Undo</button>
        <button type="button" class="small-btn ghost" data-act="clearRoute" ${n ? "" : "disabled"}>Clear</button>
      </div>
    </div>
    <ol class="route${build.done ? " complete" : ""}">
      <li class="r-node r-start">${avatar(v.current.start, "sm")}<span><small>Start</small><b>${esc(v.current.start)}</b></span></li>
      ${links}
      ${draft}
      <li class="r-node r-end${build.done ? " reached" : ""}" id="r-end">${avatar(t, "sm")}<span><small>⛳ Target</small><b>${esc(t)}</b></span>
        ${build.done ? `<span class="flag" aria-hidden="true">⛳</span>` : ""}</li>
    </ol>
    ${
      build.done
        ? `<div class="complete-banner" id="complete-banner"><b>Route complete</b>
            <span>${strokes} stroke${strokes === 1 ? "" : "s"} · ${esc(scoreName(strokes, v.current.par))}</span>
            <small>Tap a link to edit it, or ✕ to cut it and shorten your route.</small></div>`
        : ""
    }`;
  refreshBuilder();
}

/** Update counts, hints and buttons without redrawing (typing is never interrupted). */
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
  }
  const pips = $("#pips");
  if (pips)
    pips.innerHTML = Array.from({ length: Math.max(par, n) }, (_, i) =>
      `<i class="${i < n ? (i < par ? "on" : "on over") : ""}"></i>`).join("");

  const next = $("#draft-next");
  if (next) next.hidden = !build.draft.movie.trim();
  const add = $("#add-link");
  if (add) {
    const reaches = build.draft.actor.trim() && norm(build.draft.actor) === norm(target());
    add.textContent = reaches ? `⛳ Finish at ${target()}` : "Add link";
    add.className = reaches ? "primary block" : "secondary block";
    add.disabled = !build.draft.actor.trim();
  }

  const btn = $("#submit-route");
  const hint = $("#submit-hint");
  if (btn) {
    const complete = routeComplete();
    btn.disabled = !complete;
    btn.textContent = complete ? `Submit · ${n} stroke${n === 1 ? "" : "s"}` : "Submit";
    hint.textContent = complete
      ? "Happy with it? You can still edit or shorten it."
      : build.draft.movie.trim()
        ? "Add the next actor, or hit the target"
        : n
          ? `Keep going to ⛳ ${target()}`
          : "Start with a movie your starting actor was in";
  }
}

// ---------- Actions ----------

function focusDraft(field = "movie") {
  const el = $(field === "movie" ? "#d-movie" : "#d-actor");
  if (el) el.focus({ preventScroll: false });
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
  sfx("complete");
  const end = $("#r-end");
  end?.classList.add("pop");
  celebrate($("#complete-banner"));
  document.activeElement?.blur?.(); // put the keyboard away
  $("#submit-bar")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

export function addDraft() {
  const movie = build.draft.movie.trim();
  const actor = build.draft.actor.trim();
  if (!movie) return toast("Add a movie first", "error");
  if (!actor) return toast("Add the next actor, or tap Hit target if the target is in this film", "error");
  if (build.links.length >= maxLinks()) return;
  const reaches = norm(actor) === norm(target());
  build.links.push({ movie, actor: reaches ? target() : actor });
  build.draft = blankDraft();
  sfx("tick");
  if (reaches) return finishRoute();
  commit();
  focusDraft("movie");
}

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

/** Step back one link: it goes back into the boxes to be changed. */
export function undoLink() {
  if (build.done) {
    const last = build.links.pop();
    build.done = false;
    build.draft = { movie: last.movie, actor: "" };
  } else if (build.draft.movie || build.draft.actor) {
    build.draft = blankDraft();
  } else if (build.links.length) {
    build.draft = build.links.pop();
  }
  build.editing = -1;
  commit();
  focusDraft(build.draft.movie ? "actor" : "movie");
}

export function editLink(i) {
  build.editing = i;
  renderBuilder();
  $("#e-movie")?.focus();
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
    if (cut) toast(`Route now ends at link ${i + 1}`);
    build.editing = -1;
    return finishRoute();
  }
  build.editing = -1;
  commit();
}

export function clearRoute() {
  confirmModal("Clear your route?", "Every link will be removed. A route already saved on the server stays saved.", "Clear", () => {
    build.links = [];
    build.draft = blankDraft();
    build.done = false;
    build.editing = -1;
    commit(false);
    focusDraft();
  });
}

export function submitBuilt() {
  if (!routeComplete()) return toast(`Your route has to reach ${target()} first`, "error");
  clearTimeout(autosaveTimer); // a late save after submitting would be refused
  send({ type: "submit", route: routeSteps() });
}

// A finished route is saved on the server straight away, so a timeout or a
// lost connection never costs the player a route they had completed.
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    const v = view();
    if (!build.key || !routeComplete() || v?.room.phase !== "playing" || v.mine.submitted) return;
    const steps = routeSteps();
    const sig = JSON.stringify(steps);
    if (sig === lastSaved) return;
    lastSaved = sig;
    send({ type: "save", route: steps });
  }, 400);
}

// Typing in the draft boxes.
document.addEventListener("input", (e) => {
  const id = e.target.id;
  if (id !== "d-movie" && id !== "d-actor") return;
  build.draft[id === "d-movie" ? "movie" : "actor"] = e.target.value;
  persist();
  refreshBuilder();
});

// Enter moves on: movie → actor → add the link.
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const id = e.target.id;
  if (id === "d-movie") {
    e.preventDefault();
    if (build.draft.movie.trim()) focusDraft("actor");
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
  addDraft,
  finishDraft,
  removeLink: (b) => removeLink(Number(b.dataset.i)),
  undoLink,
  editLink: (b) => editLink(Number(b.dataset.i)),
  cancelEdit,
  saveEdit,
  clearRoute,
  submitRoute: submitBuilt,
};
