import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseActorsCsv } from "../src/engine/actors";
import { seededRng } from "../src/engine/course";
import * as G from "../src/engine/game";

const { actors } = parseActorsCsv(readFileSync(fileURLToPath(new URL("../data/actors.csv", import.meta.url).href), "utf8"));
const route = (s: G.GameState) => [{ movie: "Some Film", actor: s.course[0].target }];

function duel(style: G.DuelStyle, players: number, timer = 0) {
  const s = G.createState("ABCDE", G.sanitizeSettings({ mode: "quick", timer }), false, 0);
  s.duel = { style, players };
  G.addPlayer(s, "Ann", "a", "t", 0);
  expect(G.startGame(s, "a", actors, seededRng(3), 0).ok).toBe(true);
  return s;
}

describe("Quick Duel (turn-based)", () => {
  it("hides the pairing until a player starts, then waits for the full duel", () => {
    const s = duel("async", 2);
    const before = G.viewFor(s, "a", new Set(), 10);
    expect(before.current!.start).toBe("");
    expect(before.current!.turn).toEqual({ begun: false });
    expect(G.submitRoute(s, "a", route(s), 10).ok).toBe(false); // must start first
    G.beginTurn(s, "a", 100);
    expect(G.viewFor(s, "a", new Set(), 110).current!.start).toBe(s.course[0].start);
    expect(G.submitRoute(s, "a", route(s), 200).ok).toBe(true);
    expect(s.phase).toBe("playing"); // still waiting for the second player
    // A late joiner, by link, while the hole is open; the third is refused.
    expect(G.addPlayer(s, "Bob", "b", "t", 300).ok).toBe(true);
    expect(G.addPlayer(s, "Cy", "c", "t", 300).ok).toBe(false);
    const bobView = G.viewFor(s, "b", new Set(), 310);
    expect(bobView.players.find((p) => p.id === "a")!.status).toBe("submitted");
    expect(Object.keys(bobView.results)).toHaveLength(0); // nothing revealed yet
    G.beginTurn(s, "b", 1000);
    G.giveUp(s, "b", 1100);
    expect(s.phase).toBe("reveal");
    expect(G.leaderboard(s)[0].name).toBe("Ann");
  });

  it("gives every player the same clock, from their own start", () => {
    const s = duel("pass", 2, 60);
    G.addPlayer(s, "Bob", "b", "t", 0);
    expect(s.deadline).toBeNull();
    G.beginTurn(s, "a", 1000);
    expect(G.viewFor(s, "a", new Set(), 1000).current!.deadline).toBe(61_000);
    expect(G.nextDeadline(s)).toBe(61_000);
    expect(G.onDeadline(s, 61_000)).toBe(true); // Ann ran out: penalty, hole stays open for Bob
    expect(s.submissions.a.status).toBe("incomplete");
    expect(s.phase).toBe("playing");
    G.beginTurn(s, "b", 500_000);
    expect(G.nextDeadline(s)).toBe(560_000);
    G.submitRoute(s, "b", route(s), 510_000);
    expect(s.phase).toBe("reveal");
    // A rematch: a new pairing, everyone's clock reset.
    expect(G.nextChallenge(s, "a", actors, seededRng(5), 600_000, { kind: "random" }).ok).toBe(true);
    expect(G.viewFor(s, "b", new Set(), 600_000).current!.turn).toEqual({ begun: false });
  });

  it("live duels play together as before", () => {
    const s = duel("live", 2, 60);
    expect(s.deadline).toBe(60_000);
    expect(G.beginTurn(s, "a", 0).ok).toBe(false);
    expect(G.viewFor(s, "a", new Set(), 0).current!.start).toBe(s.course[0].start);
  });
});
