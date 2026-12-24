import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { Atlas, type RouteSubmission, type Sql } from "../src/engine/atlas";
import { CreditGraph } from "../src/engine/graph";
import { movieKey, actorKey } from "../src/engine/normalize";

function sqlite(): Sql {
  const db = new DatabaseSync(":memory:");
  return {
    exec(q, ...p) {
      const stmt = db.prepare(q);
      const rows = stmt.all(...(p as never[])) as Record<string, unknown>[];
      return { toArray: () => rows.map((r) => ({ ...r })) };
    },
  };
}

const atlas = () => new Atlas(sqlite(), ["Tom Cruise", "Kevin Bacon", "Tom Hanks", "Robert Downey Jr.", "Dwayne Johnson"]);

let n = 0;
function route(start: string, target: string, steps: [string, string][], extra: Partial<RouteSubmission> = {}): RouteSubmission {
  return {
    id: `r${++n}`,
    player: "p1",
    start,
    target,
    par: 6,
    steps: steps.map(([movie, actor]) => ({ movie, actor })),
    mode: "nine",
    timed: false,
    ref: "room:TEST",
    at: 1_000_000 + n,
    ...extra,
  };
}

describe("normalisation", () => {
  it("treats cosmetic differences as the same name", () => {
    expect(actorKey("  robert downey jr ")).toBe(actorKey("Robert Downey Jr."));
    expect(actorKey("Penélope Cruz")).toBe(actorKey("Penelope Cruz"));
    expect(movieKey("The Matrix").key).toBe(movieKey("matrix").key);
    expect(movieKey("Matrix, The").key).toBe(movieKey("The Matrix").key);
    expect(movieKey("Rocky II").key).toBe(movieKey("Rocky 2").key);
    expect(movieKey("Back to the Future Part II").key).toBe(movieKey("Back to the Future 2").key);
    expect(movieKey("I, Robot").key).toBe("i robot");
  });

  it("keeps a release year so same-titled films stay apart", () => {
    expect(movieKey("Heat (1995)")).toMatchObject({ key: "heat", year: 1995, title: "Heat" });
    expect(movieKey("Heat").year).toBe(0);
  });

  it("uses aliases and the curated spelling", () => {
    const a = atlas();
    expect(a.actorId("the rock", 1)).toBe(a.actorId("Dwayne Johnson", 1));
    expect(a.actorId("tom cruise", 1)).toBe(a.actorId("Tom Cruise", 1));
    // A year-less title joins the single dated film, but never guesses between two.
    const heat = a.movieId("Heat (1995)", 1);
    expect(a.movieId("Heat", 1)).toBe(heat);
    a.movieId("Heat (1986)", 1);
    expect(a.movieId("heat", 2)).not.toBe(heat);
  });
});

describe("recording routes", () => {
  it("stores a route and splits it into bidirectional connections", () => {
    const a = atlas();
    const res = a.ingest(route("Tom Cruise", "Tom Hanks", [["A Few Good Men", "Kevin Bacon"], ["Apollo 13", "Tom Hanks"]]))!;
    expect(res.achievements.firstRoute).toBe(true);
    expect(res.achievements.newConnections).toBe(2);
    expect(res.status).toBe("unverified");
    // The reverse direction is the same pairing and uses the same connections.
    const back = a.ingest(route("Tom Hanks", "Tom Cruise", [["apollo 13", "kevin bacon"], ["few good men", "tom cruise"]], { player: "p2" }))!;
    expect(back.achievements.firstRoute).toBe(false);
    expect(back.achievements.newConnections).toBe(0);
    expect(back.achievements.matched).toBe(true);
    // Two different players now back every credit.
    expect(back.status).toBe("corroborated");
    expect(a.insights().totals).toMatchObject({ connections: 2, credits: 4, routes: 2, movies: 2 });
  });

  it("ignores repeats of the same submission (retries, reconnections)", () => {
    const a = atlas();
    const r = route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]]);
    const first = a.ingest(r)!;
    const again = a.ingest(r)!;
    expect(again.duplicate).toBe(true);
    expect(again.achievements).toEqual(first.achievements);
    expect(a.insights().totals.routes).toBe(1);
    // The same player submitting the same connection again never corroborates it.
    a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]]));
    expect(a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]]))!.status).toBe("unverified");
  });

  it("refuses routes that do not finish on the target", () => {
    const a = atlas();
    expect(a.ingest(route("Tom Cruise", "Tom Hanks", [["Top Gun", "Val Kilmer"]]))).toBeNull();
    expect(a.insights().totals.credits).toBe(0);
  });

  it("tracks personal bests and community records, separately for timed rounds", () => {
    const a = atlas();
    const long: [string, string][] = [["Top Gun", "Val Kilmer"], ["Heat", "Al Pacino"], ["Heat", "Robert De Niro"], ["Sleepers", "Kevin Bacon"]];
    a.ingest(route("Tom Cruise", "Kevin Bacon", long));
    const shorter = a.ingest(route("Tom Cruise", "Kevin Bacon", [["Top Gun", "Val Kilmer"], ["Heat", "Robert De Niro"], ["Sleepers", "Kevin Bacon"]]))!;
    expect(shorter.achievements).toMatchObject({ personalBest: true, record: true });
    expect(shorter.benchmarks.personalBest).toBe(3);
    expect(shorter.benchmarks.record).toMatchObject({ strokes: 3, provisional: true, timed: false });
    // A timed round starts its own record.
    const t = a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]], { timed: true, player: "p9" }))!;
    expect(t.achievements.record).toBe(true);
    expect(t.benchmarks.record).toMatchObject({ strokes: 1, timed: true });
    expect(t.benchmarks.personalBest).toBe(1);
  });

  it("limits how many routes one player can add in a day", async () => {
    const { DAILY_ROUTE_LIMIT } = await import("../src/engine/atlas");
    const a = atlas();
    for (let i = 0; i < DAILY_ROUTE_LIMIT; i++) a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]], { at: 5_000_000 + i }));
    const over = a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]], { at: 5_000_000 + DAILY_ROUTE_LIMIT }))!;
    expect(over.limited).toBe(true);
  });
});

