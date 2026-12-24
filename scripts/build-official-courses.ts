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
import { seededRng, type Hole } from "../src/engine/course";
import type { CourseDef } from "../src/engine/courses";
import { type Actor, actors, type Diff, dist, type Film, filmsOf, generate, links, type Pool, root, wiki, films } from "./lib/film-graph";

const out = root + "data/official-courses.json";
const known = new Map(actors.map((a) => [a.name, a]));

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
  /** The timed versions: for each length its own code and leaderboard, the untimed course's holes and a
   *  fixed clock per hole. A timer is never added to an existing course (that would change its records). */
  timed: { seconds: number; codes: { "9": string; "18": string } };
}
const SPECS: Spec[] = [
  { id: "hollywood", name: "Hollywood Hills", icon: "star", difficulty: "medium", codes: { "9": "HLLYW9", "18": "HLLYWD" }, weekly: "Hollywood Week", timed: { seconds: 120, codes: { "9": "HLWDC9", "18": "HLWDCX" } },
    description: "Modern Hollywood's biggest names. The course every player starts with.", pool: (a) => a.era === "modern" && (a.tier === "A" || a.tier === "B") },
  { id: "english", name: "English Links", icon: "crown", difficulty: "medium", codes: { "9": "BRTSHN", "18": "ENGLSH" }, weekly: "English Week", timed: { seconds: 120, codes: { "9": "ENGLC9", "18": "ENGLCX" } },
    description: "English stars, from Ealing comedies to Bond, Potter and beyond.", pool: english },
  { id: "american", name: "American National", icon: "flag", difficulty: "medium", codes: { "9": "AMERC9", "18": "AMERCA" }, weekly: "American Week", timed: { seconds: 120, codes: { "9": "AMRCC9", "18": "AMRCCX" } },
    description: "American screen legends from every era of the movies.", pool: (a) => has("american")(a) && a.tier !== "D" },
  { id: "australian", name: "Australian Dunes", icon: "tree-palm", difficulty: "hard", codes: { "9": "AUSSY9", "18": "AUSSYS" }, weekly: "Australian Week", timed: { seconds: 120, codes: { "9": "AUSYC9", "18": "AUSYCX" } },
    description: "Australia's finest, from Errol Flynn to the Hemsworths. A tough draw.", pool: has("australian") },
  { id: "comedy", name: "Comedy Greens", icon: "drama", difficulty: "easy", codes: { "9": "LAUGHS", "18": "GAGREL" }, weekly: "Comedy Week", timed: { seconds: 60, codes: { "9": "QWKGAG", "18": "CMDYCX" } },
    description: "Comedy legends. Laughs guaranteed, birdies not.", pool: has("comedy") },
  { id: "action", name: "Action Ridge", icon: "swords", difficulty: "medium", codes: { "9": "STUNT9", "18": "STUNTS" }, weekly: "Action Week", timed: { seconds: 120, codes: { "9": "STNTRS", "18": "ACTNCX" } },
    description: "Explosions, car chases and one-liners.", pool: has("action") },
  { id: "golden-era", name: "Golden Era Golf Club", icon: "clapperboard", difficulty: "hard", codes: { "9": "CLASSC", "18": "GLDERA" }, weekly: "Golden Era Week", timed: { seconds: 120, codes: { "9": "GLDNC9", "18": "GLDNCX" } },
    description: "Hollywood's golden age and the classics that followed. A real test of film history.", pool: (a) => a.era === "classic" },
  { id: "academy", name: "Academy Oaks", icon: "trophy", difficulty: "hard", codes: { "9": "AWARD9", "18": "AWARDS" }, weekly: "Academy Week", timed: { seconds: 120, codes: { "9": "ACDMC9", "18": "ACDMCX" } },
    description: "Every actor on the card has won an Academy Award.", pool: has("oscar") },
  { id: "superhero", name: "Superhero Heights", icon: "zap", difficulty: "medium", codes: { "9": "SUPERH", "18": "CAPEDS" }, weekly: "Superhero Week", timed: { seconds: 120, codes: { "9": "SPRHC9", "18": "SPRHCX" } },
    description: "Capes, masks and shared universes.", pool: has("superhero") },
  { id: "nineties", name: "Nineties Grove", icon: "music", difficulty: "medium", codes: { "9": "DECADE", "18": "VHSTPE" }, weekly: "90s Week", timed: { seconds: 120, codes: { "9": "NNTSC9", "18": "NNTSCX" } },
    description: "The stars who filled the video shop shelves in the 1990s.", pool: (a) => nineties(a) >= 2 || (a.era === "eighties-nineties" && nineties(a) >= 1) },
  { id: "horror", name: "Haunted Hollow", icon: "ghost", difficulty: "hard", codes: { "9": "SCARES", "18": "CREEPS" }, weekly: "Horror Week", timed: { seconds: 120, codes: { "9": "HRRRC9", "18": "HRRRCX" } },
    description: "Scream queens, monsters and the actors who survived them.", pool: (a) => horror(a) >= 1 },
  { id: "festive", name: "Festive Pines", icon: "snowflake", difficulty: "easy", codes: { "9": "FESTVE", "18": "YULETD" }, weekly: "Festive Week", timed: { seconds: 120, codes: { "9": "FSTVC9", "18": "FSTVCX" } },
    description: "Christmas classics, from It's a Wonderful Life to Elf.", pool: (a) => festive(a) >= 1 },
];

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
  for (const len of ["9", "18"] as const) {
    const base = courses.find((c) => c.code === s.codes[len])!;
    const code = s.timed.codes[len];
    const kept = existing.get(code);
    const c = course(code, `${s.name}: Against the Clock`, `The ${len}-hole course with ${s.timed.seconds} seconds a hole. Its own leaderboard.`, s.icon, s.id, base.settings.difficulty, (kept?.holes as Hole[] | undefined) ?? base.holes);
    c.settings.timer = kept?.settings.timer ?? s.timed.seconds;
    if (kept) (c.createdAt = kept.createdAt), (c.publishedAt = (kept as { publishedAt?: number }).publishedAt ?? c.publishedAt);
    else c.createdAt = c.publishedAt = Date.UTC(2026, 11, 24);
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
  const c = course(code, `Weekly Challenge: ${theme.weekly}`, `Week ${w}. ${w >= 2 ? "3 minutes a hole. " : ""}Your first finished round this week counts in the standings.`, theme.icon, id, "medium", holes, { week: w });
  if (kept) c.createdAt = kept.createdAt;
  // Weekly Challenges are timed at the standard 3 minutes a hole from week 2 (28 December 2026);
  // week 1, already live, keeps the untimed rules it opened with.
  if (w >= 2) c.settings.timer = 180;
  courses.push(c);
  if (w <= 3) check(c);
}

