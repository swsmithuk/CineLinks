import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { matchState } from "../src/engine/match";
import * as G from "../src/engine/game";
import { seededRng } from "../src/engine/course";
import { parseActorsCsv } from "../src/engine/actors";
import { readFileSync } from "node:fs";

const P: [{ id: string; name: string }, { id: string; name: string }] = [
  { id: "a", name: "Ann" },
  { id: "b", name: "Bob" },
];
const holes = (pairs: [number, number][]) => pairs.map(([a, b]) => ({ a, b }));

describe("match play scoring", () => {
  it("scores holes won, lost and halved, with the up/down status", () => {
    const m = matchState(P, holes([[4, 5], [6, 6], [7, 5]]), 9);
    expect(m.points).toEqual({ a: 1.5, b: 1.5 });
    expect(m.won).toEqual({ a: 1, b: 1 });
    expect(m.halved).toBe(1);
    expect(m.status).toBe("All square");
    expect(m.remaining).toBe(6);
    const m2 = matchState(P, holes([[4, 5], [4, 6], [6, 6]]), 9);
    expect(m2.status).toBe("Ann 2 up");
    expect(m2.result).toBeNull();
  });

  it("is decided once the lead exceeds the holes left, and later holes don't change it", () => {
    // Ann wins the first 6 of 9: decided at 5 up with 4 to play.
    const six = Array.from({ length: 6 }, () => [4, 5] as [number, number]);
    const m = matchState(P, holes(six), 9);
    expect(m.result).toEqual({ winner: "a", text: "Ann wins 5 & 4", decidedAt: 5 });
    const after = matchState(P, holes([...six, [9, 4], [9, 4], [9, 4]]), 9);
    expect(after.result!.text).toBe("Ann wins 5 & 4"); // Bob's late wins are played but can't change it
    expect(after.points).toEqual({ a: 6, b: 3 });
  });

  it("dormie, a 1-up finish, a halved match and incomplete holes", () => {
    const dormie = matchState(P, holes([[4, 5], [4, 5], [6, 6], [6, 6], [6, 6], [6, 6], [6, 6]]), 9);
    expect(dormie.status).toBe("Ann dormie 2");
    const oneUp = matchState(P, holes([[5, 6], [6, 6], [6, 6], [6, 6], [6, 6], [6, 6], [6, 6], [6, 6], [6, 6]]), 9);
    expect(oneUp.result!.text).toBe("Ann wins 1 up");
    const halved = matchState(P, holes([[5, 6], [6, 5], [6, 6], [6, 6], [6, 6], [6, 6], [6, 6], [6, 6], [6, 6]]), 9);
    expect(halved.result).toEqual({ winner: null, text: "Match halved", decidedAt: 9 });
    // The penalty (11) for an incomplete hole loses to any route; both incomplete is a half.
    expect(matchState(P, holes([[11, 9]]), 9).lead).toEqual({ id: "b", by: 1 });
    expect(matchState(P, holes([[11, 11]]), 9).halved).toBe(1);
  });

  it("is offered only to two-player golf rounds", () => {
    const { actors } = parseActorsCsv(readFileSync(fileURLToPath(new URL("../data/actors.csv", import.meta.url).href), "utf8"));
    const s = G.createState("ABCDE", G.sanitizeSettings({ mode: "nine", format: "match" }), false, 0);
    G.addPlayer(s, "Ann", "a", "t", 0);
    expect(G.startGame(s, "a", actors, seededRng(1), 0).ok).toBe(false);
    G.addPlayer(s, "Bob", "b", "t", 0);
    expect(G.startGame(s, "a", actors, seededRng(1), 0).ok).toBe(true);
    G.submitRoute(s, "a", [{ movie: "X", actor: s.course[0].target }], 1);
    G.giveUp(s, "b", 2);
    const v = G.viewFor(s, "a", new Set(), 3);
    expect(v.match!.status).toBe("Ann 1 up");
    expect(v.match!.holes[0]).toEqual({ number: 1, winner: "a", strokes: { a: 1, b: 11 } });
    expect(G.sanitizeSettings({ mode: "nine" }).format).toBe("stroke");
  });
});
