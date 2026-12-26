// Player progression on the client: level badges, the profile card, the 6° Handicap
// chart, the points history page and the after-round breakdown. Every number is
// calculated by the database (my_progress, my_points_history, my_round_points); the
// thresholds come from progression_rules(), so nothing here decides a result.
import { $, app, esc, icon, resClass, segmented, store, toPar, topbar } from "./core.js";
import { accountsEnabled, rpcCall, signedIn } from "./account.js";

// Fallback names only (used until the rules have loaded once); the database holds the real table.
const FALLBACK = ["The Extra", "Rookie Player", "Supporting Player", "Leading Player", "Club Star", "Tour Professional", "Box Office Star", "Tour Headliner", "Major Champion", "Screen Legend"];
let rulesP = null;
export function loadRules() {
  rulesP ??= rpcCall("progression_rules", {}, true).then((r) => (store.set("pp:rules", r), r)).catch(() => store.get("pp:rules", null));
  return rulesP;
}
export function levelName(n) {
  const r = store.get("pp:rules", null);
  if (!r) loadRules(); // fetched once; the fallback covers this first render
  return r?.levels?.find((l) => l.n === n)?.name ?? FALLBACK[n - 1] ?? "";
}

// ---------- Badges: mint (1–2), bronze (3–4), silver (5–7), champagne gold (8–10) ----------
const TIERS = [
  { at: 8, name: "gold", a: "#f6e7b0", b: "#c9a24a", ink: "#4a3510" },
  { at: 5, name: "silver", a: "#eef1f5", b: "#9aa4b1", ink: "#2c3440" },
  { at: 3, name: "bronze", a: "#f0c49a", b: "#a5652e", ink: "#3d2210" },
  { at: 1, name: "mint", a: "#c6f0dc", b: "#4fae86", ink: "#0d3320" },
];
/** The tier name for a level (mint, bronze, silver or gold), for colouring text beside a badge. */
export const levelTier = (level = 1) => TIERS.find((x) => level >= x.at).name;
let badgeId = 0;
/** An SVG badge: more ornaments as levels rise (laurels from 5, a star from 8, a crown at 10). */
export function levelBadge(level = 1, size = 40) {
  const t = TIERS.find((x) => level >= x.at);
  const id = `ppg${++badgeId}`;
  const laurel = level >= 5 ? `<g fill="none" stroke="${t.b}" stroke-width="2.4" stroke-linecap="round"><path d="M9 30c-3-6-2-13 3-18"/><path d="M39 30c3-6 2-13-3-18"/>
    <path d="M8 22l-4-1M9 16l-3-3M8 28l-4 1" /><path d="M40 22l4-1M39 16l3-3M40 28l4 1"/></g>` : "";
  const top = level >= 10 ? `<path d="M17 6l3 4 4-6 4 6 3-4 1 7H16z" fill="${t.b}" stroke="${t.ink}" stroke-width=".8"/>`
    : level >= 8 ? `<path d="M24 2l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4-2.9-2.8 4-.6z" fill="${t.b}" stroke="${t.ink}" stroke-width=".6"/>` : "";
  const n = level >= 5 ? 0 : level - t.at + 1; // pips: the step within mint or bronze
  const pips = Array.from({ length: n }, (_, i) => `<circle cx="${24 + (i - (n - 1) / 2) * 5}" cy="41" r="1.5" fill="${t.ink}"/>`).join("");
  return `<svg class="lv-badge lv-${t.name}" width="${size}" height="${size}" viewBox="0 0 48 48" role="img" aria-label="Level ${level}, ${esc(levelName(level))}">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${t.a}"/><stop offset="1" stop-color="${t.b}"/></linearGradient></defs>
    ${laurel}<path d="M24 8l13 5v11c0 8-6 13-13 16-7-3-13-8-13-16V13z" fill="url(#${id})" stroke="${t.ink}" stroke-width="1.2"/>
    <text x="24" y="29" text-anchor="middle" font-size="${level >= 10 ? 12 : 14}" font-weight="800" fill="${t.ink}" font-family="inherit">${level}</text>${pips}${top}</svg>`;
}

