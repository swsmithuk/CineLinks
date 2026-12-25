// Sharing for every mode, built on share.js: Quick Play challenges, Daily
// results, golf scorecards, achievement cards and the screens a shared link
// opens. Shared results never include routes or intermediate connections,
// and a score that came with a link is always shown as the sender's own
// (unverified), never as a record.
import { isTourCode } from "./tour.js";
import { $, api, esc, icon, matchup, meta, navigate, norm, scoreName, sfx, store, toast, toPar, topbar } from "./core.js";
import { signedIn } from "./account.js";
import { sendToFriend } from "./clubhouse.js";
import { messageScreen, saveSession } from "./conn.js";
import { challengeUrl, courseUrl, dailyUrl, markShared, shareSheet, track, PROMO_URL } from "./share.js";
import { achievements, currentStreak, getDaily, newAchievements, rank, shareText } from "./stats.js";

const app = $("#app");
const PARS = [4, 5, 6, 7];
const DIFFS = ["easy", "medium", "hard"];
const myName = () => store.get("profile", {}).nickname || store.get("name", "") || "";
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// ---------- Quick Play ----------

/** The challenge just played, as a replayable spec. */
function specOf(v) {
  const s = v.room.settings;
  return { start: v.current.start, target: v.current.target, par: v.current.par, difficulty: s.difficulty, timer: s.timer };
}
function mineOf(v) {
  const r = v.results[v.current.number]?.[v.you.id];
  if (!r) return null;
  return { strokes: r.override ?? r.strokes, completed: r.status === "completed" && r.resolution !== "rejected" };
}
/** Achievement chips from the server's checked result: PB and records, marked provisional where they are. */
function recordChips(v, n) {
  const m = v.records?.[n]?.mine;
  if (!m) return [];
  const prov = m.status !== "verified";
  const out = [];
  if (m.achievements?.record) out.push({ text: prov ? "Community record (provisional)" : "Community record" });
  else if (m.achievements?.matched) out.push({ text: prov ? "Record matched (provisional)" : "Record matched" });
  if (m.achievements?.personalBest) out.push({ text: "Personal best", color: "#79c6a0" });
  return out;
}

/** Share a Quick Play result: card, text and a link to the same challenge. */
export function shareQuickResult(v) {
  const spec = specOf(v);
  const mine = mineOf(v);
  if (!mine) return challengeFriend(v);
  const url = challengeUrl(spec, mine.completed ? { strokes: mine.strokes, name: myName() } : null);
  const line = mine.completed ? `${plural(mine.strokes, "stroke")} (par ${spec.par}): ${scoreName(mine.strokes, spec.par)}` : `Didn't finish (par ${spec.par})`;
  shareSheet({
    title: "Share your result",
    text: `6° to the pin: ${spec.start} to ${spec.target}\n${line}\nCan you beat it?`,
    url,
    card: { kind: "matchup", eyebrow: "QUICK PLAY", ...spec, ...mine, chips: recordChips(v, v.current.number), cta: "Can you beat it?" },
    group: signedIn() ? { kind: "quick", ref: `${spec.start}|${spec.target}|${spec.par}` } : null,
  });
}

/** Send the same challenge (same actors, par, difficulty and timer) to a friend, before or after playing. */
export function challengeFriend(v, spec = specOf(v), asLink = false) {
  // Signed in: send it to a friend, or share a link as before.
  if (signedIn() && !asLink) {
    const s = { s: spec.start, t: spec.target, p: spec.par, d: spec.difficulty, tm: spec.timer };
    return sendToFriend("quick", s, () => challengeFriend(v, spec, true));
  }
  const mine = v ? mineOf(v) : null;
  const score = mine?.completed ? { strokes: mine.strokes, name: myName() } : null;
  shareSheet({
    title: "Challenge a friend",
    text: score
      ? `I linked ${spec.start} to ${spec.target} in ${plural(score.strokes, "stroke")} on 6° to the pin. Par ${spec.par}. Can you beat me?`
      : `Can you link ${spec.start} to ${spec.target} on 6° to the pin? Par ${spec.par}.`,
    url: challengeUrl(spec, score),
    card: { kind: "matchup", eyebrow: "6° TO THE PIN CHALLENGE", ...spec, strokes: null, headline: "Can you link them?", sub: score ? `${score.name || "Your friend"} did it in ${plural(score.strokes, "stroke")}` : `Par ${spec.par}`, cta: "Accept the challenge" },
    note: "Your friend gets the same actors, par, difficulty and timer.",
  });
}

