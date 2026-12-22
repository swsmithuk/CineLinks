import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { parseActorsCsv } from "../src/engine/actors";
import type { Sql } from "../src/engine/atlas";
import { seededRng } from "../src/engine/course";
import { directoryEntry, generatedCourse, publicInfo, setVisibility } from "../src/engine/courses";
import { Directory, type DirEntry } from "../src/engine/directory";

const { actors } = parseActorsCsv(readFileSync(fileURLToPath(new URL("../data/actors.csv", import.meta.url).href), "utf8"));

function sqlite(): Sql {
  const db = new DatabaseSync(":memory:");
  return {
    exec(q, ...p) {
      const rows = db.prepare(q).all(...(p as never[])) as Record<string, unknown>[];
      return { toArray: () => rows.map((r) => ({ ...r })) };
    },
  };
}

const entry = (code: string, extra: Partial<DirEntry> = {}): DirEntry => ({
  code, name: `Course ${code}`, creator: "Ann", description: "", holes: 9, par: 50, timer: 0, completed: 0, publishedAt: 1000, ...extra,
});

const course = (raw: Record<string, unknown> = {}) => {
  const r = generatedCourse({ creator: "Ann", holes: 9, ...raw }, actors, seededRng(7), "ABC123", 500);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

describe("course visibility", () => {
  it("courses are private unless made public; private and archived ones are never listed", () => {
    const c = course();
    expect(publicInfo(c, []).visibility).toBe("private");
    expect(directoryEntry(c, [])).toBeNull();
    const pub = setVisibility(c, "public", 2000);
    expect(directoryEntry(pub, [])).toMatchObject({ code: "ABC123", holes: 9, par: publicInfo(c, []).par, publishedAt: 2000 });
    expect(directoryEntry({ ...pub, archived: true }, [])).toBeNull();
    expect(setVisibility(c, "anything", 2000).visibility).toBe("private");
  });

  it("changing visibility keeps the code, holes and settings, and the first publish time", () => {
    const c = course({ timer: 60 });
    const pub = setVisibility(c, "public", 2000);
    const back = setVisibility(setVisibility(pub, "private", 3000), "public", 4000);
    for (const v of [pub, back]) {
      expect(v.code).toBe(c.code);
      expect(v.holes).toEqual(c.holes);
      expect(v.settings).toEqual(c.settings);
    }
    expect(back.publishedAt).toBe(2000);
  });
});

describe("public course directory", () => {
  it("searches by name, filters by holes and sorts by popularity or recency", () => {
    const d = new Directory(sqlite());
    d.upsert(entry("AAA111", { name: "Friday Links", completed: 5, publishedAt: 1 }));
    d.upsert(entry("BBB222", { name: "Sunday Eighteen", holes: 18, par: 100, completed: 9, publishedAt: 2 }));
    d.upsert(entry("CCC333", { name: "friday night", completed: 1, publishedAt: 3 }));
    expect(d.list({ sort: "popular" }).courses.map((c) => c.code)).toEqual(["BBB222", "AAA111", "CCC333"]);
    expect(d.list({ sort: "recent" }).courses.map((c) => c.code)).toEqual(["CCC333", "BBB222", "AAA111"]);
    expect(d.list({ q: "FRIDAY" }).courses.map((c) => c.code)).toEqual(["AAA111", "CCC333"]);
    expect(d.list({ holes: 18 }).courses.map((c) => c.code)).toEqual(["BBB222"]);
    expect(d.list({ q: "%" }).courses).toEqual([]);
  });

  it("updates in place and removes courses made private", () => {
    const d = new Directory(sqlite());
    d.upsert(entry("AAA111"));
    d.upsert(entry("AAA111", { name: "Renamed", completed: 3 }));
    expect(d.list({}).courses).toEqual([expect.objectContaining({ code: "AAA111", name: "Renamed", completed: 3 })]);
    d.remove("AAA111");
    expect(d.list({}).courses).toEqual([]);
  });
});

describe("actor categories", () => {
  it("draw starting and target actors only from the chosen category", async () => {
    const { withTags, inCategory, categoryOptions, MIN_CATEGORY_ACTORS } = await import("../src/engine/categories");
    const { generateCourse } = await import("../src/engine/course");
    const G = await import("../src/engine/game");
    const tagged = withTags(actors, {});
    const classic = inCategory(tagged, "classic");
    expect(classic.length).toBeGreaterThanOrEqual(MIN_CATEGORY_ACTORS);
    expect(classic.every((a) => a.era === "classic")).toBe(true);
    const names = new Set(classic.map((a) => a.name));
    const course = generateCourse(classic, "eighteen", "hard", seededRng(4));
    for (const h of course) expect(names.has(h.start) && names.has(h.target)).toBe(true);
    // Too-small or unknown categories fall back to everyone; only playable ones are offered.
    expect(inCategory(tagged, "superhero")).toBe(tagged);
    expect(inCategory(tagged, "nonsense")).toBe(tagged);
    expect(categoryOptions(tagged).map((c) => c.id)).toEqual(expect.arrayContaining(["all", "classic", "modern", "eighties-nineties"]));
    expect(categoryOptions(tagged).some((c) => c.id === "superhero")).toBe(false);
    // A room's category drives its random holes.
    const s = G.createState("ABCDE", G.sanitizeSettings({ mode: "nine", category: "classic" }), true, 0);
    G.addPlayer(s, "Ann", "p1", "t", 0);
    expect(G.startGame(s, "p1", tagged, seededRng(9), 0).ok).toBe(true);
    for (const h of s.course) expect(names.has(h.start) && names.has(h.target)).toBe(true);
    expect(G.sanitizeSettings({ mode: "nine" }).category).toBe("all");
  });
});
