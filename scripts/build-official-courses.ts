// Builds data/official-courses.json: the twelve Official championships (each
// with a 9-hole and an 18-hole course) and the Weekly Challenge courses.
//
// Every hole is checked against data/film-casts.txt, a reference list of films
// and casts: a new hole is only used when the list proves a route between its
// two actors, and its par is set from the shortest such route (the game still
// accepts any genuine route). Courses are frozen once written: a published
// course never changes, so records and links stay valid. A course that ever
// needs new holes gets a new code (a new version), never an edit.
//   npx vite-node scripts/build-official-courses.ts           (add what is missing, print a report)
//   npx vite-node scripts/build-official-courses.ts --check   (report only)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseActorsCsv, type Actor } from "../src/engine/actors";
import { withTags } from "../src/engine/categories";
import { seededRng, type Hole, type Rng } from "../src/engine/course";
import type { CourseDef } from "../src/engine/courses";

type Diff = "easy" | "medium" | "hard";
type Pool = (a: Actor) => boolean;

const root = new URL("..", import.meta.url).pathname;
const out = root + "data/official-courses.json";
const actors = withTags(parseActorsCsv(readFileSync(root + "data/actors.csv", "utf8")).actors, JSON.parse(readFileSync(root + "data/actor-categories.json", "utf8")));
const wiki: Record<string, { description?: string }> = JSON.parse(readFileSync(root + "data/actor-wikidata.json", "utf8"));
const known = new Map(actors.map((a) => [a.name, a]));

// ---------- The reference film graph ----------
type Film = { title: string; year: number; tags: string[]; cast: string[] };
const films: Film[] = readFileSync(root + "data/film-casts.txt", "utf8")
  .split("\n")
  .filter((l) => l.trim() && !l.startsWith("#"))
  .map((l) => {
    const [title, year, tags, cast] = l.split("|");
    return { title: title.replace(/ \(.*\)$/, ""), year: +year, tags: tags ? tags.split(";") : [], cast: [...new Set(cast.split(";").map((s) => s.trim()))].filter((n) => known.has(n)) };
  })
  .filter((f) => f.cast.length >= 2);
const links = new Map<string, Set<string>>();
const filmsOf = new Map<string, Film[]>();
for (const f of films) {
  for (const a of f.cast) {
    if (!filmsOf.has(a)) filmsOf.set(a, []);
    filmsOf.get(a)!.push(f);
    for (const b of f.cast) if (a !== b) (links.get(a) ?? links.set(a, new Set()).get(a)!).add(b);
  }
}
const distCache = new Map<string, Map<string, number>>();
/** Shortest known route (strokes) from an actor to every actor the list connects them to. */
function distances(from: string): Map<string, number> {
  let d = distCache.get(from);
  if (d) return d;
  d = new Map([[from, 0]]);
  let frontier = [from];
  for (let step = 1; frontier.length && step <= 6; step++) {
    const next: string[] = [];
    for (const a of frontier) for (const b of links.get(a) ?? []) if (!d.has(b)) (d.set(b, step), next.push(b));
    frontier = next;
  }
  distCache.set(from, d);
  return d;
}
const dist = (a: string, b: string) => distances(a).get(b) ?? Infinity;

// ---------- Themes ----------
const has = (tag: string): Pool => (a) => !!a.tags?.includes(tag);
const filmCount = (test: (f: Film) => boolean) => (a: Actor) => (filmsOf.get(a.name) ?? []).filter(test).length;
const desc = (a: Actor) => wiki[a.name]?.description ?? "";
const english: Pool = (a) => /\bEnglish\b/.test(desc(a)) || (has("british")(a) && /British/.test(desc(a)) && !/Scottish|Welsh|Irish/.test(desc(a)));
const nineties = filmCount((f) => f.year >= 1990 && f.year <= 1999);
const horror = filmCount((f) => f.tags.includes("horror"));
const festive = filmCount((f) => f.tags.includes("christmas"));

