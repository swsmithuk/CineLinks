// Branded dropdowns. Every <select> keeps its native element (forms, validation, value, change
// events and existing code all work unchanged), but tapping or clicking it opens the app's own
// list instead of the system picker: a sheet from the bottom on phones, a panel under the field on
// larger screens. Keyboard: Enter, Space or arrows open it; arrows move, Enter picks, Esc closes.
// Applied automatically to every select the app renders.
import { esc, icon } from "./core.js";

let open = null; // { sel, panel, backdrop, active, opts, onKey, onAway }

function enhance(sel) {
  if (sel.dataset.dd || sel.multiple || sel.size > 1) return;
  sel.dataset.dd = "1";
  const wrap = document.createElement("span");
  wrap.className = `dd ${sel.className}`.trim();
  sel.before(wrap);
  wrap.append(sel);
  // The tap target over the field; the select stays focusable for keyboards and screen readers.
  const hit = document.createElement("span");
  hit.className = "dd-hit";
  hit.addEventListener("click", (e) => (e.preventDefault(), sel.disabled || show(sel)));
  wrap.append(hit);
  sel.addEventListener("keydown", (e) => {
    if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(e.key) && !sel.disabled) (e.preventDefault(), show(sel));
  });
  sel.addEventListener("mousedown", (e) => e.preventDefault()); // a desktop click never opens the native list
}

function show(sel) {
  close();
  const opts = [...sel.options].filter((o) => !o.hidden);
  if (!opts.length) return;
  const phone = matchMedia("(max-width: 560px)").matches;
  const label = sel.getAttribute("aria-label") || (sel.id && document.querySelector(`label[for="${CSS.escape(sel.id)}"]`)?.textContent?.trim()) || "Choose";
  const backdrop = document.createElement("div");
  backdrop.className = `dd-backdrop${phone ? " sheet" : ""}`;
  const panel = document.createElement("div");
  panel.className = `dd-panel${phone ? " sheet" : ""}`;
  panel.setAttribute("role", "listbox");
  panel.setAttribute("aria-label", label);
  panel.innerHTML = `${phone ? `<p class="dd-title">${esc(label)}</p>` : ""}<ul>${opts
    .map((o, i) => {
      const group = o.parentElement?.tagName === "OPTGROUP" && o === o.parentElement.querySelector("option") ? `<li class="dd-group" role="presentation">${esc(o.parentElement.label)}</li>` : "";
      return `${group}<li class="dd-opt" role="option" id="dd-o${i}" data-i="${i}" aria-selected="${o.selected}" ${o.disabled ? 'aria-disabled="true"' : ""}><span>${esc(o.textContent)}</span>${o.selected ? icon("check") : ""}</li>`;
    })
    .join("")}</ul>`;
  document.body.append(backdrop, panel);
  if (!phone) place(sel, panel);
  const state = { sel, panel, backdrop, opts, active: Math.max(0, opts.findIndex((o) => o.selected)) };
  open = state;
  sel.closest(".dd")?.classList.add("is-open");
  mark(state);
  panel.querySelector(`[data-i="${state.active}"]`)?.scrollIntoView({ block: "nearest" });
  panel.addEventListener("click", (e) => {
    const li = e.target.closest(".dd-opt");
    if (li && li.getAttribute("aria-disabled") !== "true") pick(state, Number(li.dataset.i));
  });
  backdrop.addEventListener("click", () => close(true));
  state.onKey = (e) => {
    e.stopPropagation(); // handled here, never also by the field underneath (which would reopen the list)
    if (e.key === "Escape" || e.key === "Tab") return close(e.key === "Escape");
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step) {
      e.preventDefault();
      let i = state.active;
      do i = Math.min(opts.length - 1, Math.max(0, i + step));
      while (opts[i].disabled && i > 0 && i < opts.length - 1);
      state.active = i;
      mark(state);
    } else if (e.key === "Enter" || e.key === " ") (e.preventDefault(), opts[state.active].disabled || pick(state, state.active));
    else if (e.key.length === 1) {
      // Type to jump to the first option starting with that letter.
      const i = opts.findIndex((o, n) => n > state.active && o.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()));
      const j = i >= 0 ? i : opts.findIndex((o) => o.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()));
      if (j >= 0) (state.active = j), mark(state);
    }
  };
  state.onAway = () => close();
  document.addEventListener("keydown", state.onKey, true);
  if (!phone) addEventListener("resize", state.onAway, { once: true });
  if (!phone) addEventListener("scroll", state.onAway, { once: true, capture: true, passive: true });
}

function place(sel, panel) {
  const r = sel.getBoundingClientRect();
  const below = innerHeight - r.bottom - 12;
  const up = below < 220 && r.top > below;
  panel.style.minWidth = `${Math.max(r.width, 180)}px`;
  panel.style.left = `${Math.min(r.left, innerWidth - Math.max(r.width, 180) - 8)}px`;
  panel.style.maxHeight = `${Math.max(160, (up ? r.top : below) - 12)}px`;
  if (up) panel.style.bottom = `${innerHeight - r.top + 6}px`;
  else panel.style.top = `${r.bottom + 6}px`;
}

function mark(state) {
  state.panel.querySelectorAll(".dd-opt").forEach((li) => li.classList.toggle("active", Number(li.dataset.i) === state.active));
  state.panel.setAttribute("aria-activedescendant", `dd-o${state.active}`);
  state.panel.querySelector(".dd-opt.active")?.scrollIntoView({ block: "nearest" });
}

function pick(state, i) {
  const { sel, opts } = state;
  const changed = !opts[i].selected;
  opts[i].selected = true;
  close(true);
  if (changed) {
    sel.dispatchEvent(new Event("input", { bubbles: true }));
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

function close(refocus = false) {
  if (!open) return;
  const { sel, panel, backdrop, onKey, onAway } = open;
  open = null;
  panel.remove();
  backdrop.remove();
  document.removeEventListener("keydown", onKey, true);
  removeEventListener("resize", onAway);
  removeEventListener("scroll", onAway, { capture: true });
  sel.closest(".dd")?.classList.remove("is-open");
  if (refocus && sel.isConnected) sel.focus({ preventScroll: true });
}

/** Turn every select on the page (now and later) into a branded dropdown. */
export function initDropdowns() {
  const run = (root) => root.querySelectorAll?.("select:not([data-dd])").forEach(enhance);
  run(document);
  let queued = false;
  new MutationObserver(() => {
    if (open && !open.sel.isConnected) close();
    if (queued) return;
    queued = true;
    queueMicrotask(() => ((queued = false), run(document)));
  }).observe(document.body, { childList: true, subtree: true });
}