/** Read and check a challenge link. Returns the challenge, or an error message. */
export function parseChallenge(params) {
  const names = new Map(meta.actors.map((n) => [norm(n), n]));
  const start = names.get(norm(params.get("s")));
  const target = names.get(norm(params.get("t")));
  const par = Number(params.get("p"));
  if (!start || !target) return { error: "One of the actors in this link isn't in 6° to the pin." };
  if (start === target) return { error: "This link has the same actor twice." };
  if (!PARS.includes(par)) return { error: "This link has a par 6° to the pin doesn't use." };
  const difficulty = DIFFS.includes(params.get("d")) ? params.get("d") : "medium";
  const timer = meta.rules.timerOptions.includes(Number(params.get("tm"))) ? Number(params.get("tm")) : 0;
  const sc = Number(params.get("sc"));
  const from = Number.isInteger(sc) && sc >= 1 && sc <= 10 ? { strokes: sc, name: String(params.get("by") ?? "").slice(0, 24).trim() } : null;
  return { start, target, par, difficulty, timer, from };
}

/** /q: a challenge someone shared. Shows it first, then plays it as a solo Quick Play game. */
export function challengeScreen() {
  const params = new URLSearchParams(location.search);
  const c = meta.actors.length ? parseChallenge(params) : { error: "6° to the pin couldn't load its actor list. Check your connection and try again." };
  if (c.error)
    return messageScreen("This challenge link doesn't work", `${c.error} It may have been cut short when it was copied. Ask your friend to send it again, or play a new challenge.`, `<a class="btn primary block" href="/quick" data-link>${icon("dices")}Practice</a><a class="btn block ghost field" href="/" data-link>Back to home</a>`, "link");
  if (params.get("via")) track("open", "challenge");
  const timer = c.timer ? (c.timer >= 60 ? `${c.timer / 60} min timer` : `${c.timer} s timer`) : "No timer";
  app.innerHTML = `<section class="screen challenge-invite">
    ${topbar({ center: '<span class="tb-title">Challenge</span>' })}
    <h2 class="center">${c.from ? `${esc(c.from.name || "A friend")} challenges you` : "You've been challenged"}</h2>
    ${matchup(c.start, c.target, c.par)}
    ${c.from ? `<div class="card center vs-score"><p class="eyebrow">Score to beat</p><p class="big-score">${c.from.strokes}</p><p class="small muted">${esc(c.from.name || "Your friend")}'s own score, shared with the link (not verified)</p></div>` : ""}
    <p class="center small muted">${esc(c.difficulty[0].toUpperCase() + c.difficulty.slice(1))} · Par ${c.par} · ${timer}</p>
    <div class="cta-bar">
      <button class="primary block big" id="ch-play">${icon("play")}Play this challenge</button>
      <button class="block ghost field" id="ch-share">${icon("share-2")}Pass it on</button>
    </div>
  </section>`;
  $("#ch-share").addEventListener("click", () => challengeFriend(null, c));
  $("#ch-play").addEventListener("click", (e) => startChallenge(e.currentTarget, c, params.get("via") ? "challenge" : null));
}

/** Start a solo Quick Play game on a fixed first challenge. */
export async function startChallenge(btn, c, source = null) {
  if (btn) btn.disabled = true;
  try {
    const r = await api("/api/rooms", { name: store.get("name", "") || "You", solo: true, settings: { mode: "quick", difficulty: c.difficulty, timer: c.timer } });
    saveSession(r.code, r);
    store.set("first:" + r.code, { kind: "custom", start: c.start, target: c.target, par: c.par });
    if (c.from) store.set("vs:" + r.code, c.from);
    if (source) {
      markShared(r.code, source);
      track("start", source);
    }
    navigate(`/room/${r.code}`);
  } catch (err) {
    toast(err.message, "error");
    if (btn) btn.disabled = false;
  }
}

/** The first challenge a solo room should start with (a shared one), used once. */
export function takeFirstChallenge(code) {
  const c = store.get("first:" + code, null);
  if (c) store.del("first:" + code);
  return c;
}
/** The sender's score for a challenge that came from a link (theirs, unverified). */
export function versusLine(v) {
  const from = store.get("vs:" + v.room.code, null);
  if (!from || v.current?.number !== 1) return "";
  const mine = mineOf(v);
  const who = esc(from.name || "Your friend");
  const verdict = !mine?.completed ? "" : mine.strokes < from.strokes ? " · You win!" : mine.strokes === from.strokes ? " · All square" : ` · ${who} wins this one`;
  return `<div class="card center vs-result"><p><b>${who}</b> scored ${plural(from.strokes, "stroke")} (their own score, not verified)${verdict}</p></div>`;
}

// ---------- Daily Challenge ----------

/** Share today's challenge before playing it: no score, just the actors. */
export function shareDailyChallenge(d) {
  shareSheet({
    title: `Share Daily #${d.number}`,
    // Today's actors stay secret until Play, so the invitation names neither.
    text: `6° to the pin Daily #${d.number}: two actors, par ${d.par}, revealed when you press Play. Can you beat par?`,
    url: dailyUrl(d.number),
    card: { kind: "matchup", eyebrow: `DAILY CHALLENGE #${d.number}`, start: "", target: "", hidden: d.initials, par: d.par, strokes: null, headline: "Today's challenge", sub: "Revealed when you press Play", cta: "Play today's Daily" },
  });
}