describe("shortest known route", () => {
  it("combines connections from different games", () => {
    const a = atlas();
    a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]]));
    a.ingest(route("Kevin Bacon", "Tom Hanks", [["Apollo 13", "Tom Hanks"]], { player: "p2" }));
    // Nobody has played Cruise to Hanks, but the database can join the two.
    const path = a.shortestRoute("Tom Cruise", "Tom Hanks")!;
    expect(path.steps.map((s) => s.actor)).toEqual(["Kevin Bacon", "Tom Hanks"]);
    expect(path.status).toBe("unverified");
    // And the other way round.
    expect(a.shortestRoute("Tom Hanks", "Tom Cruise")!.steps.map((s) => s.actor)).toEqual(["Kevin Bacon", "Tom Cruise"]);
    // Benchmarks use it even though no route for the pair exists.
    expect(a.benchmarksFor("Tom Cruise", "Tom Hanks", false, "p1")).toMatchObject({ record: null, shortest: { strokes: 2 } });
  });

  it("shows only genuine credits: in the reference casts, or verified by review", () => {
    const ref = [{ actor: "Tom Cruise", title: "A Few Good Men", year: 1992 }, { actor: "Kevin Bacon", title: "A Few Good Men", year: 1992 }];
    const a = new Atlas(sqlite(), ["Tom Cruise", "Kevin Bacon", "Tom Hanks"], ref);
    a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]]));
    // Placeholder-style test traffic: recorded as played, never shown as a route.
    a.ingest(route("Tom Cruise", "Tom Hanks", [["D Film 1", "D Costar 1"], ["D Film 2", "Tom Hanks"]], { player: "p2" }));
    a.ingest(route("Tom Cruise", "Tom Hanks", [["D Film 1", "D Costar 1"], ["D Film 2", "Tom Hanks"]], { player: "p3" }));
    expect(a.shortestRoute("Tom Cruise", "Kevin Bacon")!.steps.map((s) => s.movie)).toEqual(["A Few Good Men"]);
    expect(a.shortestRoute("Tom Cruise", "Tom Hanks")).toBeNull();
    expect(a.benchmarksFor("Tom Cruise", "Tom Hanks", false, "p1")?.shortest).toBeNull();
    // A reviewer can confirm a credit the reference doesn't have.
    a.ingest(route("Kevin Bacon", "Tom Hanks", [["Apollo 13", "Tom Hanks"]], { player: "p4" }));
    expect(a.shortestRoute("Kevin Bacon", "Tom Hanks")).toBeNull();
    a.review("Kevin Bacon", "Apollo 13", "verified");
    a.review("Tom Hanks", "Apollo 13", "verified");
    expect(a.shortestRoute("Tom Cruise", "Tom Hanks")!.steps.map((s) => s.actor)).toEqual(["Kevin Bacon", "Tom Hanks"]);
  });

  it("finds credits shared through a movie, not just whole connections", () => {
    const a = atlas();
    a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]]));
    a.ingest(route("Demi Moore", "Jack Nicholson", [["A Few Good Men", "Jack Nicholson"]]));
    // Cruise and Nicholson were never paired, but both are credited in the same film.
    expect(a.shortestRoute("Tom Cruise", "Jack Nicholson")!.steps).toHaveLength(1);
  });

  it("reports actors with no known route", () => {
    const a = atlas();
    a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]]));
    a.ingest(route("Meryl Streep", "Tom Hanks", [["The Post", "Tom Hanks"]]));
    expect(a.shortestRoute("Tom Cruise", "Tom Hanks")).toBeNull();
    expect(a.shortestRoute("Nobody Known", "Tom Hanks")).toBeNull();
  });

  it("leaves out disputed and rejected connections, and records follow", () => {
    const a = atlas();
    const bad = a.ingest(route("Tom Cruise", "Tom Hanks", [["Top Gun", "Tom Hanks"]]))!;
    a.ingest(route("Tom Cruise", "Tom Hanks", [["A Few Good Men", "Kevin Bacon"], ["Apollo 13", "Tom Hanks"]], { player: "p2" }));
    expect(a.shortestRoute("Tom Cruise", "Tom Hanks")!.steps).toHaveLength(1);
    expect(a.benchmarksFor("Tom Cruise", "Tom Hanks", false, null)!.record!.strokes).toBe(1);
    // The host rejects the one-stroke route: Hanks was not in Top Gun.
    a.dispute(bad.routeId, ["host"], 2_000_000);
    expect(a.shortestRoute("Tom Cruise", "Tom Hanks")!.steps).toHaveLength(2);
    expect(a.benchmarksFor("Tom Cruise", "Tom Hanks", false, null)!.record!.strokes).toBe(2);
    expect(a.benchmarksFor("Tom Cruise", "Tom Hanks", false, "p1")!.personalBest).toBeNull();
    // A reviewer confirms the credit is wrong; then reverses it.
    expect(a.review("Tom Hanks", "Top Gun", "rejected")).toBe(true);
    expect(a.insights().creditStatus.rejected).toBe(1);
    a.review("Tom Hanks", "Top Gun", "verified");
    a.review("Tom Cruise", "Top Gun", "verified");
    a.restore(bad.routeId);
    expect(a.shortestRoute("Tom Cruise", "Tom Hanks")).toMatchObject({ status: "verified" });
  });

  it("does not let one disputer sink a well-corroborated credit", () => {
    const a = atlas();
    for (const p of ["p1", "p2", "p3"]) a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]], { player: p }));
    const r = a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]], { player: "p4" }))!;
    a.dispute(r.routeId, ["troll"], 3_000_000);
    expect(a.shortestRoute("Tom Cruise", "Kevin Bacon")!.status).toBe("corroborated");
  });

  it("graph search returns a shortest path on a larger graph", () => {
    const g = new CreditGraph();
    // A chain 1-2-3-4-5-6 through movies 101..105, plus a shortcut 2-5 via 200.
    for (let i = 1; i <= 5; i++) {
      g.add(i, 100 + i);
      g.add(i + 1, 100 + i);
    }
    expect(g.shortest(1, 6)!.length).toBe(5);
    g.add(2, 200);
    g.add(5, 200);
    const p = g.shortest(1, 6)!;
    expect(p.map((s) => s.actor)).toEqual([2, 5, 6]);
    expect(g.shortest(6, 1)!.map((s) => s.actor)).toEqual([5, 2, 1]);
    expect(g.shortest(1, 99)).toBeNull();
    expect(g.shortest(1, 6, 2)).toBeNull(); // beyond the stroke limit
  });

  it("tallies a player's records and contributions", () => {
    const a = atlas();
    a.ingest(route("Tom Cruise", "Kevin Bacon", [["Top Gun", "Val Kilmer"], ["Heat", "Kevin Bacon"]]));
    a.ingest(route("Tom Cruise", "Kevin Bacon", [["A Few Good Men", "Kevin Bacon"]]));
    a.ingest(route("Kevin Bacon", "Tom Cruise", [["A Few Good Men", "Tom Cruise"]], { player: "p2" }));
    expect(a.playerSummary("p1")).toMatchObject({ routes: 2, connections: 3, personalBests: 1, recordsSet: 1, recordsHeld: 1, firstRoutes: 1, newConnections: 3 });
    expect(a.playerSummary("p2")).toMatchObject({ recordsMatched: 1, recordsHeld: 1, newConnections: 0 });
  });

  it("records outcomes for completion and give-up rates", () => {
    const a = atlas();
    for (const [i, status] of (["completed", "gave-up", "incomplete"] as const).entries())
      a.recordOutcome({ id: "o" + i, player: "p" + i, start: "Tom Cruise", target: "Kevin Bacon", par: 6, status, strokes: status === "completed" ? 3 : 11, mode: "nine", timed: false, at: 1 });
    a.recordOutcome({ id: "o0", player: "p0", start: "Tom Cruise", target: "Kevin Bacon", par: 6, status: "completed", strokes: 3, mode: "nine", timed: false, at: 1 });
    const ins = a.insights();
    expect(ins.totals.outcomes).toBe(3);
    expect(ins.hardestPairs[0]).toMatchObject({ plays: 3, completed: 1, gave_up: 1, avg_strokes: 3 });
  });
});
