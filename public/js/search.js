// Deterministic fuzzy search over the game's own actor names and film titles (no network).
// Exact matches first, then prefixes, word starts and substrings, then close spellings
// ("Did you mean?"). A suggestion is only ever used when the player taps it: an approximate
// match is never accepted on its own, and connections are still checked by the server.
import { esc, icon, meta } from "./core.js";
import { makeIndex, rank, searchKey } from "./fuzzy.js";

const lists = {};
function list(kind) {
  const src = (kind === "actor" ? meta.actors : meta.movies) ?? [];
  if (lists[kind]?.src !== src) lists[kind] = { src, items: makeIndex(kind, src) };
  return lists[kind].items;
}

/** Up to `limit` matches for what the player typed ("fuzzy" when they're close spellings). */
export const search = (kind, typed, limit = 6) => rank(list(kind), kind, typed, limit);

/** The closest record to a name the records don't have, for "Did you mean?" (null if none, or the same). */
export function closest(kind, name) {
  const r = search(kind, name, 1);
  const it = r.items[0];
  return it && searchKey(it.label) !== searchKey(name) ? it.label : null;
}

/** The lowest point a dropdown may reach: the bottom of the visible area (above a phone's keyboard). */
function floor() {
  const vv = window.visualViewport;
  return vv ? vv.offsetTop + vv.height : innerHeight;
}
/** The highest point it may reach: below the sticky header, and the hole bar while it's stuck under it. */
function ceiling() {
  const vv = window.visualViewport;
  let top = vv ? vv.offsetTop : 0;
  for (const el of document.querySelectorAll(".screen > .topbar, .holebar")) {
    const r = el.getBoundingClientRect();
    if (r.height && r.top <= top + 2 && r.bottom > top) top = r.bottom;
  }
  return top;
}

/** Keep the box being typed in fully visible: above the keyboard, below the header. */
function keepVisible(input) {
  const r = input.getBoundingClientRect();
  const low = floor() - 12;
  const high = ceiling() + 12;
  if (r.bottom > low) window.scrollBy(0, r.bottom - low);
  else if (r.top < high) window.scrollBy(0, r.top - high);
}

/**
 * A suggestion list anchored to a text box: directly below it, or above it when there isn't
 * room below (on a phone with the keyboard open, say). Four suggestions show at once; more
 * scroll. Matches as the player types, years on films, "Did you mean?" for close spellings.
 * Tapping a suggestion fills the box (and fires "input", so the page's own handlers see it);
 * nothing is filled in automatically. A tick at the end of the box (in space kept for it, so
 * it never covers the text) shows once the box holds a name from the game's records.
 */