/** Golf convention: a handicap better than scratch is written with a plus sign ("+1.3"). */
export const hcpText = (v) => (v == null ? "–" : v < 0 ? `+${(-v).toFixed(1)}` : Number(v).toFixed(1));
/** Strokes a playing handicap gives: "12", "0" (scratch) or "+2" (a plus handicap gives strokes back). */
export const playingText = (n) => (n == null ? "–" : n < 0 ? `+${-n}` : String(n));
export const grossNetSwitch = (net) => `<div class="gn-switch">${segmented("score", ["gross", "net"], net ? "net" : "gross", (o) => (o === "gross" ? "Gross" : "Net"))}</div>`;
export const NET_EMPTY = "No net scores yet. A net score needs an established, active 6° Handicap when the round starts.";
export const NET_NOTE = "Net = gross strokes minus the playing handicap locked when the round started (the full handicap for 18 holes, half for 9). Gross decides the Champion, rankings and Tour points.";
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");
const dateText = (d) => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

// ---------- Profile card ----------
export async function progressCard(el) {
  if (!el || !accountsEnabled() || !signedIn()) return;
  let p;
  try {
    [p] = await Promise.all([rpcCall("my_progress"), loadRules()]);
  } catch {
    return el.isConnected && (el.innerHTML = "");
  }
  if (!el.isConnected) return;
  const h = p.handicap;
  const pct = p.next ? Math.min(100, Math.round(((p.pp - p.floor) / (p.next.pp - p.floor)) * 100)) : 100;
  const tile = (v, label, extra = "") => `<div class="stat"><b>${v}</b>${esc(label)}${extra}</div>`;
  const hcpTag = h.value == null ? `<small>${h.rounds} of ${h.needed} rounds</small>` : h.inactive ? "<small>Inactive</small>" : h.provisional ? "<small>Provisional</small>" : h.capped ? `<small>Maximum ${Number(h.max).toFixed(1)}</small>` : "";
  const trend = h.trend ? `<small class="hcp-trend ${h.trend < 0 ? "good" : "bad"}">${icon(h.trend < 0 ? "trending-down" : "trending-up")}${Math.abs(h.trend).toFixed(1)}</small>` : "";
  el.innerHTML = `<div class="card pp-card">
    <div class="pp-head">${levelBadge(p.level, 60)}<div class="grow"><span class="tiny muted">Level ${p.level}</span><h3>${esc(p.name)}</h3>
      <p class="small"><b>${p.pp.toLocaleString()}</b> Player Points</p></div></div>
    <div class="xp-bar pp-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span id="pp-fill"></span></div>
    <p class="small muted">${p.next ? `${(p.next.pp - p.pp).toLocaleString()} PP to Level ${p.next.level}, ${esc(p.next.name)}` : "Top level reached"} · ${p.week.earned} of ${p.week.cap} PP earned this week</p>
    ${p.form ? `<p class="notice small">${icon("info")} Your last three rounds averaged a stroke a hole over par, so rounds cost 5 PP until a better one.</p>` : ""}
    <div class="stats pp-stats">
      ${tile(h.value == null ? '<span class="hcp-none">Not yet established</span>' : hcpText(h.value), "6° Handicap", hcpTag + trend)}
      ${tile(h.best == null ? "–" : hcpText(h.best), "Best handicap")}
      ${tile(`${p.highest}`, "Highest level", `<small>${esc(p.highest_name)}</small>`)}
      ${tile(p.xp.toLocaleString(), "Lifetime XP")}
      ${tile(p.streak, "Daily streak", `<small>Best ${p.best_streak}</small>`)}
      ${tile(p.tour.points.toLocaleString(), "Tour points", `<small>${p.tour.wins} wins · ${p.tour.majors} Majors${p.tour.hcp_wins ? ` · ${p.tour.hcp_wins} Handicap ${p.tour.hcp_wins === 1 ? "win" : "wins"}` : ""}</small>`)}
    </div>
    ${h.history?.length > 1 ? `<h3 class="small-h">Handicap history</h3>${hcpChart(h.history)}` : ""}
    <div class="row"><a class="btn grow" href="/points" data-link>${icon("history")}Points history</a><a class="btn grow ghost" href="/points#how" data-link>${icon("circle-help")}How it works</a></div>
  </div>`;
  $("#pp-fill").style.width = pct + "%";
}