interface Spec {
  id: string;
  name: string;
  icon: string;
  difficulty: Diff;
  description: string;
  pool: Pool;
  /** Course codes by length. Codes that already exist keep their holes (and records). */
  codes: { "9": string; "18": string };
  weekly: string;
  /** Optional timed version: its own code and leaderboard, the 9-hole course's holes, a fixed
   *  clock per hole. A timer is never added to an existing course (that would change its records). */
  timed?: { code: string; seconds: number };
}
const SPECS: Spec[] = [
  { id: "hollywood", name: "The Hollywood Open", icon: "star", difficulty: "medium", codes: { "9": "HLLYW9", "18": "HLLYWD" }, weekly: "Hollywood Week",
    description: "Modern Hollywood's biggest names. The championship every player starts with.", pool: (a) => a.era === "modern" && (a.tier === "A" || a.tier === "B") },
  { id: "english", name: "The English Open", icon: "crown", difficulty: "medium", codes: { "9": "BRTSHN", "18": "ENGLSH" }, weekly: "English Week",
    description: "English stars, from Ealing comedies to Bond, Potter and beyond.", pool: english },
  { id: "american", name: "The American Open", icon: "flag", difficulty: "medium", codes: { "9": "AMERC9", "18": "AMERCA" }, weekly: "American Week",
    description: "American screen legends from every era of the movies.", pool: (a) => has("american")(a) && a.tier !== "D" },
  { id: "australian", name: "The Australian Open", icon: "tree-palm", difficulty: "hard", codes: { "9": "AUSSY9", "18": "AUSSYS" }, weekly: "Australian Week",
    description: "Australia's finest, from Errol Flynn to the Hemsworths. A tough draw.", pool: has("australian") },
  { id: "comedy", name: "Comedy Masters", icon: "drama", difficulty: "easy", codes: { "9": "LAUGHS", "18": "GAGREL" }, weekly: "Comedy Week", timed: { code: "QWKGAG", seconds: 60 },
    description: "Comedy legends. Laughs guaranteed, birdies not.", pool: has("comedy") },
  { id: "action", name: "The Action Championship", icon: "swords", difficulty: "medium", codes: { "9": "STUNT9", "18": "STUNTS" }, weekly: "Action Week", timed: { code: "STNTRS", seconds: 120 },
    description: "Explosions, car chases and one-liners.", pool: has("action") },
  { id: "golden-era", name: "The Golden Era Classic", icon: "clapperboard", difficulty: "hard", codes: { "9": "CLASSC", "18": "GLDERA" }, weekly: "Golden Era Week",
    description: "Hollywood's golden age and the classics that followed. A real test of film history.", pool: (a) => a.era === "classic" },
  { id: "academy", name: "The Academy Invitational", icon: "trophy", difficulty: "hard", codes: { "9": "AWARD9", "18": "AWARDS" }, weekly: "Academy Week",
    description: "Every actor on the card has won an Academy Award.", pool: has("oscar") },
  { id: "superhero", name: "The Superhero Open", icon: "zap", difficulty: "medium", codes: { "9": "SUPERH", "18": "CAPEDS" }, weekly: "Superhero Week",
    description: "Capes, masks and shared universes.", pool: has("superhero") },
  { id: "nineties", name: "The 90s Classic", icon: "music", difficulty: "medium", codes: { "9": "DECADE", "18": "VHSTPE" }, weekly: "90s Week",
    description: "The stars who filled the video shop shelves in the 1990s.", pool: (a) => nineties(a) >= 2 || (a.era === "eighties-nineties" && nineties(a) >= 1) },
  { id: "horror", name: "The Horror Open", icon: "ghost", difficulty: "hard", codes: { "9": "SCARES", "18": "CREEPS" }, weekly: "Horror Week",
    description: "Scream queens, monsters and the actors who survived them.", pool: (a) => horror(a) >= 1 },
  { id: "festive", name: "The Festive Invitational", icon: "snowflake", difficulty: "easy", codes: { "9": "FESTVE", "18": "YULETD" }, weekly: "Festive Week",
    description: "Christmas classics, from It's a Wonderful Life to Elf.", pool: (a) => festive(a) >= 1 },
];