export function attachSuggest(input, kind) {
  if (!input || input.dataset.suggest) return;
  input.dataset.suggest = kind;
  input.removeAttribute("list");
  input.setAttribute("aria-autocomplete", "list");
  const box = document.createElement("ul");
  box.className = "suggest";
  box.id = `${input.id}-suggest`;
  box.setAttribute("role", "listbox");
  box.hidden = true;
  input.setAttribute("aria-controls", box.id);
  const slot = input.closest(".slot") ?? input.parentElement;
  slot.classList.add("has-suggest");
  const tick = document.createElement("span");
  tick.className = "in-tick";
  tick.hidden = true;
  tick.innerHTML = `${icon("check")}<span class="sr-only">In our film records</span>`;
  tick.title = "In our film records";
  slot.append(tick, box);
  let items = [];
  let at = -1;
  /** The tick: only when the box isn't being chosen from and holds a name the records have. */
  const confirm = () => {
    const v = input.value.trim();
    const it = v && box.hidden ? search(kind, v, 1).items[0] : null;
    tick.hidden = !(it && searchKey(it.label) === searchKey(v));
  };
  const place = () => {
    if (box.hidden) return;
    box.classList.remove("up");
    box.style.maxHeight = "";
    slot.style.marginBottom = "";
    const want = Math.min(box.scrollHeight, parseFloat(getComputedStyle(box).maxHeight) || box.scrollHeight);
    let r = input.getBoundingClientRect();
    // Below is preferred: scroll the box up towards the header to make room, if the page can.
    const short = want - (floor() - r.bottom - 10);
    if (short > 0) {
      window.scrollBy(0, Math.min(short, Math.max(0, r.top - ceiling() - 12)));
      r = input.getBoundingClientRect();
    }
    const below = floor() - r.bottom - 10;
    const above = r.top - ceiling() - 10;
    const up = below < want && above > below;
    box.classList.toggle("up", up);
    const room = up ? above : below;
    if (room < want) box.style.maxHeight = `${Math.max(room, 96)}px`;
    // Opening below, it keeps its space in the page: the buttons under the box move down, never covered.
    slot.style.marginBottom = up ? "" : `${box.offsetHeight + 6}px`;
  };
  // The row holding an open list is lifted above the sticky bars, so nothing draws over the list.
  const lift = (on) => (input.closest("li") ?? slot).classList.toggle("sg-open", on);
  const hide = () => ((box.hidden = true), (at = -1), lift(false), (slot.style.marginBottom = ""), input.setAttribute("aria-expanded", "false"), confirm());
  const pick = (label) => {
    input.value = label;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    hide();
  };
  const draw = () => {
    const r = search(kind, input.value);
    items = r.items.filter((it) => it.label !== input.value.trim());
    if (!items.length || document.activeElement !== input) return hide();
    at = -1;
    box.innerHTML = `${r.fuzzy ? `<li class="sg-head" role="presentation">${icon("sparkles")}Did you mean?</li>` : ""}${items
      .map((it, i) => `<li role="option" id="${box.id}-${i}" data-i="${i}">${icon(kind === "movie" ? "clapperboard" : "user")}<span>${esc(it.label)}</span></li>`)
      .join("")}`;
    box.hidden = false;
    lift(true);
    box.scrollTop = 0;
    tick.hidden = true;
    input.setAttribute("aria-expanded", "true");
    place();
  };
  const mark = () => {
    box.querySelectorAll("[role=option]").forEach((li, i) => li.setAttribute("aria-selected", String(i === at)));
    input.setAttribute("aria-activedescendant", at >= 0 ? `${box.id}-${at}` : "");
    box.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" });
  };
  // On phones the keyboard opens after focus: keep the box in view as the visible area shrinks.
  const settle = () => {
    if (document.activeElement !== input) return;
    keepVisible(input);
    place();
  };
  const vv = window.visualViewport;
  const onViewport = () => (input.isConnected ? settle() : vv?.removeEventListener("resize", onViewport));
  vv?.addEventListener("resize", onViewport);
  input.addEventListener("input", (e) => (e.isTrusted ? draw() : confirm()));
  input.addEventListener("focus", () => {
    draw();
    setTimeout(settle, 320);
  });
  input.addEventListener("blur", () => setTimeout(hide, 120));
  input.addEventListener("keydown", (e) => {
    if (box.hidden) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      at = (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      mark();
    } else if (e.key === "Enter" && at >= 0) {
      e.preventDefault();
      e.stopImmediatePropagation();
      pick(items[at].label);
    } else if (e.key === "Escape") {
      e.stopImmediatePropagation();
      hide();
    }
  }, true);
  // pointerdown, not click: the box keeps focus, so the keyboard stays up on phones. A drag
  // (scrolling the list) isn't a choice: only a tap that ends where it started picks.
  let down = null;
  box.addEventListener("pointerdown", (e) => {
    const li = e.target.closest("[role=option]");
    e.preventDefault();
    down = li ? { li, y: e.clientY } : null;
  });
  box.addEventListener("pointerup", (e) => {
    const li = e.target.closest("[role=option]");
    if (down && li === down.li && Math.abs(e.clientY - down.y) < 10) pick(items[Number(li.dataset.i)].label);
    down = null;
  });
  confirm();
}
