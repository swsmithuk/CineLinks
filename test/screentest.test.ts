import { describe, expect, it } from "vitest";
import pool from "../data/screen-test.json";
import { DAY_MS } from "../src/engine/config";
import { dailyNumber } from "../src/engine/course";
import { ST_EMPTY, ST_EPOCH, isSolved, stChoices, stNextAt, stNumber, stPhotoIndex, stReplay, stScramble, stSolution } from "../src/engine/screentest";
import { stPuzzle } from "../src/screentest";

const SIZE = pool.schedule.size;
// Solvable 5 × 5 boards (odd width) with the gap home have an even number of inversions.
const inversions = (b: number[]) => {
  const t = b.filter((x) => x !== ST_EMPTY);
  let n = 0;
  for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) if (t[i] > t[j]) n++;
  return n;
};

describe("The Daily Screen Test", () => {
  it("scrambles by legal slides only: every puzzle is solvable, well mixed and the same for everyone", () => {
    const seen = new Set<string>();
    for (let n = 1; n <= 400; n++) {
      const b = stScramble(n);
      expect(b.indexOf(ST_EMPTY)).toBe(ST_EMPTY);
      expect(inversions(b) % 2).toBe(0);
      expect(b.filter((t, i) => t !== ST_EMPTY && t !== i).length).toBeGreaterThanOrEqual(20);
      expect(stScramble(n)).toEqual(b);
      expect(stReplay(n, stSolution(n)).solved).toBe(true);
      seen.add(b.join());
    }
    expect(seen.size).toBe(400);
  });
  it("Standard (4 × 4) scrambles: solvable, well mixed, different every day, and not the Expert board", () => {
    const seen = new Set<string>();
    for (let n = 1; n <= 400; n++) {
      const b = stScramble(n, 4);
      expect(b).toHaveLength(16);
      expect(b.indexOf(15)).toBe(15);
      // Even width: with the gap on the bottom row, a solvable board has an even number of inversions.
      const t = b.filter((x) => x !== 15);
      let inv = 0;
      for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) if (t[i] > t[j]) inv++;
      expect(inv % 2).toBe(0);
      expect(b.filter((x, i) => x !== 15 && x !== i).length).toBeGreaterThanOrEqual(12);
      expect(stReplay(n, stSolution(n, 4), 4).solved).toBe(true);
      expect(stReplay(n, stSolution(n, 4), 5).solved).toBe(false);
      seen.add(b.join());
    }
    expect(seen.size).toBe(400);
    // Expert is unchanged by sizes (saved 5 × 5 rounds still replay), and the two sizes share the day's actor.
    expect(stScramble(1, 5)).toEqual(stScramble(1));
  });
  it("Easy (3 × 3) scrambles: solvable, well mixed and its own board", () => {
    const seen = new Set<string>();
    for (let n = 1; n <= 400; n++) {
      const b = stScramble(n, 3);
      expect(b).toHaveLength(9);
      expect(b.indexOf(8)).toBe(8);
      // Odd width with the gap home: a solvable board has an even number of inversions.
      const t = b.filter((x) => x !== 8);
      let inv = 0;
      for (let i = 0; i < t.length; i++) for (let j = i + 1; j < t.length; j++) if (t[i] > t[j]) inv++;
      expect(inv % 2).toBe(0);
      expect(b.filter((x, i) => x !== 8 && x !== i).length).toBeGreaterThanOrEqual(6);
      expect(stReplay(n, stSolution(n, 3), 3).solved).toBe(true);
      seen.add(b.join());
    }
    expect(seen.size).toBeGreaterThan(300); // only 20,160 solvable 3 × 3 boards with the gap home: some days share one
  });
  it("replays moves: illegal slides and unfinished rounds are not solved", () => {
    const sol = stSolution(3);
    expect(stReplay(3, sol)).toMatchObject({ valid: true, solved: true, count: sol.length });
    expect(stReplay(3, sol.slice(0, -1)).solved).toBe(false);
    // The gap starts bottom right: tiles above and to the left can slide in (D, R), nothing from below or the right.
    expect(stReplay(3, "U").valid).toBe(false);
    expect(stReplay(3, "L").valid).toBe(false);
    expect(stReplay(3, "DR").valid).toBe(true);
    expect(stReplay(3, "UX").valid).toBe(false);
    expect(stReplay(4, sol).solved).toBe(false); // another day's solution
    expect(isSolved(stReplay(3, sol).board)).toBe(true);
  });
  it("turns at UTC midnight: #1 on 25 December 2026", () => {
    expect(stNumber(ST_EPOCH)).toBe(1);
    expect(stNumber(ST_EPOCH + DAY_MS - 1)).toBe(1);
    expect(stNumber(ST_EPOCH + DAY_MS)).toBe(2);
    expect(stNextAt(ST_EPOCH + 5)).toBe(ST_EPOCH + DAY_MS);
  });
  it("shows every photo once before any repeats, never the same actor two days running", () => {
    const first = Array.from({ length: SIZE }, (_, i) => stPhotoIndex(i + 1, SIZE));
    expect(new Set(first).size).toBe(SIZE);
    const second = Array.from({ length: SIZE }, (_, i) => stPhotoIndex(SIZE + i + 1, SIZE));
    expect(new Set(second).size).toBe(SIZE);
    expect(second[0]).not.toBe(first[SIZE - 1]);
    for (let c = 1; c < 6; c++) expect(stPhotoIndex(c * SIZE + 1, SIZE)).not.toBe(stPhotoIndex(c * SIZE, SIZE));
    expect(stPhotoIndex(9, SIZE)).toBe(stPhotoIndex(9, SIZE));
  });
  it("is independent of the Daily Challenge: its own stream, not the Daily's actors", () => {
    // Different epochs and seeds: day numbers differ, and the pool order isn't the Daily's.
    expect(dailyNumber(ST_EPOCH)).not.toBe(stNumber(ST_EPOCH));
    const days = Array.from({ length: 30 }, (_, i) => stPuzzle(i + 1).photo.name);
    expect(new Set(days).size).toBe(30);
  });
  it("asks with four names: the actor and three others, of the same gender where known", () => {
    for (let n = 1; n <= 120; n++) {
      const { photo, choices } = stPuzzle(n);
      expect(choices).toHaveLength(4);
      expect(new Set(choices).size).toBe(4);
      expect(choices).toContain(photo.name);
      const g = (name: string) => pool.photos.find((p) => p.name === name)?.g;
      if (photo.g) for (const c of choices) expect(g(c)).toBe(photo.g);
      expect(stChoices(n, pool.photos.slice(0, SIZE), stPhotoIndex(n, SIZE))).toEqual(choices);
    }
  });
  it("uses only licensed library photos, with opaque file names and full attribution", () => {
    const credits = JSON.parse(require("node:fs").readFileSync(new URL("../assets/img/actors/credits.json", import.meta.url), "utf8"));
    const fs = require("node:fs");
    for (const p of pool.photos) {
      expect(p.id).toMatch(/^[0-9a-f]{12}$/);
      expect(credits[p.name]?.source).toBe(p.source);
      expect(p.attribution && p.licence && p.licenceUrl).toBeTruthy();
      expect(fs.existsSync(new URL(`../assets/img/st/${p.id}.webp`, import.meta.url))).toBe(true);
    }
    expect(fs.readdirSync(new URL("../assets/img/st/", import.meta.url)).length).toBe(pool.photos.length);
  });
});