/** Share a Daily result: score, par, score to par and streak; never the route. */
export function shareDailyResult(n, d = null) {
  const r = getDaily().results[n];
  if (!r) return;
  const streak = currentStreak(n);
  const chips = [];
  if (streak > 1) chips.push({ text: `${streak}-day streak` });
  shareSheet({
    title: `Share Daily #${n}`,
    text: shareText(n, r, "").trim() + (streak > 1 ? `\n🔥 ${streak}-day streak` : ""),
    url: dailyUrl(n),
    card: d && { kind: "matchup", eyebrow: `DAILY CHALLENGE #${n}`, start: d.start, target: d.target, par: r.par, strokes: r.strokes, completed: r.completed, squares: true, chips, cta: "Can you beat it?" },
    group: signedIn() ? { kind: "daily", ref: n } : null,
  });
}

/** Streak milestones worth celebrating with a card. */
export const STREAK_MILESTONES = [3, 7, 14, 30, 50, 100, 200, 365];
export function shareStreak(streak, n) {
  shareSheet({
    title: `${streak}-day streak`,
    text: `🔥 ${streak} days in a row on the 6° to the pin Daily Challenge. Can you keep up?`,
    url: dailyUrl(n),
    card: { kind: "badge", eyebrow: "DAILY STREAK", icon: "flame", title: `${streak}-day streak`, subtitle: `Daily Challenge #${n}`, cta: "Join me on the Daily" },
  });
}

/** The last seven days of the Daily, with my scores. */
export function weekSummary(today) {
  const all = getDaily().results;
  const days = [];
  for (let n = today - 6; n <= today; n++) days.push(n >= 1 ? { n, result: all[n] ?? null } : null);
  const played = days.filter((d) => d?.result);
  const done = played.filter((d) => d.result.completed);
  const toParSum = done.reduce((a, d) => a + d.result.strokes - d.result.par, 0);
  return { days, played: played.length, done: done.length, toPar: toParSum };
}
export function shareWeek(today) {
  const w = weekSummary(today);
  const marks = w.days.map((d) => (!d ? "" : !d.result ? "⬛" : !d.result.completed ? "🟥" : d.result.strokes < d.result.par ? "🟨" : d.result.strokes === d.result.par ? "🟩" : "⬜")).join("");
  const line = `${w.played} of 7 played${w.done ? ` · ${toPar(w.toPar)} to par` : ""}`;
  shareSheet({
    title: "Share your week",
    text: `6° to the pin Daily, week to #${today}\n${marks}\n${line}`,
    url: dailyUrl(today),
    card: { kind: "week", eyebrow: `DAILY WEEK TO #${today}`, title: "My Daily week", days: w.days, lines: [line, `Current streak: ${currentStreak(today)} days`], cta: "Play the Daily with me" },
  });
}

// ---------- Golf ----------