/** The handicap over time (lower is better); provisional values are hollow. */
export function hcpChart(hist) {
  const W = 320, H = 120, P = 22;
  const vals = hist.map((x) => Number(x.value));
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 2) (lo -= 1, hi += 1);
  const x = (i) => P + (i * (W - 2 * P)) / (hist.length - 1);
  const y = (v) => 10 + ((hi - v) * (H - 30)) / (hi - lo);
  const pts = hist.map((h, i) => [x(i), y(Number(h.value))]);
  return `<figure class="hcp-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="6° Handicap history, from ${hcpText(vals[0])} to ${hcpText(vals.at(-1))}">
    <line x1="${P}" x2="${W - P}" y1="${y(hi)}" y2="${y(hi)}" class="grid"/><line x1="${P}" x2="${W - P}" y1="${y(lo)}" y2="${y(lo)}" class="grid"/>
    <text x="2" y="${y(hi) + 4}" class="axis">${hcpText(hi)}</text><text x="2" y="${y(lo) + 4}" class="axis">${hcpText(lo)}</text>
    <polyline points="${pts.map((p) => p.join(",")).join(" ")}" class="line"/>
    ${pts.map(([a, b], i) => `<circle cx="${a}" cy="${b}" r="3" class="${hist[i].provisional ? "prov" : "dot"}"><title>${esc(dateText(hist[i].at))}: ${hcpText(vals[i])}</title></circle>`).join("")}
    <text x="${P}" y="${H - 4}" class="axis">${esc(dateText(hist[0].at))}</text><text x="${W - P}" y="${H - 4}" class="axis" text-anchor="end">${esc(dateText(hist.at(-1).at))}</text>
  </svg><figcaption class="tiny muted">Lower is better. Hollow points are provisional.</figcaption></figure>`;
}

// ---------- What each entry means ----------
const REASON = {
  daily: "Daily Challenge", weekly: "Weekly Challenge", official9: "Official 9-hole round", official18: "Official 18-hole round",
  event: "Tour event round", major: "Major round", friend: "Friend's challenge",
  at_par: "Finished at par", under_par: "Finished under par", under_per_hole: "A stroke a hole under par", ace: "Hole in one",
  personal_best: "Personal best", tour_win: "Tour event win", major_win: "Major win", all_majors: "All four Majors in a season",
  streak: "Daily streak", daily_low: "Daily Challenges missed", daily_mid: "Daily Challenges missed", missed_weekly: "Weekly Challenge missed",
  inactive: "No rounds in a week", poor_form: "Form adjustment",
  screen_test: "Daily Screen Test solved", screen_test_id: "Screen Test star named first time", screen_test_up: "Daily Screen Test: Expert solved too", screen_test_up4: "Daily Screen Test: Standard solved too",
  referral: "A friend joined with your link", referred: "Joined with a friend's link", group_milestone: "Group milestone",
};
function what(e) {
  if (e.reason === "group_milestone") return `Group milestone: ${e.ref} active members`;
  if (e.reason === "streak") return `${e.ref.split(":")[1]}-day Daily streak`;
  return REASON[e.reason] ?? e.reason;
}
function detail(e) {
  const g = e.game;
  if (g?.daily) return `Daily #${g.daily}`;
  if (g?.course) return `${g.course} · ${g.holes} holes`;
  if (e.reason.startsWith("tour") || e.reason.startsWith("major_")) return e.ref.split(":")[1];
  if (e.reason === "all_majors") return e.ref.split(":")[1];
  return "";
}
const amountHtml = (n, req) => `<b class="pp-amt ${n > 0 ? "plus" : n < 0 ? "minus" : ""}">${signed(n)}</b>${n !== req ? `<s class="tiny muted">${signed(req)}</s>` : ""}`;

