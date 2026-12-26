// Weekly shortest-route reveals: the allowance, its film-strip, the reset countdown, the
// confirmation and the revealed route. The server decides everything that matters (what is
// protected, how many reveals are left, when the week resets); a guest's count stays in this
// browser only when the server can't keep it (accounts off).
import { $, $$, api, avatar, confirmModal, esc, icon, meta, routeList, store } from "./core.js";
import { accountsEnabled } from "./account.js";

/** The same pairing key as the server (src/protect.ts): either way round, names normalised. */
const nameKey = (s) =>
  String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
export const pairKey = (a, b) => [nameKey(a), nameKey(b)].sort().join("|");

let status = store.get("reveals:status", null);
let skew = 0; // server clock minus this device's clock
let loading = null;
const listeners = new Set();

const localPairs = () => store.get("reveals:local", {}); // pair → week revealed (guests without a server count)
/** Fetch this week's allowance from the server (the source of truth on every device). */
export function loadReveals(force = false) {
  if (loading && !force) return loading;
  loading = api("/api/reveals")
    .then((s) => {
      skew = s.now - Date.now();
      if (!s.server) {
        const mine = localPairs();
        s.used = Object.values(mine).filter((w) => w === s.week).length;
        s.revealed = Object.keys(mine);
      }
      status = s;
      store.set("reveals:status", { ...s, now: undefined });
      listeners.forEach((f) => f());
      return s;
    })
    .catch(() => status)
    .finally(() => setTimeout(() => (loading = null), 0));
  return loading;
}
export const onReveals = (f) => (listeners.add(f), () => listeners.delete(f));
const left = (s) => Math.max(0, s.limit - s.used);
const revealedBefore = (pair) => Boolean(status?.revealed?.includes(pair) || store.get("reveal:" + pair));

/** Five (or the allowance's number of) film frames: mint for available, muted for used. */
export function revealStrip(s = status) {
  if (!s) return "";
  return `<span class="rv-strip" role="img" aria-label="${left(s)} of ${s.limit} weekly reveals remaining">${Array.from({ length: s.limit }, (_, i) =>
    `<i class="${i < left(s) ? "on" : ""}"></i>`).join("")}</span>`;
}
export const revealCount = (s = status) => (s ? `${left(s)} of ${s.limit} weekly reveal${s.limit === 1 ? "" : "s"} remaining` : "");