/** Share a finished golf round as a scorecard (solo, stroke play, match play or multiplayer). */
export function shareScorecard(v) {
  const mine = v.leaderboard.find((r) => r.id === v.you.id);
  if (!mine) return;
  const course = v.room.course?.name ?? (v.room.totalHoles === 18 ? "18-hole round" : "9-hole round");
  const holes = v.holes.map((h, i) => ({ par: h.par, strokes: mine.holes[i] }));
  const match = v.match?.result;
  const chips = [];
  if (!v.room.solo && !match) chips.push({ text: mine.rank === 1 ? "Winner" : `Finished ${mine.rank} of ${v.leaderboard.length}` });
  const best = store.get("stats", {}).best?.[v.room.settings.mode];
  if (best && best.toPar === mine.toPar && best.strokes === mine.strokes) chips.push({ text: "Personal best round", color: "#79c6a0" });
  const name = myName();
  const headline = match ? (match.winner === v.you.id ? "Match won" : match.winner ? "Match lost" : "Match halved") : null;
  const url = v.room.course?.code ? courseUrl(v.room.course.code) : v.sharedAs ? courseUrl(v.sharedAs) : `${location.origin}/golf`;
  shareSheet({
    title: "Share your scorecard",
    group: signedIn() ? (v.room.course?.code ? { kind: "course", ref: v.room.course.code } : { kind: "room", ref: v.room.code }) : null,
    text: `6° to the pin: ${course}\n${match ? `${match.text}\n` : ""}${mine.strokes} strokes, ${toPar(mine.toPar)} (par ${mine.par})`,
    url,
    card: {
      kind: "scorecard",
      eyebrow: v.room.course ? (isTourCode(v.room.course.code) ? "THE 6° TOUR" : "COURSE CHALLENGE") : match ? "MATCH PLAY" : v.room.solo ? "GOLF ROUND" : "STROKE PLAY",
      title: course,
      player: name || null,
      holes,
      total: mine.strokes,
      par: mine.par,
      toPar: mine.toPar,
      headline,
      subline: headline ? `${match.text} · ${mine.strokes} strokes` : null,
      chips,
      cta: v.room.course || v.sharedAs ? "Play the same course" : "Play a round",
    },
  });
}

/** Challenge a friend to the identical course: its own link if it has one, else publish the round first. */
export function challengeCourse(v, publish) {
  const code = v.room.course?.code ?? v.sharedAs;
  if (!code) return publish();
  const mine = v.leaderboard.find((r) => r.id === v.you.id);
  const name = v.room.course?.name ?? "my course";
  shareSheet({
    title: "Challenge a friend",
    text: `I went round ${name} in ${mine?.strokes ?? "?"} strokes (${toPar(mine?.toPar ?? 0)}) on 6° to the pin. Same holes, same pars: can you beat it?`,
    url: courseUrl(code),
    note: "Same actors, pars and order. Friends can't see the actors until they play.",
  });
}

// ---------- Achievements ----------

export function shareAchievement(a) {
  const r = rank();
  shareSheet({
    title: "Share achievement",
    text: `🏆 ${a.name} on 6° to the pin: ${a.how}.`,
    url: PROMO_URL,
    card: { kind: "badge", eyebrow: "ACHIEVEMENT UNLOCKED", icon: a.icon, title: a.name, subtitle: a.how, chips: [{ text: r.name }], cta: "Play 6° to the pin" },
    note: a.provisional ? "Provisional: based on routes checked by players." : "",
  });
}

/** After a result: a small, dismissable notice for anything newly unlocked. */
export function checkUnlocks() {
  const fresh = newAchievements();
  if (!fresh.length) return;
  const a = fresh[0];
  document.querySelector(".unlock")?.remove();
  const el = document.createElement("div");
  el.className = "unlock";
  el.setAttribute("role", "status");
  el.innerHTML = `${icon(a.icon)}<span><small>Achievement unlocked${fresh.length > 1 ? ` (+${fresh.length - 1} more)` : ""}</small><b>${esc(a.name)}</b></span>
    <button class="small-btn" data-share>Share</button><button class="icon-btn" data-x aria-label="Dismiss">${icon("x")}</button>`;
  document.body.append(el);
  sfx("achievement");
  const close = () => el.remove();
  el.querySelector("[data-x]").addEventListener("click", close);
  el.querySelector("[data-share]").addEventListener("click", () => (close(), shareAchievement(a)));
  setTimeout(close, 7000);
}

export const achievementList = () =>
  `<ul class="badges">${achievements()
    .map(
      (a, i) =>
        // Tour trophies appear once earned (their progress is shown in the Tour).
        a.key.startsWith("tour_") && !a.got ? "" : `<li class="${a.got ? "got" : ""}">${icon(a.icon)}<b>${esc(a.name)}</b><small>${esc(a.how)}</small>${a.got ? `<button class="small-btn ghost" data-ach="${i}" aria-label="Share ${esc(a.name)}">${icon("share-2")}</button>` : ""}</li>`,
    )
    .join("")}</ul>`;
export function bindAchievementShares(root) {
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-ach]");
    if (b) shareAchievement(achievements()[Number(b.dataset.ach)]);
  });
}
