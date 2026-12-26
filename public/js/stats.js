// Personal statistics and the Daily Challenge record, kept on this device
// only (no accounts). Each hole, round and daily result is counted once.
import { meta, norm, scoreName, store, toPar } from "./core.js";

/** A short, stable hash of a pairing (either way round), so the list stays small. */
function pairHash(a, b) {
  let h = 2166136261;
  for (const c of [norm(a), norm(b)].sort().join("|")) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36);
}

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
  connections: 0, // links in finished routes
  underPar: 0, // golf rounds finished under par
  bogeyFree: 0, // golf rounds finished with no hole over par
  official: [], // official course codes finished
  skips: 0, // Quick Play pairs skipped after starting a connection (not holes: never scored)
  recent: [], // the last holes: strokes minus par, or null for a hole not finished
  // Perfect Connections: each pairing counts once, on its first eligible (completed, verified) result.
  perfect: 0,
  perfectEligible: 0,
  perfectStreak: 0,
  perfectBest: 0,
  perfectSeen: [], // short hashes of the pairings already counted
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
    s.connections += Array.isArray(r.route) ? r.route.length : 0;
    // Perfect Connections: separate from golf scoring; unverifiable results don't count either way.
    if (r.verified === true && typeof r.best === "number") {
      const k = pairHash(v.current.start, v.current.target);
      if (!s.perfectSeen.includes(k)) {
        s.perfectSeen = [...s.perfectSeen, k].slice(-4000);
        s.perfectEligible++;
        if (strokes === r.best) {
          s.perfect++;
          s.perfectStreak++;
          s.perfectBest = Math.max(s.perfectBest, s.perfectStreak);
        } else s.perfectStreak = 0;
      }
    }
  }
  s.recent = [...s.recent, completed ? strokes - par : null].slice(-20);
  saveStats(s);
}