// ---------- Generation ----------
/** Par from the shortest known route: two strokes of slack (three on easy courses), from 4 to 7. */
const parFor = (d: number, diff: Diff) => Math.min(7, Math.max(4, d + (diff === "easy" ? 3 : 2))) as 4 | 5 | 6 | 7;
/** The route lengths a course of each difficulty aims for, hole by hole. */
const AIM: Record<Diff, number[]> = { easy: [1, 2, 2, 2, 3], medium: [2, 2, 3, 3, 3, 4], hard: [2, 3, 3, 4, 4, 5] };
const weight = (a: Actor) => ({ A: 6, B: 4, C: 1.5, D: 0.5 })[a.tier];

function pick<T>(list: T[], w: (t: T) => number, rng: Rng): T | undefined {
  const total = list.reduce((n, t) => n + w(t), 0);
  let r = rng() * total;
  for (const t of list) if ((r -= w(t)) <= 0) return t;
  return list[list.length - 1];
}

function generate(pool: Actor[], holes: number, diff: Diff, rng: Rng, avoid = new Set<string>()): Hole[] | null {
  const linked = pool.filter((a) => links.has(a.name));
  for (let attempt = 0; attempt < 400; attempt++) {
    const used = new Set<string>();
    const starters = linked.filter((a) => !avoid.has(a.name) && (a.tier === "A" || a.tier === "B"));
    let current = pick(starters.length ? starters : linked, weight, rng);
    if (!current) return null;
    used.add(current.name);
    const result: Hole[] = [];
    for (let i = 0; i < holes; i++) {
      const aim = AIM[diff][Math.floor(rng() * AIM[diff].length)];
      const from = distances(current!.name);
      const open = linked.filter((a) => !used.has(a.name) && (from.get(a.name) ?? 99) >= 1 && (from.get(a.name) ?? 99) <= 5);
      const exact = open.filter((a) => from.get(a.name) === aim);
      const near = open.filter((a) => Math.abs(from.get(a.name)! - aim) <= 1);
      const next = pick(exact.length ? exact : near.length ? near : open, (a) => weight(a) * (avoid.has(a.name) ? 0.2 : 1), rng);
      if (!next) break;
      result.push({ number: i + 1, par: parFor(from.get(next.name)!, diff), start: current!.name, target: next.name });
      used.add(next.name);
      current = next;
    }
    if (result.length === holes) return result;
  }
  return null;
}

// ---------- Build ----------
type Stored = CourseDef & { createdAt: number; settings: { difficulty: Diff } };
const existing = new Map<string, Stored>(existsSync(out) ? (JSON.parse(readFileSync(out, "utf8")).courses as Stored[]).map((c) => [c.code, c]) : []);
const checkOnly = process.argv.includes("--check");
const createdAt = Date.UTC(2026, 11, 22);
const course = (code: string, name: string, description: string, icon: string, family: string, diff: Diff, holes: Hole[], extra: object = {}) => ({
  code, kind: "generated", name, description, creator: "6° to the pin", createdAt, settings: { holes: holes.length, timer: 0, difficulty: diff },
  holes, icon, visibility: "public", publishedAt: createdAt, category: family, official: true, family, ...extra,
});

const courses: ReturnType<typeof course>[] = [];
const report: string[] = [];
const check = (c: { code: string; holes: Hole[] }) => {
  const rows = c.holes.map((h) => ({ h, d: dist(h.start, h.target) }));
  const over = rows.filter((r) => r.d !== Infinity && r.d > r.h.par).length;
  const unknown = rows.filter((r) => r.d === Infinity).length;
  report.push(`${c.code}  par ${String(c.holes.reduce((n, h) => n + h.par, 0)).padStart(3)}  pars ${c.holes.map((h) => h.par).join("")}  known ${rows.map((r) => (r.d === Infinity ? "?" : r.d)).join("")}${unknown ? `  ${unknown} not in the reference list` : ""}${over ? `  ${over} longer than par` : ""}`);
};

