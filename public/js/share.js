// One sharing system for every mode: a share sheet (native share, copy link,
// copy text, save image) and branded, spoiler-free result cards drawn on a
// canvas from local files only (logo, font, actor photos), so nothing leaves
// the device until the player chooses to share it.
import { $, actorPhoto, esc, icon, initials, modal, scoreName, store, toast, toPar, withRef } from "./core.js";
import { ICONS } from "./icons.js";
import { currentUser, rpcCall, signedIn } from "./account.js";

const W = 1080;
const H = 1350;
const C = {
  bg: "#161f1b",
  surface: "#1c2621",
  surface2: "#25312c",
  line: "rgba(245,242,233,0.14)",
  gold: "#ccb17a",
  goldHi: "#e0c895",
  mint: "#79c6a0",
  white: "#f5f2e9",
  text2: "rgba(245,242,233,0.76)",
  text3: "rgba(245,242,233,0.56)",
  red: "#f0907f",
  paper: "#f8f5ee",
  ink: "#1b1b1b",
  cardRed: "#b23a2c",
  cardBlue: "#2c3e50",
};
const FONT = '"Outfit", system-ui, sans-serif';

// ---------- Links (stable, validated on arrival) ----------

const origin = () => location.origin;
/** The public short link, for general promotion. Games, rooms, courses and sign-in use direct links. */
export const PROMO_URL = "https://bit.ly/sixtothepin";

/** A Quick Play challenge anyone can replay exactly: actors, par, difficulty and timer. */
export function challengeUrl({ start, target, par, difficulty = "medium", timer = 0 }, from = null) {
  const q = new URLSearchParams({ s: start, t: target, p: String(par), d: difficulty });
  if (timer) q.set("tm", String(timer));
  // The sender's score travels with the link (unverified: it is shown as theirs, never as a record).
  if (from?.strokes) {
    q.set("sc", String(from.strokes));
    if (from.name && from.name !== "You") q.set("by", from.name.slice(0, 24));
  }
  q.set("via", "share");
  return withInvite(`${origin()}/q?${q}`);
}
export const dailyUrl = (n) => withInvite(`${origin()}/daily/${n}?via=share`);
export const courseUrl = (code) => withInvite(`${origin()}/c/${code}?via=share`);

// ---------- Who shared it (signed-in senders only) ----------
// A shared Daily, course or Quick Play challenge carries the sender's opaque share token (inv=…),
// never their id or username. A signed-in recipient who opens it is recorded against the sender,
// whose page then shows their verified score once they finish (scores only, never routes).
const myToken = () => {
  const t = store.get("share:token", null);
  return signedIn() && t?.u === currentUser()?.id ? t.t : null;
};
function withInvite(url) {
  const t = myToken();
  if (!t) return url;
  const u = new URL(url);
  u.searchParams.set("inv", t);
  return String(u);
}
/** Fetch this player's share token once, so links can be shared instantly (share sheets need the tap). */
export async function loadShareToken() {
  if (!signedIn() || myToken()) return;
  try {
    store.set("share:token", { u: currentUser()?.id, t: await rpcCall("my_share_token") });
  } catch {}
}
/** The challenge a shared link is for: a Daily, a course or a Quick Play pairing. */
function inviteTarget(loc) {
  const q = new URLSearchParams(loc.search);
  let m;
  if ((m = loc.pathname.match(/^\/daily\/(\d{1,6})\/?$/))) return { kind: "daily", ref: m[1] };
  if ((m = loc.pathname.match(/^\/c\/([A-Za-z0-9]{6})\/?$/))) return { kind: "course", ref: m[1].toUpperCase() };
  if (loc.pathname === "/q" && q.get("s") && q.get("t") && /^[3-8]$/.test(q.get("p") ?? "")) return { kind: "quick", ref: `${q.get("s")}|${q.get("t")}|${q.get("p")}` };
  return null;
}
/** Note a shared link on arrival, and record any waiting ones once signed in (kept until then). */
export async function noteInvite(loc = location) {
  const token = new URLSearchParams(loc.search).get("inv");
  const target = token && /^[a-z0-9]{10}$/.test(token) ? inviteTarget(loc) : null;
  loadShareToken();
  let pending = store.get("share:pending", []);
  if (target && token !== myToken() && !pending.some((x) => x.token === token && x.kind === target.kind && x.ref === target.ref))
    store.set("share:pending", (pending = [...pending, { token, ...target }].slice(-20)));
  if (!signedIn() || !pending.length) return;
  const left = [];
  for (const x of pending) {
    try {
      await rpcCall("claim_share", { p_token: x.token, p_kind: x.kind, p_ref: x.ref });
    } catch (e) {
      if (!/valid/i.test(e.message)) left.push(x); // a network problem: try again later
    }
  }
  store.set("share:pending", left);
}
export const roomUrl = (code) => `${origin()}/join/${code}`;