/** "Resets Monday 28 Dec, 00:00 · 2 days 14 hours remaining", in this device's time zone, kept live. */
function remaining(at) {
  const ms = Math.max(0, at - (Date.now() + skew));
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const part = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return d ? `${part(d, "day")} ${part(h, "hour")}` : h ? `${part(h, "hour")} ${part(m, "minute")}` : part(Math.max(m, ms > 0 ? 1 : 0), "minute");
}
export const whenText = (at) =>
  new Date(at).toLocaleString(undefined, { weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const resetLine = (s = status) =>
  s ? `<span class="rv-reset" data-reset="${s.resetsAt}">Resets ${esc(whenText(s.resetsAt))} · <b>${remaining(s.resetsAt)}</b> remaining</span>` : "";
setInterval(() => {
  const els = $$("[data-reset]");
  if (!els.length) return;
  for (const el of els) {
    const at = Number(el.dataset.reset);
    if (at - (Date.now() + skew) <= 0) return void loadReveals(true); // the week has turned: fresh allowance
    const b = el.querySelector("b");
    if (b) b.textContent = remaining(at);
  }
}, 20_000);

const EXPLAIN = "You have a limited number of reveals each week. Choose when to use them.";

/**
 * The reveal panel for a closed hole. `lock` is the room's answer ({ locked, reason, until });
 * `ctx` = { code, hole, start, target, pid, token }.
 */
export function revealPanel(el, ctx, lock) {
  if (!el) return;
  const draw = () => {
    if (!el.isConnected) return;
    const pair = pairKey(ctx.start, ctx.target);
    const shown = store.get("reveal:" + pair);
    if (lock?.locked) {
      el.innerHTML = `<div class="rv-lock">${icon("lock")}<p><b>Shortest route protected</b><small>${esc(lock.reason)} ${
        lock.until ? `You can reveal it from ${esc(whenText(lock.until))}.` : ""}</small></p></div>`;
      return;
    }
    if (shown) {
      el.innerHTML = routeHtml(ctx.start, ctx.target, shown) + `<p class="small muted">${icon("eye")} Revealed. Coming back to this route never uses another reveal.</p>
        ${status ? `<div class="rv-allow">${revealStrip()}<b>${revealCount()}</b></div><p class="small rv-when">${resetLine()}</p>` : ""}`;
      return;
    }
    if (!status) {
      el.innerHTML = `<div class="loading small"><span class="spinner" aria-hidden="true"></span>Checking your reveals…</div>`;
      return;
    }
    const again = revealedBefore(pair);
    const out = !again && left(status) === 0;
    el.innerHTML = `
      <button type="button" class="${out ? "" : "secondary"} block rv-btn" data-reveal ${out ? "disabled" : ""}>${icon(out ? "lock" : "eye")}${
        out ? "Weekly reveal limit reached" : again ? "View revealed route" : "Reveal shortest route"}</button>
      ${again ? `<p class="small muted center">You revealed this pairing before, so it's free to view.</p>` : `
      <div class="rv-allow">${revealStrip()}<b>${revealCount()}</b></div>
      <p class="small muted">${EXPLAIN}</p>`}
      <p class="small rv-when">${resetLine()}</p>
      ${out && !status.signedIn && accountsEnabled() ? `<p class="small rv-invite"><button type="button" class="linkish" data-auth="create">Create a free account</button> for ${meta.reveals?.registered ?? 5} weekly reveals.</p>` : ""}`;
    el.querySelector("[data-reveal]")?.addEventListener("click", () => ask(ctx, pair, again, draw));
  };
  const off = onReveals(draw);
  new MutationObserver((_, o) => !el.isConnected && (off(), o.disconnect())).observe(document.body, { childList: true, subtree: true });
  draw();
  loadReveals();
}

function ask(ctx, pair, again, draw) {
  if (again) return reveal(ctx, pair, draw);
  const n = left(status);
  confirmModal("Reveal this route?", `This will use 1 of your remaining ${n} weekly reveal${n === 1 ? "" : "s"}.`, "Reveal", () => reveal(ctx, pair, draw));
}

async function reveal(ctx, pair, draw) {
  const btn = document.querySelector("[data-reveal]");
  if (btn) (btn.disabled = true), (btn.textContent = "Revealing…");
  try {
    const r = await api("/api/reveal", { room: ctx.code, playerId: ctx.pid, token: ctx.token, hole: ctx.hole });
    if (r.locked) return void revealPanel(btn?.closest(".rv-box"), ctx, r);
    if (r.limitReached) {
      await loadReveals(true);
      return draw();
    }
    if (!r.route) {
      const box = btn?.closest(".rv-box");
      if (box) box.innerHTML = `<p class="muted small">Our film records can't verify a route for this pairing yet, so nothing was used.</p>`;
      return;
    }
    store.set("reveal:" + (r.pair ?? pair), r.route.steps);
    if (!r.server) {
      const mine = localPairs();
      if (!(r.pair in mine)) mine[r.pair] = r.week;
      store.set("reveals:local", mine);
    }
    await loadReveals(true);
    draw();
  } catch (e) {
    draw();
    const box = document.querySelector(".rv-box");
    box?.insertAdjacentHTML("beforeend", `<p class="small rv-err">${esc(e.message)}</p>`);
  }
}

/** The revealed route: the actors' photos, then the numbered route rows with film years. */
export function routeHtml(start, target, steps) {
  const chain = [start, ...steps.map((s) => s.actor)];
  return `<div class="sol-chain" aria-hidden="true">${chain
    .map((n, i) => `${i ? `<span class="sol-arrow">${icon("chevron-right")}</span>` : ""}<span class="sol-actor">${avatar(n, i === chain.length - 1 ? "target" : i ? "" : "start", true)}<small>${esc(n.split(" ").slice(-1)[0])}</small></span>`)
    .join("")}</div>
    ${routeList(start, steps, { summary: esc(target), label: "Shortest known route" })}
    <p class="tiny muted">Every connection is in our film records. Other routes just as short may exist.</p>`;
}

/** The compact Weekly reveals card for the signed-in profile. */
export function revealsCard(el) {
  if (!el) return;
  const draw = () => {
    if (!el.isConnected || !status) return;
    el.innerHTML = `<div class="card rv-card"><div class="row between"><h3>Weekly reveals</h3>${revealStrip()}</div>
      <p><b>${revealCount()}</b></p>
      <p class="small rv-when">${resetLine()}</p>
      <p class="small muted">After a hole, you can reveal its shortest known route. ${EXPLAIN} A route you've revealed stays free to view, and routes in competitions that are still open stay protected until they close.</p></div>`;
  };
  onReveals(draw);
  draw();
  loadReveals(true);
}
