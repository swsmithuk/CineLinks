import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseActorsCsv } from "../src/engine/actors";
import { seededRng } from "../src/engine/course";
import { applyRecords, queueClosedHoles, recordsView } from "../src/engine/contrib";
import * as G from "../src/engine/game";

const { actors } = parseActorsCsv(readFileSync(fileURLToPath(new URL("../data/actors.csv", import.meta.url).href), "utf8"));

function room(players: number, timer = 0) {
  const s = G.createState("ABCDE", G.sanitizeSettings({ mode: "nine", timer }), players === 1, 1000);
  for (let i = 0; i < players; i++) G.addPlayer(s, `P${i}`, `p${i}`, "t", 1000, i === 0 ? "a".repeat(64) : undefined);
  G.startGame(s, "p0", actors, seededRng(1), 1000);
  return s;
}
const to = (s: G.GameState) => s.course[s.holeIndex].target;

describe("sending holes to the connection database", () => {
  it("records completed routes only, once each, with outcomes for every player", () => {
    const s = room(3);
    G.submitRoute(s, "p0", [{ movie: "Film", actor: to(s) }], 2000);
    G.giveUp(s, "p1", 2000);
    G.submitRoute(s, "p2", [{ movie: "A", actor: "Someone" }, { movie: "B", actor: to(s) }], 2000);
    expect(s.phase).toBe("reveal");
    expect(queueClosedHoles(s, 3000)).toBe(true);
    expect(queueClosedHoles(s, 3001)).toBe(false); // already queued
    const job = s.atlas!.queue[0];
    expect(job.routes.map((r) => r.steps.length)).toEqual([1, 2]);
    expect(job.outcomes.map((o) => o.status)).toEqual(["completed", "gave-up", "completed"]);
    expect(job.routes[0]).toMatchObject({ player: "a".repeat(64), mode: "live-nine", timed: false, ref: "room:ABCDE:1" });
    expect(job.routes[1].player).toBeNull(); // no device key, still recorded
    expect(new Set(job.routes.map((r) => r.id)).size).toBe(2);
  });

  it("shows each player their own records only, and never for open holes", () => {
    const s = room(2);
    G.submitRoute(s, "p0", [{ movie: "Film", actor: to(s) }], 2000);
    expect(recordsView(s, "p0")).toEqual({});
    G.submitRoute(s, "p1", [{ movie: "Film", actor: to(s) }], 2000);
    queueClosedHoles(s, 3000);
    const job = s.atlas!.queue.shift()!;
    const ach = { record: false, matched: false, personalBest: true, firstRoute: false, newConnections: 1 };
    applyRecords(s, job, {
      pair: null,
      results: Object.fromEntries(
        job.routes.map((r, i) => [r.id, { routeId: r.id, status: "unverified" as const, achievements: { ...ach, personalBest: i === 0 }, benchmarks: { personalBest: i + 1, record: { strokes: 1, provisional: true, timed: false }, shortest: { strokes: 1, provisional: true } } }]),
      ),
    });
    const v0 = recordsView(s, "p0")[1] as { mine: { personalBest: number; achievements: { personalBest: boolean } }; record: { strokes: number }; status: Record<string, string> };
    const v1 = recordsView(s, "p1")[1] as typeof v0;
    expect(v0.mine.achievements.personalBest).toBe(true);
    expect(v1.mine.achievements.personalBest).toBe(false);
    expect(v0.record.strokes).toBe(1);
    expect(Object.keys(v0.status)).toEqual(["p0", "p1"]);
    // The view never carries device key hashes.
    expect(JSON.stringify(G.viewFor(s, "p1", new Set(), 4000))).not.toContain("a".repeat(64));
  });

  it("tells the database when the host rejects a route, and when that is reversed", () => {
    const s = room(2);
    G.submitRoute(s, "p0", [{ movie: "Film", actor: to(s) }], 2000);
    G.submitRoute(s, "p1", [{ movie: "Film", actor: to(s) }], 2000);
    G.dispute(s, "p0", "p1");
    G.resolveDispute(s, "p0", "p1", "rejected");
    expect(s.atlas!.disputes[0]).toMatchObject({ players: ["a".repeat(64)] });
    expect(s.atlas!.disputes[0].routeId).toMatch(/:p1$/);
    G.resolveDispute(s, "p0", "p1", "upheld");
    expect(s.atlas!.disputes[1]).toMatchObject({ restore: true });
    G.resolveDispute(s, "p0", "p1", "bogus");
    expect(s.atlas!.disputes).toHaveLength(2);
  });

  it("labels daily, course and solo modes", () => {
    const s = room(1, 60);
    G.submitRoute(s, "p0", [{ movie: "Film", actor: to(s) }], 2000);
    queueClosedHoles(s, 3000);
    expect(s.atlas!.queue[0].routes[0]).toMatchObject({ mode: "nine", timed: true });
  });
});