// ---------- Privacy-conscious counters (no ids, no personal data) ----------

/** Count an event: open, start or finish, from a shared link or an official course. */
export function track(type, src, id = src) {
  const key = `ev:${type}:${id}`;
  if (sessionStorage.getItem(key)) return; // once per tab
  sessionStorage.setItem(key, "1");
  try {
    navigator.sendBeacon?.("/api/event", JSON.stringify({ type, src }));
  } catch {}
}
/** Remember that a game came from a shared link, so its start and finish can be counted. */
export const markShared = (code, src) => store.set("via:" + code, src);
export const sharedSource = (code) => store.get("via:" + code, null);

// ---------- The share sheet ----------

/**
 * Share something: a title, a short message, a link and optionally a card
 * (a spec for drawCard). Native sharing where the device has it; copy the
 * link, copy the text or save the image everywhere.
 */
// group: { kind, ref } offers "Share with a group" (signed-in players): the server attaches the player's verified result.
export async function shareSheet({ title, text, url, card = null, file = "6-to-the-pin.png", note = "Shows your score, never your route.", group = null }) {
  url = withRef(url); // signed-in players' links carry their referral code
  const full = url ? `${text}\n${url}` : text;
  modal(`<div class="share-sheet">
    <h2>${esc(title)}</h2>
    ${card ? `<div class="share-preview" id="share-preview"><span class="spinner" aria-hidden="true"></span></div>` : ""}
    <div class="share-actions">
      ${navigator.share ? `<button class="primary block big" id="sh-native">${icon("share-2")}Share</button>` : ""}
      <div class="row">
        ${url ? `<button class="grow" id="sh-link">${icon("link")}Copy link</button>` : ""}
        <button class="grow" id="sh-text">${icon("copy")}Copy text</button>
      </div>
      ${card ? `<button class="block ghost" id="sh-image" disabled>${icon("download")}Save image</button>` : ""}
      ${group ? `<button class="block" id="sh-group">${icon("users")}Share with a group</button>` : ""}
    </div>
    ${note ? `<p class="small muted center">${esc(note)}</p>` : ""}
    <button class="ghost block" data-close>Close</button>
  </div>`, "sheet");
  let blob = null;
  const ready = card
    ? drawCard(card)
        .then(async (canvas) => {
          blob = await new Promise((r) => canvas.toBlob(r, "image/png"));
          const prev = $("#share-preview");
          if (prev) prev.innerHTML = `<img src="${canvas.toDataURL("image/jpeg", 0.85)}" alt="Preview of the image you will share">`;
          const b = $("#sh-image");
          if (b) b.disabled = false;
        })
        .catch(() => {
          const prev = $("#share-preview");
          if (prev) prev.remove();
        })
    : Promise.resolve();
  $("#sh-group")?.addEventListener("click", () => import("./groups.js").then((m) => m.shareToGroup(group.kind, group.ref)));
  $("#sh-native")?.addEventListener("click", async () => {
    await ready;
    const data = { title, text, url };
    const files = blob ? [new File([blob], file, { type: "image/png" })] : null;
    try {
      if (files && navigator.canShare?.({ files })) await navigator.share({ files, text: full, title });
      else await navigator.share(data);
      modal(null);
    } catch (e) {
      if (e?.name !== "AbortError") copy(full, "Copied: paste it to your friends");
    }
  });
  $("#sh-link")?.addEventListener("click", () => copy(url, "Link copied"));
  $("#sh-text")?.addEventListener("click", () => copy(full, "Copied: paste it to your friends"));
  $("#sh-image")?.addEventListener("click", () => {
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = file;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast("Image saved");
  });
}

