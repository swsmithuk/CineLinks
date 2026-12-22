import { describe, expect, it } from "vitest";
import { cleanImport } from "../src/accounts";
import { seededRng } from "../src/engine/course";
import * as G from "../src/engine/game";
import { gameRecord } from "../src/engine/results";
import { parseActorsCsv } from "../src/engine/actors";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { actors } = parseActorsCsv(readFileSync(fileURLToPath(new URL("../data/actors.csv", import.meta.url).href), "utf8"));

describe("result records for accounts", () => {
  it("builds a golf round record only when it is final, with a stable attempt key", () => {
    const s = G.createState("ABCDE", { mode: "nine", difficulty: "medium", timer: 0 }, false, 0);
    const ids = ["a", "b"].map((k, i) => { const r = G.addPlayer(s, `P${i}`, k, `t${i}`, 0); return r.ok ? r.player.id : ""; });
    G.startGame(s, ids[0], actors, seededRng(7), 1000);
    expect(gameRecord(s, ids[0])).toBeNull(); // nothing final yet
    expect(gameRecord(s, "stranger")).toBeNull();
    for (let h = 0; h < 9; h++) {
      const target = G.currentHole(s)!.target;
      G.saveRoute(s, ids[0], [{ movie: "M", actor: "X" }, { movie: "N", actor: target }]);
      G.submitRoute(s, ids[0], undefined, 2000 + h);
      G.giveUp(s, ids[1], 2000 + h);
      if (h === 8) expect(gameRecord(s, ids[0])).toBeNull(); // last reveal: not final until the host closes the round
      G.advance(s, ids[0], 3000 + h);
    }
    const r = gameRecord(s, ids[0], { now: 9999 })!;
    expect(r).toMatchObject({ mode: "live_golf", hole_count: 9, strokes: 18, completed: true, rank: 1, players: 2 });
    expect(r.holes).toHaveLength(9);
    expect(gameRecord(s, ids[0], { now: 1 })!.attempt_key).toBe(r.attempt_key);
    expect(gameRecord(s, ids[1])!.attempt_key).not.toBe(r.attempt_key);
    expect(JSON.stringify(r)).not.toContain("t0"); // no tokens or routes
  });

  it("bounds and filters a device's progress before import", () => {
    const c = cleanImport({
      stats: { completed: 1e9, birdies: -5, eagles: 2, albatrosses: 1, condors: "x", rounds: 3.7 },
      daily: { maxStreak: 9e9, results: { "12": { strokes: 99, par: 5, completed: true }, bad: {}, "13": "x" } },
      achievements: ["birdie", "DROP TABLE", "x".repeat(60), 7],
      profile: { nickname: "n".repeat(50) },
    });
    expect(c.stats).toMatchObject({ completed: 20000, birdies: 0, eagles: 3, rounds: 3, dailies: 1 });
    expect(c.daily.results).toEqual({ "12": { strokes: 11, par: 5, completed: true } });
    expect(c.daily.maxStreak).toBe(3650);
    expect(c.achievements).toEqual(["birdie"]);
    expect(c.profile.nickname).toHaveLength(30);
    expect(cleanImport(null).stats.completed).toBe(0);
  });
});
