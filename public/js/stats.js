// Personal statistics and the Daily Challenge record, kept on this device
// only (no accounts). Each hole, round and daily result is counted once.
import { scoreName, store, toPar } from "./core.js";

const blank = () => ({
  holes: 0,
  completed: 0,
  strokes: 0, // strokes on completed holes, for the average
  aces: 0,
  condors: 0,
  albatrosses: 0,
  eagles: 0,
  birdies: 0,
  pars: 0,
  bogeys: 0,
  worse: 0,
  incomplete: 0,
  rounds: 0,
  best: {}, // best completed golf round by mode: { strokes, toPar, par }
  games: 0, // multiplayer games finished
  wins: 0,
});

export const getStats = () => ({ ...blank(), ...store.get("stats", {}) });
const saveStats = (s) => store.set("stats", s);

/** Remember which results were already counted (bounded list). */
function once(key) {
  const seen = store.get("stats:seen", []);
  if (seen.includes(key)) return false;
  seen.push(key);
  store.set("stats:seen", seen.slice(-400));
  return true;
}

/** Count my result on a hole that has just been revealed. */
export function recordHole(v) {
  const n = v.current?.number;
  const r = v.results[n]?.[v.you.id];
  if (!r || !once(`h:${v.room.code}:${v.room.round}:${n}`)) return;
  const s = getStats();
  const strokes = r.override ?? r.strokes;
  const par = v.current.par;
  const completed = r.status === "completed" && r.resolution !== "rejected";
  s.holes++;
  if (!completed) s.incomplete++;
  else {
    s.completed++;
    s.strokes += strokes;
    const d = strokes - par;
    if (strokes === 1) s.aces++;
    else if (d <= -4) s.condors++;
    else if (d === -3) s.albatrosses++;
    else if (d === -2) s.eagles++;
    else if (d === -1) s.birdies++;
    else if (d === 0) s.pars++;
    else if (d === 1) s.bogeys++;
    else s.worse++;
  }
  saveStats(s);
}

/** Count a finished round or session. */
export function recordFinish(v) {
  if (!once(`f:${v.room.code}:${v.room.round}`)) return;
  const s = getStats();
  const mine = v.leaderboard.find((r) => r.id === v.you.id);
  const mode = v.room.settings.mode;
  if (mode !== "quick" && mine && mine.holes.every((h) => h !== null)) {
    s.rounds++;
    const prev = s.best[mode];
    if (!prev || mine.toPar < prev.toPar) s.best[mode] = { strokes: mine.strokes, toPar: mine.toPar, par: mine.par };
  }
  if (!v.room.solo && mine) {
    s.games++;
    // Match play is won on holes, not total strokes.
    if (v.match?.result ? v.match.result.winner === v.you.id : mine.rank === 1) s.wins++;
  }
  saveStats(s);
}

// ---------- Daily Challenge ----------
export const getDaily = () => ({ results: {}, streak: 0, maxStreak: 0, last: 0, ...store.get("daily", {}) });

/** Save today's result (only the first attempt counts) and update the streak. */
export function recordDaily(number, result) {
  const d = getDaily();
  if (d.results[number]) return d;
  d.results[number] = result;
  d.streak = d.last === number - 1 ? d.streak + 1 : 1;
  d.last = number;
  d.maxStreak = Math.max(d.maxStreak, d.streak);
  // Keep the last 120 days.
  const keys = Object.keys(d.results).map(Number).sort((a, b) => b - a);
  for (const k of keys.slice(120)) delete d.results[k];
  store.set("daily", d);
  return d;
}

/** Current streak, which lapses if yesterday's challenge was missed. */
export function currentStreak(today) {
  const d = getDaily();
  return d.last >= today - 1 ? d.streak : 0;
}

/** Text to share a daily result, without giving the route away. */
export function shareText(number, r, url) {
  const lines = [`CineLinks — Daily Challenge #${number}`];
  if (r.completed) {
    const green = "🟩".repeat(Math.min(r.strokes, r.par));
    const extra = r.strokes > r.par ? "🟥".repeat(r.strokes - r.par) : "⬜".repeat(r.par - r.strokes);
    lines.push(green + extra);
    lines.push(`${r.strokes} stroke${r.strokes === 1 ? "" : "s"} | Par ${r.par}`);
    lines.push(`${scoreName(r.strokes, r.par)} | ${toPar(r.strokes - r.par)}`);
  } else {
    lines.push("🟥".repeat(r.par));
    lines.push(`Didn't finish | Par ${r.par}`);
  }
  lines.push(url);
  return lines.join("\n");
}

// ---------- Achievements (derived from the numbers above) ----------
export function achievements() {
  const s = getStats();
  const d = getDaily();
  const list = [
    ["clapperboard", "First links", "Finish a hole", s.completed >= 1],
    ["bird", "Birdie", "One under par", s.birdies + s.eagles + s.albatrosses + s.condors + s.aces >= 1],
    ["feather", "Eagle eye", "Two under par", s.eagles + s.albatrosses + s.condors >= 1],
    ["star", "Albatross", "Three under par", s.albatrosses + s.condors >= 1],
    ["target", "Hole in one", "Reach the target with one movie", s.aces >= 1],
    ["flag", "Full round", "Finish a 9 or 18-hole round", s.rounds >= 1],
    ["trophy", "Champion", "Win a multiplayer game", s.wins >= 1],
    ["flame", "On a roll", "3-day Daily streak", d.maxStreak >= 3],
    ["calendar-days", "Regular", "7-day Daily streak", d.maxStreak >= 7],
  ];
  return list.map(([icon, name, how, got]) => ({ icon, name, how, got }));
}