async function copy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done, "good");
  } catch {
    // Clipboard blocked: show the text so it can be copied by hand.
    modal(`<h2>Copy this</h2><textarea class="copy-box" readonly rows="6">${esc(text)}</textarea><button class="block" data-close>Done</button>`);
    $(".copy-box")?.select();
  }
}

/** A row of share buttons for a result screen: Share result and Challenge a friend. */
// Two equal buttons with two-line labels ("Challenge a / Friend", "Share / Result").
const twoLines = (a, b) => `<span class="two-line"><span>${esc(a)}</span> <span>${esc(b)}</span></span>`;
export const shareButtons = (resultAct = "shareResult", challengeAct = "challengeFriend", resultLabel = "Share result") => {
  const [verb, ...rest] = resultLabel.split(" ");
  const what = rest.join(" ");
  return `<div class="share-row">
    <button class="primary" data-act="${challengeAct}" aria-label="Challenge a friend">${icon("swords")}${twoLines("Challenge a", "Friend")}</button>
    <button data-act="${resultAct}" aria-label="${esc(resultLabel)}">${icon("share-2")}${twoLines(verb, what.charAt(0).toUpperCase() + what.slice(1))}</button>
  </div>`;
};

// ---------- Drawing ----------

const images = new Map();
function loadImage(src) {
  if (!images.has(src))
    images.set(
      src,
      new Promise((res) => {
        const img = new Image();
        img.decoding = "async";
        img.onload = () => res(img);
        img.onerror = () => res(null); // a missing image falls back to initials
        img.src = src;
      }),
    );
  return images.get(src);
}

