// Builds data/official-courses.json: the curated CineLinks courses shown as
// "Official" in Explore. Each is drawn once, from an actor category, with a
// fixed seed, then frozen in the file: later changes to the actor list never
// change a published official course. Run again only to add a new course
// (existing codes are kept as they are unless --rebuild is passed).
//   npx vite-node scripts/build-official-courses.ts [--rebuild]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { parseActorsCsv } from "../src/engine/actors";
import { inCategory, withTags } from "../src/engine/categories";
import { generateCourse, seededRng } from "../src/engine/course";
import type { CourseDef } from "../src/engine/courses";

const SPECS = [
  { code: "HLLYWD", name: "The Hollywood Open", category: "modern", icon: "star", holes: 18, difficulty: "medium", description: "Eighteen holes through modern Hollywood's biggest names." },
  { code: "BRTSHN", name: "The British Invitational", category: "british", icon: "crown", holes: 9, difficulty: "medium", description: "Nine holes of British stars, from Ealing to Hollywood." },
  { code: "AWARDS", name: "The Oscar Winners Challenge", category: "oscar", icon: "trophy", holes: 18, difficulty: "hard", description: "Every actor on this course has won an Academy Award." },
  { code: "LAUGHS", name: "The Comedy Cup", category: "comedy", icon: "drama", holes: 9, difficulty: "easy", description: "Nine holes of comedy legends. Laughs guaranteed, birdies not." },
  { code: "DECADE", name: "The 90s Classic", category: "eighties-nineties", icon: "music", holes: 9, difficulty: "medium", description: "Stars who defined the films of the 1980s and 1990s." },
  { code: "SUPERH", name: "The Superhero Open", category: "superhero", icon: "zap", holes: 9, difficulty: "medium", description: "Capes, masks and shared universes: superhero cinema's cast list." },
  { code: "STUNTS", name: "The Action Heroes Championship", category: "action", icon: "swords", holes: 18, difficulty: "medium", description: "Eighteen holes of explosions, car chases and one-liners." },
  { code: "CLASSC", name: "The Classic Cinema Challenge", category: "classic", icon: "clapperboard", holes: 9, difficulty: "hard", description: "Golden-age legends. A real test of film history." },
] as const;

const root = new URL("..", import.meta.url).pathname;
const out = root + "data/official-courses.json";
const csv = readFileSync(root + "data/actors.csv", "utf8");
const tags = JSON.parse(readFileSync(root + "data/actor-categories.json", "utf8"));
const actors = withTags(parseActorsCsv(csv).actors, tags);
const rebuild = process.argv.includes("--rebuild");
const existing: CourseDef[] = existsSync(out) && !rebuild ? JSON.parse(readFileSync(out, "utf8")).courses : [];
const createdAt = Date.UTC(2026, 11, 22);

const courses: (CourseDef & { category: string; official: true })[] = SPECS.map((s, i) => {
  const kept = existing.find((c) => c.code === s.code);
  if (kept) return kept as CourseDef & { category: string; official: true };
  const pool = inCategory(actors, s.category);
  if (pool.length === actors.length) throw new Error(`${s.category} has too few actors for a course`);
  const holes = generateCourse(pool, s.holes === 18 ? "eighteen" : "nine", s.difficulty, seededRng(20261222 + i * 7919));
  return {
    code: s.code,
    kind: "generated",
    name: s.name,
    description: s.description,
    creator: "CineLinks",
    createdAt,
    settings: { holes: s.holes, timer: 0, difficulty: s.difficulty },
    holes,
    icon: s.icon,
    visibility: "public",
    publishedAt: createdAt,
    category: s.category,
    official: true,
  };
});
writeFileSync(out, JSON.stringify({ note: "Official CineLinks courses. Frozen: generated once by scripts/build-official-courses.ts.", courses }, null, 1) + "\n");
for (const c of courses) console.log(c.code, c.name, `${c.holes.length} holes, par ${c.holes.reduce((n, h) => n + h.par, 0)}`, c.holes[0].start);