// ---------- After a round ----------
const shown = new Map();
/** Fill #pp-round once the round is recorded: the PP it earned, item by item, and the level progress. */
export async function roundPoints(code, recorded) {
  if (!accountsEnabled() || !signedIn()) return;
  const paint = (r) => {
    const el = $("#pp-round");
    if (!el || !r?.found) return;
    const pct = r.next ? Math.min(100, Math.round(((r.pp - r.floor) / (r.next.pp - r.floor)) * 100)) : 100;
    const g = r.score;
    // A round with a locked playing handicap: gross (the official score) and net side by side.
    const gn = g?.net != null ? `<p class="small gn-line">Gross <b>${g.strokes}</b> (${toPar(g.strokes - g.par)}) · Net <b>${g.net}</b> (${toPar(g.net - g.par)}) · playing handicap ${playingText(g.hcp)}</p>` : "";
    el.innerHTML = `<div class="card pp-round">${gn}<div class="row between"><h3>${icon("award")}Player Points</h3>${r.items.length ? amountHtml(r.net, r.net) : ""}</div>
      ${r.items.length ? `<ul class="pp-items">${r.items.map((e) => `<li><span>${esc(what(e))}${e.note ? `<small class="muted">${esc(e.note)}</small>` : ""}</span>${amountHtml(e.amount, e.requested)}</li>`).join("")}</ul>`
        : `<p class="small muted">This round earns XP but no Player Points: practice rounds, repeats of a course you've already played and untimed rounds don't count.</p>`}
      <div class="pp-mini">${levelBadge(r.level, 34)}<div class="grow"><p class="small"><b>Level ${r.level} · ${esc(r.name)}</b> · ${r.pp.toLocaleString()} PP</p>
        <div class="xp-bar pp-bar"><span class="pp-round-fill"></span></div>
        <p class="tiny muted">${r.next ? `${(r.next.pp - r.pp).toLocaleString()} PP to Level ${r.next.level}` : "Top level reached"} · <a href="/points" data-link>Points history</a></p></div></div></div>`;
    el.querySelector(".pp-round-fill").style.width = pct + "%";
  };
  if (shown.has(code)) return paint(shown.get(code));
  shown.set(code, null);
  try {
    await recorded;
    const r = await rpcCall("my_round_points", { p_room: code });
    shown.set(code, r);
    paint(r);
  } catch {
    shown.delete(code);
  }
}

// ---------- Points history and the rules ----------
export async function pointsScreen() {
  app.innerHTML = `<section class="screen points">${topbar({ center: '<span class="tb-title">Player Points</span>' })}
    <div id="pp-list">${signedIn() ? '<p class="muted center">Loading…</p>' : `<div class="card nudge">${icon("award")}<span>Sign in to earn Player Points, climb the levels and get a 6° Handicap. <a href="/profile" data-link>Sign in or create an account</a></span></div>`}</div>
    <div id="how"></div></section>`;
  const rules = await loadRules();
  if (rules && $("#how")) $("#how").innerHTML = howItWorks(rules);
  if (location.hash === "#how") $("#how")?.scrollIntoView();
  if (!signedIn()) return;
  let rows, p;
  try {
    [rows, p] = await Promise.all([rpcCall("my_points_history", { p_limit: 50 }), rpcCall("my_progress")]);
  } catch {
    return $("#pp-list") && ($("#pp-list").innerHTML = `<p class="notice">Your points history couldn't be loaded. Please try again.</p>`);
  }
  const el = $("#pp-list");
  if (!el) return;
  const row = (e) => `<li><span class="grow"><b>${esc(what(e))}</b><small class="muted">${esc(dateText(e.at))}${detail(e) ? ` · ${esc(detail(e))}` : ""}${e.note ? ` · ${esc(e.note)}` : ""}</small></span>
    <span class="pp-right">${amountHtml(e.amount, e.requested)}<small class="muted">${e.balance.toLocaleString()}</small></span></li>`;
  el.innerHTML = `<div class="card pp-summary">${levelBadge(p.level, 48)}<div class="grow"><b>Level ${p.level} · ${esc(p.name)}</b>
      <p class="small">${p.pp.toLocaleString()} PP${p.next ? ` · ${(p.next.pp - p.pp).toLocaleString()} to Level ${p.next.level}` : ""}</p></div></div>
    <div class="card"><div class="row between"><h3>History</h3><span class="tiny muted">Change · balance</span></div>
    ${rows.length ? `<ul class="pp-history">${rows.map(row).join("")}</ul>${rows.length === 50 ? `<button class="block ghost" id="pp-more">Show older</button>` : ""}` : `<p class="muted small">No Player Points yet. Play the Daily Challenge, the Weekly or an official course to start.</p>`}</div>`;
  let last = rows.at(-1)?.id;
  el.onclick = async (ev) => {
    if (!ev.target.closest("#pp-more")) return;
    const more = await rpcCall("my_points_history", { p_limit: 50, p_before: last }).catch(() => []);
    $(".pp-history").insertAdjacentHTML("beforeend", more.map(row).join(""));
    last = more.at(-1)?.id ?? last;
    if (more.length < 50) $("#pp-more")?.remove();
  };
}