function iconImage(name, color) {
  const inner = ICONS[name] ?? ICONS.star;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  return loadImage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

function text(g, s, x, y, { size = 40, weight = 500, color = C.white, align = "center", max = 0, spacing = 0 } = {}) {
  g.font = `${weight} ${size}px ${FONT}`;
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = "alphabetic";
  if ("letterSpacing" in g) g.letterSpacing = `${spacing}px`;
  let str = String(s);
  if (max) while (g.measureText(str).width > max && str.length > 3) str = str.slice(0, -2).trimEnd() + "…";
  g.fillText(str, x, y);
  if ("letterSpacing" in g) g.letterSpacing = "0px";
}

async function actorDisc(g, name, cx, cy, r, ring) {
  const p = actorPhoto(name);
  const img = p ? await loadImage(`/img/actors/${p.file}`) : null;
  g.save();
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.closePath();
  if (img) {
    g.clip();
    g.drawImage(img, cx - r, cy - r, r * 2, r * 2);
  } else {
    g.fillStyle = C.surface2;
    g.fill();
    text(g, initials(name), cx, cy + r * 0.24, { size: r * 0.7, weight: 600, color: ring });
  }
  g.restore();
  g.beginPath();
  g.arc(cx, cy, r + 5, 0, Math.PI * 2);
  g.lineWidth = 8;
  g.strokeStyle = ring;
  g.stroke();
  return p;
}

async function frame(g) {
  g.fillStyle = C.bg;
  g.fillRect(0, 0, W, H);
  const glow = g.createRadialGradient(W / 2, 260, 40, W / 2, 260, 900);
  glow.addColorStop(0, "rgba(204,177,122,0.16)");
  glow.addColorStop(1, "rgba(204,177,122,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);
  // Film-strip edges: the brand signature.
  g.fillStyle = "#0b100e";
  g.fillRect(0, 0, 34, H);
  g.fillRect(W - 34, 0, 34, H);
  g.fillStyle = "rgba(204,177,122,0.35)";
  for (let y = 18; y < H; y += 46) {
    roundRect(g, 9, y, 16, 22, 4);
    g.fill();
    roundRect(g, W - 25, y, 16, 22, 4);
    g.fill();
  }
  const word = await loadImage("/img/wordmark.webp");
  if (word) g.drawImage(word, (W - 420) / 2, 54, 420, Math.round((420 * word.height) / word.width));
}

function footer(g, cta, credits) {
  g.strokeStyle = C.line;
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(90, H - 200);
  g.lineTo(W - 90, H - 200);
  g.stroke();
  text(g, cta, W / 2, H - 138, { size: 42, weight: 600, color: C.gold, max: W - 180 });
  text(g, PROMO_URL.replace("https://", ""), W / 2, H - 86, { size: 32, weight: 500, color: C.text2 });
  if (credits.length) {
    const who = [...new Map(credits.map((p) => [p.photographer + p.licence, `${p.photographer} (${p.licence})`])).values()].join(", ");
    text(g, `Photos: ${who}, via Wikimedia Commons`, W / 2, H - 40, { size: 20, color: C.text3, max: W - 120 });
  }
}

function chip(g, label, cx, y, color = C.gold) {
  g.font = `600 30px ${FONT}`;
  const w = g.measureText(label).width + 56;
  roundRect(g, cx - w / 2, y - 40, w, 58, 29);
  g.fillStyle = "rgba(204,177,122,0.10)";
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = color;
  g.stroke();
  text(g, label, cx, y, { size: 30, weight: 600, color });
  return w;
}
function chips(g, labels, y) {
  if (!labels.length) return;
  g.font = `600 30px ${FONT}`;
  const widths = labels.map((l) => g.measureText(l.text).width + 56);
  const total = widths.reduce((a, b) => a + b, 0) + 20 * (labels.length - 1);
  let x = W / 2 - total / 2;
  labels.forEach((l, i) => {
    chip(g, l.text, x + widths[i] / 2, y, l.color ?? C.gold);
    x += widths[i] + 20;
  });
}

const tierColor = (strokes, par, completed) =>
  !completed ? C.red : strokes - par < 0 || strokes === 1 ? C.gold : strokes === par ? C.mint : C.text2;

/**
 * Draw a card. kinds:
 *  - matchup: { eyebrow, start, target, par, strokes, completed, chips[], cta, squares }
 *  - scorecard: { eyebrow, title, player, holes:[{par, strokes}], total, par, headline, chips[], cta }
 *  - badge: { eyebrow, title, subtitle, icon, chips[], cta }
 *  - week: { eyebrow, title, days:[{n, strokes, par, completed}|null], chips[], cta }
 */
export async function drawCard(spec) {
  await document.fonts?.load(`600 40px ${FONT}`).catch(() => {});
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext("2d");
  await frame(g);
  text(g, spec.eyebrow ?? "", W / 2, 196, { size: 32, weight: 600, color: C.gold, spacing: 4, max: W - 160 });
  const credits = [];
  if (spec.kind === "matchup") await drawMatchup(g, spec, credits);
  else if (spec.kind === "scorecard") drawScorecard(g, spec);
  else if (spec.kind === "week") drawWeek(g, spec);
  else await drawBadge(g, spec);
  footer(g, spec.cta ?? "Can you beat it?", credits);
  return canvas;
}

async function drawMatchup(g, s, credits) {
  const y = 390;
  // Dashed link between the two actors, with the par in the middle.
  g.setLineDash([14, 14]);
  g.strokeStyle = C.gold;
  g.lineWidth = 4;
  g.beginPath();
  g.moveTo(370, y);
  g.lineTo(710, y);
  g.stroke();
  g.setLineDash([]);
  if (s.par) chip(g, `Par ${s.par}`, W / 2, y + 12);
  // `hidden` ({ start, target } initials): actors not yet revealed, drawn as initials and dashes.
  for (const [name, cx, ring, label, ini] of [
    [s.start, 240, C.mint, "START", s.hidden?.start],
    [s.target, 840, C.gold, "TARGET", s.hidden?.target],
  ]) {
    const p = await actorDisc(g, ini ? ini.split("").join(" ") : name, cx, y, 120, ring);
    if (p) credits.push(p);
    text(g, label, cx, y + 182, { size: 24, weight: 600, color: C.text3, spacing: 3 });
    text(g, ini ? "— — — —" : name, cx, y + 226, { size: 38, weight: 600, max: 380, ...(ini ? { color: C.text3 } : {}) });
  }
  if (s.strokes == null) {
    // A challenge, not a result: no score yet.
    text(g, s.headline ?? "Can you link them?", W / 2, 820, { size: 64, weight: 600, max: W - 160 });
    if (s.sub) text(g, s.sub, W / 2, 890, { size: 36, color: C.text2, max: W - 160 });
  } else {
    const color = tierColor(s.strokes, s.par, s.completed);
    text(g, String(s.strokes), W / 2, 840, { size: 190, weight: 600, color });
    text(g, s.strokes === 1 ? "stroke" : "strokes", W / 2, 888, { size: 32, color: C.text3 });
    const name = s.completed ? scoreName(s.strokes, s.par) : "Didn't finish";
    text(g, s.completed ? `${name} · ${toPar(s.strokes - s.par)}` : name, W / 2, 960, { size: 52, weight: 600, color, max: W - 160 });
  }
  if (s.squares) drawSquares(g, s, 1010);
  chips(g, s.chips ?? [], s.squares ? 1118 : 1080);
}

function drawSquares(g, s, y) {
  const n = s.completed ? Math.max(s.strokes, s.par) : s.par;
  const size = 44;
  const gap = 12;
  let x = W / 2 - (n * size + (n - 1) * gap) / 2;
  for (let i = 0; i < n; i++) {
    const col = !s.completed ? C.red : i < Math.min(s.strokes, s.par) ? C.mint : i >= s.par ? C.red : C.surface2;
    roundRect(g, x, y, size, size, 8);
    g.fillStyle = col;
    g.fill();
    x += size + gap;
  }
}

function drawScorecard(g, s) {
  text(g, s.title ?? "", W / 2, 268, { size: 58, weight: 600, max: W - 160 });
  if (s.player) text(g, s.player, W / 2, 322, { size: 34, color: C.text2, max: W - 160 });
  const color = s.toPar < 0 ? C.gold : s.toPar === 0 ? C.mint : C.text2;
  text(g, s.headline ?? `${s.total}`, W / 2, 470, { size: s.headline ? 70 : 150, weight: 600, color: s.headline ? C.gold : color, max: W - 160 });
  text(g, s.subline ?? `${toPar(s.toPar)} · par ${s.par}`, W / 2, 540, { size: 42, weight: 600, color: s.headline ? C.text2 : color, max: W - 160 });
  // The card itself, in the same paper style as the in-game scorecard.
  const rows = s.holes.length > 9 ? [s.holes.slice(0, 9), s.holes.slice(9)] : [s.holes];
  const top = 600;
  const rowH = 64;
  const blockH = rowH * 3 + 18;
  roundRect(g, 80, top, W - 160, rows.length * blockH + 24, 24);
  g.fillStyle = C.paper;
  g.fill();
  const colW = (W - 160 - 150) / 9;
  rows.forEach((holes, ri) => {
    const y0 = top + 24 + ri * blockH;
    text(g, "Hole", 120, y0 + 40, { size: 26, weight: 600, color: C.ink, align: "left" });
    text(g, "Par", 120, y0 + 40 + rowH, { size: 26, color: C.ink, align: "left" });
    text(g, "Score", 120, y0 + 40 + rowH * 2, { size: 26, weight: 600, color: C.ink, align: "left" });
    holes.forEach((h, i) => {
      const cx = 230 + colW * i + colW / 2;
      text(g, String(ri * 9 + i + 1), cx, y0 + 40, { size: 26, weight: 600, color: "#6b6558" });
      text(g, String(h.par), cx, y0 + 40 + rowH, { size: 28, color: C.ink });
      mark(g, h.strokes, h.par, cx, y0 + 28 + rowH * 2);
    });
  });
  chips(g, s.chips ?? [], top + rows.length * blockH + 110);
}

/** Golf marks: circles under par, squares over, as on a real card. */
function mark(g, n, par, cx, cy) {
  if (n == null) return text(g, "–", cx, cy + 10, { size: 30, color: "#6b6558" });
  const d = n - par;
  g.lineWidth = 3;
  if (d < 0 || n === 1) {
    g.strokeStyle = C.cardRed;
    g.beginPath();
    g.arc(cx, cy, 24, 0, Math.PI * 2);
    g.stroke();
    if (d <= -2 || n === 1) {
      g.beginPath();
      g.arc(cx, cy, 31, 0, Math.PI * 2);
      g.stroke();
    }
  } else if (d > 0) {
    g.strokeStyle = C.cardBlue;
    g.strokeRect(cx - 24, cy - 24, 48, 48);
    if (d > 1) g.strokeRect(cx - 31, cy - 31, 62, 62);
  }
  text(g, String(n), cx, cy + 11, { size: 30, weight: 600, color: d < 0 || n === 1 ? C.cardRed : d > 0 ? C.cardBlue : C.ink });
}

function drawWeek(g, s) {
  text(g, s.title ?? "", W / 2, 300, { size: 62, weight: 600, max: W - 160 });
  const size = 112;
  const gap = 16;
  let x = W / 2 - (7 * size + 6 * gap) / 2;
  for (const d of s.days) {
    roundRect(g, x, 400, size, size + 70, 18);
    g.fillStyle = C.surface;
    g.fill();
    if (d) {
      const col = d.result ? tierColor(d.result.strokes, d.result.par, d.result.completed) : C.text3;
      text(g, `#${d.n}`, x + size / 2, 446, { size: 24, color: C.text3 });
      text(g, d.result ? (d.result.completed ? String(d.result.strokes) : "✕") : "–", x + size / 2, 526, { size: 58, weight: 600, color: col });
      if (d.result?.completed) text(g, toPar(d.result.strokes - d.result.par), x + size / 2, 566, { size: 24, color: col });
    }
    x += size + gap;
  }
  if (s.lines) s.lines.forEach((l, i) => text(g, l, W / 2, 720 + i * 64, { size: 42, weight: i ? 500 : 600, color: i ? C.text2 : C.white, max: W - 160 }));
  chips(g, s.chips ?? [], 1050);
}

async function drawBadge(g, s) {
  g.beginPath();
  g.arc(W / 2, 470, 170, 0, Math.PI * 2);
  g.fillStyle = "rgba(204,177,122,0.12)";
  g.fill();
  g.lineWidth = 6;
  g.strokeStyle = C.gold;
  g.stroke();
  const img = await iconImage(s.icon ?? "trophy", C.goldHi);
  if (img) g.drawImage(img, W / 2 - 110, 360, 220, 220);
  text(g, s.title ?? "", W / 2, 780, { size: 76, weight: 600, max: W - 160 });
  if (s.subtitle) text(g, s.subtitle, W / 2, 850, { size: 40, color: C.text2, max: W - 160 });
  chips(g, s.chips ?? [], 980);
}
