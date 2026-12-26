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

/**
 * A suggestion list under a text box: matches as the player types, years on films,
 * "Did you mean?" for close spellings. Tapping a suggestion fills the box (and fires
 * "input", so the page's own handlers see it); nothing is filled in automatically.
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
  // In the page flow, under the box's row: it pushes the buttons below down rather than covering them.
  const slot = input.closest(".slot") ?? input;
  const row = slot.parentElement;
  (row && getComputedStyle(row).flexDirection === "row" && !row.classList.contains("r-body") ? row : slot).after(box);
  let items = [];
  let at = -1;
  const hide = () => ((box.hidden = true), (at = -1), input.setAttribute("aria-expanded", "false"));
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
    input.setAttribute("aria-expanded", "true");
  };
  const mark = () => {
    box.querySelectorAll("[role=option]").forEach((li, i) => li.setAttribute("aria-selected", String(i === at)));
    input.setAttribute("aria-activedescendant", at >= 0 ? `${box.id}-${at}` : "");
  };
  input.addEventListener("input", (e) => e.isTrusted && draw());
  input.addEventListener("focus", draw);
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
  // pointerdown, not click: the box keeps focus, so the keyboard stays up on phones.
  box.addEventListener("pointerdown", (e) => {
    const li = e.target.closest("[role=option]");
    if (!li) return;
    e.preventDefault();
    pick(items[Number(li.dataset.i)].label);
  });
}