/** A skipped Quick Play pair: counted on its own, never as a hole, a completion or XP. */
export function recordSkip() {
  const s = getStats();
  s.skips++;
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
    if (mine.toPar < 0) s.underPar++;
    if (v.holes.every((h, i) => mine.holes[i] !== null && mine.holes[i] <= h.par)) s.bogeyFree++;
    const code = v.room.course?.code;
    if (code && officialCodes().includes(code) && !s.official.includes(code)) s.official.push(code);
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
  const lines = [`6° to the pin — Daily Challenge #${number}`];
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

// ---------- Rank (XP from play on this device) ----------
export const RANKS = [
  ["Rookie", 0],
  ["Amateur", 150],
  ["Club Player", 500],
  ["Club Champion", 1200],
  ["Professional", 2500],
  ["Tour Professional", 5000],
  ["Legend", 10000],
];
/** XP: every finished challenge, better scores, rounds, wins and Daily days. */
export function xp(s = getStats(), d = getDaily()) {
  return (
    s.completed * 10 +
    s.birdies * 10 +
    (s.eagles + s.albatrosses + s.condors) * 25 +
    s.aces * 50 +
    s.rounds * 40 +
    s.wins * 30 +
    Object.keys(d.results).length * 15 +
    s.official.length * 60
  );
}
export function rank(points = xp()) {
  let i = RANKS.length - 1;
  while (i > 0 && points < RANKS[i][1]) i--;
  const next = RANKS[i + 1];
  return { name: RANKS[i][0], level: i + 1, points, next: next ? { name: next[0], at: next[1] } : null, from: RANKS[i][1] };
}

/** Official courses, shared with the server's bundled list (codes never change). */
/** Official course codes (both lengths of every championship). */
export const officialCodes = () => (meta.official ?? []).map((c) => c.code);

// ---------- Achievements (derived from the numbers above) ----------
// Server-side figures (records, connections found) come from /api/me/records,
// cached here so achievements can be checked without waiting for the network.
export const recordsCache = () => store.get("records:cache", null);
export const saveRecordsCache = (r) => store.set("records:cache", r);

/** Achievement keys earned in the player's account (set by account.js when signed in). */
let accountAchievements = new Set();
export const setAccountAchievements = (keys) => (accountAchievements = new Set(keys));
export const achievementKey = (name) => name.toLowerCase().replace(/[^a-z]+/g, "_");

export function achievements() {
  const s = getStats();
  const d = getDaily();
  const rec = recordsCache() ?? {};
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
    ["calendar-check", "Fortnight", "14-day Daily streak", d.maxStreak >= 14],
    ["crown", "Monthly regular", "30-day Daily streak", d.maxStreak >= 30],
    ["gem", "Centurion", "100-day Daily streak", d.maxStreak >= 100],
    ["link", "Hundred links", "Use 100 connections in finished routes", s.connections >= 100],
    ["medal", "Serial winner", "Win 10 multiplayer games", s.wins >= 10],
    ["trending-down", "Under par", "Finish a golf round under par", s.underPar >= 1],
    ["badge-check", "Bogey-free", "Finish a golf round with no hole over par", s.bogeyFree >= 1],
    // Records and new connections are provisional until connections are verified.
    ["trophy", "Record setter", "Set a community record (provisional until verified)", (rec.recordsSet ?? 0) >= 1],
    ["sparkles", "Trailblazer", "Discover a connection nobody had found (provisional until verified)", (rec.newConnections ?? 0) >= 1],
    ["map", "Grand tour", "Finish every Official Course (9 or 18 holes)", (meta.families ?? []).length > 0 && meta.families.every((f) => s.official.includes(f.codes["9"]) || s.official.includes(f.codes["18"]))],
    // Perfect Connections: each pairing counts once (its first eligible result).
    ...[10, 50, 100, 500, 1000].map((m) => ["sparkles", `${m.toLocaleString()} Perfect Connections`, `Match the shortest known route on ${m.toLocaleString()} different pairings`, s.perfect >= m, `perfect_${m}`]),
    // Awarded by the server when the Weekly Challenge closes.
    ["award", "Weekly Champion", "Win a Weekly Challenge", false],
    // The 6° Tour: awarded by the server when championships and seasons close.
    ["flag-triangle-right", "Tour Debut", "Finish a ranked round on The 6° Tour", false, "tour_finisher"],
    ["trophy", "Championship Winner", "Win a championship on The 6° Tour", false, "tour_winner"],
    ["trophy", "Academy Masters Champion", "Win The Academy Masters (a Major)", false, "tour_major_academy"],
    ["star", "Hollywood Champion", "Win The Hollywood Championship (a Major)", false, "tour_major_hollywood"],
    ["crown", "British Open Champion", "Win The British Open (a Major)", false, "tour_major_british"],
    ["gem", "Legends Classic Champion", "Win The Legends Classic (a Major)", false, "tour_major_legends"],
    ["sparkles", "Grand Slam (9 holes)", "Win all four Majors in one year over 9 holes", false, "tour_grand_slam_9"],
    ["sparkles", "Grand Slam (18 holes)", "Win all four Majors in one year over 18 holes", false, "tour_grand_slam_18"],
    ["medal", "Career Grand Slam (9 holes)", "Win each of the four Majors over 9 holes, in any years", false, "tour_career_slam_9"],
    ["medal", "Career Grand Slam (18 holes)", "Win each of the four Majors over 18 holes, in any years", false, "tour_career_slam_18"],
    ["crown", "Season Tour Champion", "Top the annual Tour standings", false, "tour_season_champion"],
    ["users", "Group Tour Champion", "Top a group's annual Tour standings (groups of 3 or more)", false, "tour_group_champion"],
  ];
  return list.map(([icon, name, how, got, explicitKey]) => {
    const key = explicitKey ?? achievementKey(name);
    return { key, icon, name, how, got: got || accountAchievements.has(key), provisional: how.includes("provisional") };
  });
}

/**
 * Achievements earned since the last check, once each. The first check on a
 * device only remembers what is already earned, so nobody gets a flood.
 */
export function newAchievements() {
  const got = achievements().filter((a) => a.got);
  const seen = store.get("ach:seen", null);
  store.set("ach:seen", got.map((a) => a.name));
  if (!seen) return [];
  return got.filter((a) => !seen.includes(a.name));
}