SPECS.forEach((s, fi) => {
  const pool = actors.filter(s.pool);
  report.push(`${s.name}: ${pool.length} actors, ${pool.filter((a) => links.has(a.name)).length} in the reference list`);
  for (const len of ["9", "18"] as const) {
    const code = s.codes[len];
    const kept = existing.get(code);
    const holes = (kept?.holes as Hole[] | undefined) ?? generate(pool, +len, s.difficulty, seededRng(20261222 + fi * 7919 + +len * 104729));
    if (!holes) throw new Error(`Could not build ${code} from ${pool.length} actors`);
    // A kept course keeps its holes, difficulty and creation date; its name follows the championship.
    const c = course(code, s.name, s.description, s.icon, s.id, kept?.settings.difficulty ?? s.difficulty, holes);
    if (kept) c.createdAt = kept.createdAt;
    courses.push(c);
    check(c);
  }
  if (s.timed) {
    const nine = courses.find((c) => c.code === s.codes["9"])!;
    const kept = existing.get(s.timed.code);
    const c = course(s.timed.code, `${s.name}: Against the Clock`, `The 9-hole course with ${s.timed.seconds} seconds a hole. Its own leaderboard.`, s.icon, s.id, nine.settings.difficulty, (kept?.holes as Hole[] | undefined) ?? nine.holes);
    c.settings.timer = kept?.settings.timer ?? s.timed.seconds;
    if (kept) c.createdAt = kept.createdAt;
    else c.createdAt = c.publishedAt = Date.UTC(2026, 11, 23);
    courses.push(c);
  }
});

// Weekly Challenge: 9 holes a week for the first year, the themes in turn (festive at Christmas and New Year).
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const weekCode = (w: number) => `WEEK${ALPHABET[Math.floor(w / 32) % 32]}${ALPHABET[w % 32]}`;
const rota = ["hollywood", "comedy", "action", "english", "superhero", "golden-era", "nineties", "american", "academy", "horror", "australian"];
for (let w = 1; w <= 53; w++) {
  const id = w <= 2 || w >= 52 ? "festive" : rota[(w - 3) % rota.length];
  const theme = SPECS.find((s) => s.id === id)!;
  const code = weekCode(w);
  const kept = existing.get(code);
  // Steer away from the actors on the championship courses of the same theme.
  const avoid = new Set(courses.filter((c) => c.family === id).flatMap((c) => c.holes.flatMap((h) => [h.start, h.target])));
  const holes = (kept?.holes as Hole[] | undefined) ?? generate(actors.filter(theme.pool), 9, "medium", seededRng(5_000_011 + w * 7907), avoid);
  if (!holes) throw new Error(`Could not build week ${w}`);
  const c = course(code, `Weekly Challenge: ${theme.weekly}`, `Week ${w}. Your first finished round this week counts in the standings.`, theme.icon, id, "medium", holes, { week: w });
  if (kept) c.createdAt = kept.createdAt;
  courses.push(c);
  if (w <= 3) check(c);
}

const families = SPECS.map(({ id, name, icon, description, difficulty, codes, timed }) => ({ id, name, icon, description, difficulty, codes, ...(timed ? { timed } : {}) }));
console.log(report.join("\n"));
console.log(`\n${films.length} reference films, ${links.size} linked actors, ${courses.length} courses`);
if (!checkOnly) {
  writeFileSync(out, JSON.stringify({ note: "Official 6° to the pin courses and Weekly Challenges. Frozen: built by scripts/build-official-courses.ts; a published course never changes.", families, courses }, null, 1) + "\n");
}