function howItWorks(r) {
  const P = r.participation, X = r.performance, L = r.loyalty, D = r.deductions, F = r.poor_form, H = r.handicap;
  const li = (a, b) => `<li><span>${a}</span><b>${b}</b></li>`;
  return `<div class="card how-pp"><h3>How progression works</h3>
    <p class="small">You have four separate measures. <b>Lifetime XP</b> only ever grows. <b>Player Points (PP)</b> set your level and can go up or down with how regularly and how well you play. The <b>6° Handicap</b> measures your ability. <b>Tour points</b> rank The 6° Tour season. Trophies, records and your highest level are kept for good.</p>
    <h4>Levels</h4><ul class="pp-levels">${r.levels.map((l) => `<li>${levelBadge(l.n, 28)}<span class="grow">${l.n}. ${esc(l.name)}</span><b>${l.pp.toLocaleString()} PP</b></li>`).join("")}</ul>
    <h4>Taking part</h4><ul class="pp-rules">${li("Daily Challenge", `+${P.daily}`)}${li("Weekly Challenge", `+${P.weekly}`)}${li("Official course, 9 holes (timed)", `+${P.official9}`)}${li("Official course, 18 holes (timed)", `+${P.official18}`)}${li("Tour championship round", `+${P.event}`)}${li("Major round", `+${P.major}`)}${li("A friend's challenge", `+${P.friend}`)}</ul>
    <p class="tiny muted">Once per challenge, course version and length: your first eligible round counts. Practice, untimed and repeat rounds earn XP but no PP. A round earns one participation award only.</p>
    <h4>Playing well</h4><ul class="pp-rules">${li("Finish at par", `+${X.at_par}`)}${li("Finish under par", `+${X.under_par}`)}${li("A stroke a hole under par, on average (9 or more holes)", `+${X.under_per_hole}`)}${li("Each hole in one", `+${X.ace}`)}${li("A new personal best on an official course", `+${X.personal_best}`)}${li("Win a Tour championship (once results are final)", `+${X.tour_win}`)}${li("Win a Major (instead of the championship bonus)", `+${X.major_win}`)}</ul>
    <p class="tiny muted">Only the best par bonus applies. You can earn up to ${r.weekly_cap} PP a week from rounds and bonuses; loyalty bonuses don't count towards the limit.</p>
    <h4>Friends and groups</h4><ul class="pp-rules">${li("A friend joins with your referral link and verifies their email (up to four a week)", "+25")}${li("Joining with a friend's referral link", "+10")}${li("A group you created reaches 3 active members", "+25")}${li("…5 active members", "+25")}${li("…10 active members", "+50")}</ul>
    <p class="tiny muted">Referrals count only for genuinely new accounts. Active members are verified accounts that have played a game since joining; each group milestone is awarded once per creator, across all your groups. Creating a group earns nothing by itself. These count towards the weekly limit.</p>
    <h4>Loyalty</h4><ul class="pp-rules">${Object.entries(L.streaks).map(([d, n]) => li(`${d}-day Daily streak`, `+${n.toLocaleString()}`)).join("")}${li("Play all four Majors in a season", `+${L.all_majors}`)}</ul>
    <h4>Weekly adjustments</h4><ul class="pp-rules">${li(`Daily Challenges: ${D.daily_full} or more of 7`, "0")}${li(`Daily Challenges: ${D.daily_mid} to ${D.daily_full - 1}`, signed(D.daily_mid_pp))}${li(`Daily Challenges: fewer than ${D.daily_mid}`, signed(D.daily_low_pp))}${li("Weekly Challenge missed", signed(D.missed_weekly))}${li("A week with no rounds at all", D.inactive.map(signed).join(", then "))}</ul>
    <p class="tiny muted">Checked when each week ends (Monday, 00:00 UTC). A week with no rounds replaces the other adjustments, rising for consecutive weeks. New players have ${D.grace_days} days' grace. After ${F.rounds} rounds in a row averaging a stroke a hole over par, rounds cost ${-F.pp} PP instead of earning participation until a better round. PP never fall below zero; if your total drops under a level's threshold, you move down a level.</p>
    <h4>The 6° Handicap</h4>
    <p class="small">Your average score against par over your best ${H.best} of your latest ${H.window} eligible rounds: verified, timed 9 or 18-hole rounds, your first result on each course version and length, including penalty and timeout strokes. 9-hole scores count double, as an 18-hole equivalent. It appears as provisional after ${H.provisional_min} rounds (using your best ${Math.round(H.provisional_share * 100)}%) until you have ${H.window}. A handicap better than scratch shows a plus sign, as in golf (+1.3). It's marked inactive after ${H.inactive_days} days without an eligible round, and keeps its last value. The maximum is ${Number(H.max ?? 28).toFixed(1)}: higher averages count as ${Number(H.max ?? 28).toFixed(1)}. Until you have ${H.provisional_min} eligible rounds it shows as "Not yet established".</p>
    <h4>Gross and net scores</h4>
    <p class="small"><b>Gross</b> is the strokes you actually took. It decides every Champion, ranking and Tour points. <b>Net</b> is gross minus your playing handicap: your full 6° Handicap for 18 holes (at most ${H.max_playing_18 ?? 28} strokes) or half of it for 9 (at most ${H.max_playing_9 ?? 14}), rounded to the nearest stroke. A handicap of 12.4 gives 12 strokes over 18 holes and 6 over 9; a plus handicap of +2 adds 2 strokes. Your handicap is locked when each round starts.</p>
    <p class="small">Official courses and The 6° Tour have Gross and Net leaderboards. Net places need an established (${H.window}-round), active handicap. At each Tour championship the best gross score is the <b>Champion</b> and the best net score is the <b>Handicap Winner</b>, a permanent honour on your profile. Games with friends, groups and leagues can be set up with or without handicaps. Daily and Weekly Challenges are always gross, and equal scores are split by the faster verified playing time.</p>
  </div>`;
}