const families = SPECS.map(({ id, name, icon, description, difficulty, codes, timed }) => ({ id, name, icon, description, difficulty, codes, timed }));
// ---------- Monthly editions (data/official-editions.json) ----------
// Every Official Course gets a fresh edition each calendar month (UTC): new pairings, both lengths,
// pars from the reference film list, built ahead like the Tour calendar and switched on by date in
// the Worker (src/editions.ts), so there is no scheduled job. Frozen once written. A pairing is
// never taken from a permanent or weekly course or any Tour championship (past or future, so no
// championship can be rehearsed), nor from the editions of the past 12 months (6 or 3 for a theme too small for that); last month's actors
// are avoided too. If a
// course cannot be built after several tries it is left out, and the Worker keeps that course's
// previous edition live (the validated fallback).
const editionsOut = root + "data/official-editions.json";
const LAST_MONTH = process.env.EDITIONS_UNTIL ?? "2030-12";
const FAIL = new Set((process.env.EDITIONS_FAIL ?? "").split(",").filter(Boolean)); // for tests: "2027-02:comedy"
type Compact = [string, string, number][];
type EditionMonth = { month: string; courses: Record<string, { "9": Compact; "18": Compact }> };
const keptEditions: EditionMonth[] = existsSync(editionsOut) ? JSON.parse(readFileSync(editionsOut, "utf8")).months : [];
const pairOf = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const fixedPairs = new Set(courses.flatMap((c) => c.holes.map((h) => pairOf(h.start, h.target))));
const tourFile = root + "data/tour.json";
if (existsSync(tourFile)) for (const c of JSON.parse(readFileSync(tourFile, "utf8")).courses as { holes: Hole[] }[]) c.holes.forEach((h) => fixedPairs.add(pairOf(h.start, h.target)));
const recent: Set<string>[] = []; // pairings by month, newest last
const toHoles = (x: Compact): Hole[] => x.map(([start, target, par], i) => ({ number: i + 1, par, start, target }));
const months: string[] = [];
for (let y = 2026, m = 11; `${y}-${String(m + 1).padStart(2, "0")}` <= LAST_MONTH; m === 11 ? ((y += 1), (m = 0)) : (m += 1)) months.push(`${y}-${String(m + 1).padStart(2, "0")}`);
const editions: EditionMonth[] = [];
const lastActors = new Map<string, Set<string>>();
let fallbacks = 0;
months.forEach((month, mi) => {
  const kept = keptEditions.find((e) => e.month === month);
  const ed: EditionMonth = { month, courses: {} };
  let window = 12; // months before an edition pairing may return: shortened only for a small theme
  const banned = (p: string) => fixedPairs.has(p) || recent.slice(-window).some((m) => m.has(p));
  const mine = new Set<string>();
  SPECS.forEach((s, fi) => {
    const prev = lastActors.get(s.id) ?? new Set<string>();
    const keep = kept?.courses[s.id];
    let made: { "9": Hole[]; "18": Hole[] } | null = keep ? { "9": toHoles(keep["9"]), "18": toHoles(keep["18"]) } : null;
    if (!made && !FAIL.has(`${month}:${s.id}`)) {
      const pool = actors.filter(s.pool);
      for (let t = 0; t < 45 && !made; t++) {
        window = t < 15 ? 12 : t < 30 ? 6 : 3;
        const rng = seededRng(7_000_003 + mi * 104_729 + fi * 7919 + t * 15_485_863);
        const ok = (a: string, b: string) => !banned(pairOf(a, b)) && !mine.has(pairOf(a, b));
        const nine = generate(pool, 9, s.difficulty, rng, prev, ok);
        const nineP = new Set(nine?.map((h) => pairOf(h.start, h.target)));
        const eighteen = nine && generate(pool, 18, s.difficulty, rng, new Set([...prev, ...nine.flatMap((h) => [h.start, h.target])]), (a, b) => ok(a, b) && !nineP.has(pairOf(a, b)));
        if (!nine || !eighteen) continue;
        const all = [...nine, ...eighteen];
        const pairs = all.map((h) => pairOf(h.start, h.target));
        const valid = all.every((h) => dist(h.start, h.target) <= h.par) && new Set(pairs).size === pairs.length && pairs.every((p) => !banned(p) && !mine.has(p));
        if (valid) made = { "9": nine, "18": eighteen };
      }
    }
    if (!made) {
      fallbacks++;
      report.push(`EDITION ${month} ${s.id}: not built, the previous edition stays live`);
      return;
    }
    for (const len of ["9", "18"] as const) made[len].forEach((h) => mine.add(pairOf(h.start, h.target)));
    lastActors.set(s.id, new Set([...made["9"], ...made["18"]].flatMap((h) => [h.start, h.target])));
    ed.courses[s.id] = { "9": made["9"].map((h) => [h.start, h.target, h.par]), "18": made["18"].map((h) => [h.start, h.target, h.par]) };
  });
  editions.push(ed);
  recent.push(mine);
});
report.push(`\nMonthly editions: ${months[0]} to ${months[months.length - 1]}, ${editions.reduce((n, e) => n + Object.keys(e.courses).length, 0)} courses x 2 lengths, ${fallbacks} left to the fallback`);
if (!checkOnly) writeFileSync(editionsOut, JSON.stringify({ note: "Monthly editions of the Official Courses: [start, target, par] per hole. Frozen: built by scripts/build-official-courses.ts.", months: editions }) + "\n");

console.log(report.join("\n"));
console.log(`\n${films.length} reference films, ${links.size} linked actors, ${courses.length} courses`);
if (!checkOnly) {
  writeFileSync(out, JSON.stringify({ note: "Official 6° to the pin courses and Weekly Challenges. Frozen: built by scripts/build-official-courses.ts; a published course never changes.", families, courses }, null, 1) + "\n");
}