// ---------- Net results of a live round with friends played with handicaps ----------
const netShown = new Map();
export async function netRound(code, recorded) {
  if (!accountsEnabled() || !signedIn()) return;
  const paint = (rows) => {
    const el = $("#net-round");
    if (!el || !rows?.length) return;
    let n = 0, prev = null;
    const li = rows.map((r, i) => {
      if (r.net != null) {
        const k = `${r.completed}|${r.net}|${r.secs}`;
        if (k !== prev) (n = i + 1), (prev = k);
      }
      const name = esc(r.display_name || r.username);
      const score = r.net != null
        ? `<b class="${resClass(r.net, r.par, r.completed)}">${toPar(r.net - r.par)}</b><small>Net ${r.net} · Gross ${r.strokes} · Hcp ${playingText(r.hcp)}</small>`
        : `<b class="${resClass(r.strokes, r.par, r.completed)}">${toPar(r.strokes - r.par)}</b><small>Gross ${r.strokes} · no handicap</small>`;
      return `<li class="${r.me ? "me" : ""}"><span class="lb-rank">${r.net != null ? n : "–"}</span><a class="lb-who" href="/u/${esc(r.username)}" data-link><span class="pl-av sm">${icon(r.avatar || "clapperboard")}</span>
        <span class="grow"><b>${name}${r.me ? " (you)" : ""}</b></span></a><span class="lb-score">${score}</span></li>`;
    });
    el.innerHTML = `<div class="card net-card"><h3>${icon("award")}Net results</h3><ol class="lb">${li.join("")}</ol>
      <p class="tiny muted">${esc(NET_NOTE)} Players appear as their rounds are saved; net places need an established, active 6° Handicap.</p></div>`;
  };
  if (netShown.has(code)) return paint(netShown.get(code));
  netShown.set(code, null);
  try {
    await recorded;
    // Friends' rounds are saved from their own devices: look again a few times.
    for (const wait of [0, 4000, 10000, 20000]) {
      await new Promise((r) => setTimeout(r, wait));
      if (!$("#net-round")) return;
      const rows = await rpcCall("room_net", { p_room: code });
      netShown.set(code, rows);
      paint(rows);
    }
  } catch {
    netShown.delete(code);
  }
}
