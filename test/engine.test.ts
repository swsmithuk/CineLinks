import { fileURLToPath } from "node:url";
import retired from "../data/retired-actors.json";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeName, parseActorsCsv } from "../src/engine/actors";
import { AWAY_GRACE_MS, COURSE_PARS, DAILY_PARS, RULES, scoreName } from "../src/engine/config";
import { dailyHole, dailyNumber, dailyPool, generateCourse, nextDailyAt, seededRng } from "../src/engine/course";
import * as G from "../src/engine/game";
import { gameRecord } from "../src/engine/results";
import { courseBoard } from "../src/engine/courses";
import { checkRoute } from "../src/engine/route";
import { withTags } from "../src/engine/categories";

const { actors, errors } = parseActorsCsv(readFileSync(fileURLToPath(new URL("../data/actors.csv", import.meta.url).href), "utf8"));

describe("actor dataset", () => {
  it("parses cleanly with every tier represented", () => {
    expect(errors).toEqual([]);
    expect(actors.length).toBeGreaterThan(500);
    for (const t of ["A", "B", "C", "D"]) expect(actors.some((a) => a.tier === t)).toBe(true);
  });
  it("normalises names loosely", () => {
    expect(normalizeName("Penélope Cruz")).toBe(normalizeName("penelope  cruz"));
    expect(normalizeName("Robert Downey Jr.")).toBe(normalizeName("robert downey jr"));
  });
});

describe("course generation", () => {
  it("builds par-50 nine-hole and par-100 eighteen-hole courses", () => {
    expect(COURSE_PARS.nine.reduce((a: number, b) => a + b, 0)).toBe(50);
    expect(COURSE_PARS.eighteen.reduce((a: number, b) => a + b, 0)).toBe(100);
    for (let seed = 1; seed <= 50; seed++) {
      const nine = generateCourse(actors, "nine", "medium", seededRng(seed));
      expect(nine).toHaveLength(9);
      expect(nine.reduce((n, h) => n + h.par, 0)).toBe(50);
      const eighteen = generateCourse(actors, "eighteen", "hard", seededRng(seed));
      expect(eighteen.reduce((n, h) => n + h.par, 0)).toBe(100);
    }
  });

  it("chains holes and never repeats an actor", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const c = generateCourse(actors, "eighteen", "medium", seededRng(seed));
      const names = [c[0].start, ...c.map((h) => h.target)];
      expect(new Set(names).size).toBe(names.length);
      c.forEach((h, i) => {
        expect(h.start).not.toBe(h.target);
        if (i > 0) expect(h.start).toBe(c[i - 1].target);
      });
    }
  });

  it("draws actors to match the difficulty", () => {
    const info = new Map(actors.map((a) => [a.name, a]));
    const stats = (d: "easy" | "medium" | "hard") => {
      let n = 0, mainstream = 0, deep = 0, classic = 0, modern = 0;
      for (let seed = 1; seed <= 150; seed++)
        for (const h of generateCourse(actors, "eighteen", d, seededRng(seed))) {
          const a = info.get(h.target)!;
          n++;
          if (a.tier === "A" || a.tier === "B") mainstream++;
          if (a.tier === "C" || a.tier === "D") deep++;
          if (a.era === "classic") classic++;
          if (a.era === "modern") modern++;
        }
      return { mainstream: mainstream / n, deep: deep / n, classic: classic / n, modern: modern / n };
    };
    const easy = stats("easy"), medium = stats("medium"), hard = stats("hard");
    // Easy: only well-known names, and no classic-era actors.
    expect(easy.deep).toBe(0);
    expect(easy.classic).toBe(0);
    expect(easy.modern).toBeGreaterThan(0.55);
    // Each step adds older and lesser-known actors...
    expect(medium.deep).toBeGreaterThan(easy.deep);
    expect(hard.deep).toBeGreaterThan(medium.deep);
    expect(hard.classic).toBeGreaterThan(medium.classic);
    // ...but hard is still mostly mainstream, so it stays fun.
    expect(hard.mainstream).toBeGreaterThan(0.55);
  });

  it("leans par-4 holes towards household names", () => {
    const tierOf = new Map(actors.map((a) => [a.name, a.tier]));
    let par4A = 0, par4 = 0, par7A = 0, par7 = 0;
    for (let seed = 1; seed <= 300; seed++) {
      for (const h of generateCourse(actors, "eighteen", "medium", seededRng(seed))) {
        if (h.par === 4) { par4++; if (tierOf.get(h.target) === "A") par4A++; }
        if (h.par === 7) { par7++; if (tierOf.get(h.target) === "A") par7A++; }
      }
    }
    expect(par4A / par4).toBeGreaterThan(par7A / par7 + 0.2);
  });

  it("shuffles hole order", () => {
    const orders = new Set<string>();
    for (let seed = 1; seed <= 20; seed++)
      orders.add(generateCourse(actors, "nine", "medium", seededRng(seed)).map((h) => h.par).join(""));
    expect(orders.size).toBeGreaterThan(5);
  });
});

describe("routes and scoring", () => {
  const route = [
    { movie: "A Few Good Men", actor: "Kevin Bacon" },
    { movie: "Apollo 13", actor: "tom hanks" },
  ];
  it("accepts a route ending on the target (case-insensitive)", () => {
    const r = checkRoute(route, "Tom Hanks");
    expect(r.ok && r.complete && r.strokes).toBe(2);
  });
  it("flags incomplete and invalid routes", () => {
    const r = checkRoute(route.slice(0, 1), "Tom Hanks");
    expect(r.ok && r.complete).toBe(false);
    expect(checkRoute([], "x").ok).toBe(false);
    expect(checkRoute([{ movie: "", actor: "x" }], "x").ok).toBe(false);
    expect(checkRoute("nope", "x").ok).toBe(false);
    const long = Array.from({ length: RULES.maxConnections + 1 }, () => ({ movie: "m", actor: "a" }));
    expect(checkRoute(long, "a").ok).toBe(false);
  });
  it("names scores like golf, with par 6 as standard", () => {
    expect(scoreName(1, 6, true)).toBe("Hole in one");
    expect(scoreName(1, 4, true)).toBe("Hole in one"); // beats "albatross"
    expect(scoreName(2, 6, true)).toBe("Condor");
    expect(scoreName(2, 5, true)).toBe("Albatross");
    expect(scoreName(10, 6, true)).toBe("Quadruple bogey");
    expect(scoreName(11, 6, true)).toBe("5 over par");
    expect(scoreName(3, 6, true)).toBe("Albatross");
    expect(scoreName(4, 6, true)).toBe("Eagle");
    expect(scoreName(5, 6, true)).toBe("Birdie");
    expect(scoreName(6, 6, true)).toBe("Par");
    expect(scoreName(7, 6, true)).toBe("Bogey");
    expect(scoreName(8, 6, true)).toBe("Double bogey");
    expect(scoreName(11, 6, false)).toBe("Incomplete");
  });
});

describe("game engine", () => {
  function setup(players = 3, timer = 0) {
    const s = G.createState("ABCDE", { mode: "nine", difficulty: "medium", timer }, false, 0);
    const ids: string[] = [];
    for (let i = 0; i < players; i++) {
      const r = G.addPlayer(s, `P${i}`, `p${i}`, `t${i}`, 0);
      if (r.ok) ids.push(r.player.id);
    }
    expect(G.startGame(s, ids[0], actors, seededRng(7), 1000).ok).toBe(true);
    return { s, ids };
  }
  const finish = (s: G.GameState, n: number) => {
    const target = G.currentHole(s)!.target;
    return [
      ...Array.from({ length: n - 1 }, (_, i) => ({ movie: `Movie ${i}`, actor: `Actor ${i}` })),
      { movie: "Last Movie", actor: target },
    ];
  };

  it("makes the first player host and rejects non-host actions", () => {
    const s = G.createState("ABCDE", G.defaultSettings(), false, 0);
    G.addPlayer(s, "Ann", "a", "t", 0);
    G.addPlayer(s, "Ann", "b", "t", 0);
    expect(s.hostId).toBe("a");
    expect(s.players[1].name).toBe("Ann 2");
    expect(G.startGame(s, "b", actors, seededRng(1), 0).ok).toBe(false);
    expect(G.updateSettings(s, "a", { mode: "eighteen", timer: 60 }).ok).toBe(true);
    expect(s.settings).toMatchObject({ mode: "eighteen", timer: 60 });
    expect(G.updateSettings(s, "a", { timer: 999 }).ok).toBe(true);
    expect(s.settings.timer).toBe(60);
  });

  it("hides future holes and other players' routes until the reveal", () => {
    const { s, ids } = setup();
    G.saveRoute(s, ids[0], finish(s, 4));
    G.submitRoute(s, ids[0], undefined, 2000);
    const v = G.viewFor(s, ids[1], new Set(ids), 2000);
    expect(v.holes).toHaveLength(1);
    expect(JSON.stringify(v)).not.toContain(s.course[1].target);
    expect(JSON.stringify(v)).not.toContain("Movie 0");
    expect(v.players.find((p) => p.id === ids[0])!.submitted).toBe(true);
    expect(v.results).toEqual({});
  });

  it("keeps the best saved route, locks submissions and reveals when all are in", () => {
    const { s, ids } = setup();
    expect(G.saveRoute(s, ids[0], finish(s, 5)).ok).toBe(true);
    expect(G.saveRoute(s, ids[0], finish(s, 7)).ok).toBe(true);
    expect(s.drafts[ids[0]]).toHaveLength(5);
    expect(G.saveRoute(s, ids[0], [{ movie: "x", actor: "not the target" }]).ok).toBe(false);
    expect(G.submitRoute(s, ids[0], undefined, 2000).ok).toBe(true);
    expect(G.submitRoute(s, ids[0], finish(s, 2), 2000).ok).toBe(false); // locked
    expect(G.submitRoute(s, ids[1], finish(s, 3), 2000).ok).toBe(true);
    expect(s.phase).toBe("playing");
    expect(G.giveUp(s, ids[2], 2000).ok).toBe(true);
    expect(s.phase).toBe("reveal");
    const strokes = G.leaderboard(s).map((r) => [r.id, r.strokes]);
    expect(strokes).toEqual([[ids[1], 3], [ids[0], 5], [ids[2], RULES.incompletePenalty]]);
  });

  it("auto-submits the best saved route when the timer runs out", () => {
    const { s, ids } = setup(2, 30);
    expect(s.deadline).toBe(1000 + 30_000);
    G.saveRoute(s, ids[0], finish(s, 6));
    expect(G.onDeadline(s, 20_000)).toBe(false);
    expect(G.onDeadline(s, 31_000)).toBe(true);
    expect(s.results[0][ids[0]]).toMatchObject({ status: "completed", strokes: 6, auto: true });
    expect(s.results[0][ids[1]]).toMatchObject({ status: "incomplete", strokes: RULES.incompletePenalty });
  });

  it("lets the host resolve disputes before advancing", () => {
    const { s, ids } = setup(2);
    G.submitRoute(s, ids[0], finish(s, 2), 2000);
    G.submitRoute(s, ids[1], finish(s, 4), 2000);
    expect(G.dispute(s, ids[1], ids[0]).ok).toBe(true);
    expect(s.results[0][ids[0]].disputedBy).toEqual([ids[1]]);
    expect(G.resolveDispute(s, ids[1], ids[0], "rejected").ok).toBe(false); // not host
    expect(G.resolveDispute(s, ids[0], ids[0], "rejected").ok).toBe(true);
    expect(G.leaderboard(s)[0].id).toBe(ids[1]);
    expect(G.resolveDispute(s, ids[0], ids[0], "adjusted", 3).ok).toBe(true);
    expect(G.leaderboard(s).find((r) => r.id === ids[0])!.strokes).toBe(3);
  });

  it("chains holes, finishes the course and can play again", () => {
    const { s, ids } = setup(2);
    for (let h = 0; h < 9; h++) {
      expect(s.phase).toBe("playing");
      if (h > 0) expect(G.currentHole(s)!.start).toBe(s.course[h - 1].target);
      G.submitRoute(s, ids[0], finish(s, 3), 0);
      G.submitRoute(s, ids[1], finish(s, 6), 0);
      expect(G.advance(s, ids[0], 0).ok).toBe(true);
    }
    expect(s.phase).toBe("finished");
    const lb = G.leaderboard(s);
    expect(lb[0]).toMatchObject({ id: ids[0], strokes: 27, toPar: -23 });
    expect(lb[1]).toMatchObject({ strokes: 54, toPar: 4 });
    expect(G.playAgain(s, ids[0]).ok).toBe(true);
    expect(s.phase).toBe("lobby");
    expect(s.round).toBe(2);
  });

  it("lets the host remove a stuck player and close the hole", () => {
    const { s, ids } = setup(3);
    G.submitRoute(s, ids[0], finish(s, 3), 0);
    G.submitRoute(s, ids[1], finish(s, 3), 0);
    expect(G.removePlayer(s, ids[0], ids[2], 0).ok).toBe(true);
    expect(s.phase).toBe("reveal");
    expect(G.leaderboard(s)).toHaveLength(2);
  });

  it("allows another player to claim host only after the host has been gone a while", () => {
    const { s, ids } = setup(2);
    s.hostLostAt = 10_000;
    expect(G.claimHost(s, ids[1], false, 20_000).ok).toBe(false);
    expect(G.claimHost(s, ids[1], true, 60_000).ok).toBe(false);
    expect(G.claimHost(s, ids[1], false, 60_000).ok).toBe(true);
    expect(s.hostId).toBe(ids[1]);
  });

  it("shows each player's status without revealing routes", () => {
    const { s, ids } = setup(3);
    const all = new Set(ids);
    G.submitRoute(s, ids[0], finish(s, 3), 2000);
    G.giveUp(s, ids[1], 2000);
    const v = G.viewFor(s, ids[2], all, 2000);
    expect(v.players.map((p) => p.status)).toEqual(["submitted", "gave-up", "thinking"]);
    expect(JSON.stringify(v)).not.toContain("Movie 0");
  });

  it("untimed rounds wait for every player; the host decides", () => {
    const { s, ids } = setup(2);
    G.markConnection(s, ids[0], true, 500);
    G.submitRoute(s, ids[0], finish(s, 3), 2000);
    G.markConnection(s, ids[1], false, 3000);
    expect(G.abandonCheckAt(s, new Set([ids[0]]))).toBeNull();
    expect(G.closeIfAbandoned(s, new Set([ids[0]]), 10 * AWAY_GRACE_MS)).toBe(false);
    expect(G.endHole(s, ids[0], 4000).ok).toBe(true);
    expect(s.results[0][ids[1]].status).toBe("incomplete");
  });

  it("does not let disconnected players hold a timed hole up for ever", () => {
    const { s, ids } = setup(3, 300);
    for (const id of ids) G.markConnection(s, id, true, 1000);
    G.submitRoute(s, ids[0], finish(s, 3), 2000);
    G.submitRoute(s, ids[1], finish(s, 4), 2000);
    // P2 drops out at 3000. While they might come back, the hole stays open.
    G.markConnection(s, ids[2], false, 3000);
    const here = new Set([ids[0], ids[1]]);
    expect(G.abandonCheckAt(s, here)).toBe(3000 + AWAY_GRACE_MS);
    expect(G.closeIfAbandoned(s, here, 3000 + AWAY_GRACE_MS - 1)).toBe(false);
    expect(s.phase).toBe("playing");
    expect(G.closeIfAbandoned(s, here, 3000 + AWAY_GRACE_MS)).toBe(true);
    expect(s.phase).toBe("reveal");
    expect(s.results[0][ids[2]].status).toBe("incomplete");
  });

  it("keeps waiting while a connected player is still playing, or nobody is connected", () => {
    const { s, ids } = setup(2, 300);
    G.markConnection(s, ids[0], true, 500);
    G.markConnection(s, ids[1], true, 500);
    G.markConnection(s, ids[1], false, 1000);
    expect(G.abandonCheckAt(s, new Set([ids[0]]))).toBeNull(); // P0 hasn't finished
    G.submitRoute(s, ids[0], finish(s, 3), 2000);
    expect(G.abandonCheckAt(s, new Set())).toBeNull(); // everyone gone: wait
    expect(G.abandonCheckAt(s, new Set([ids[0]]))).toBe(1000 + AWAY_GRACE_MS);
    G.markConnection(s, ids[1], true, 5000); // P1 is back
    expect(G.abandonCheckAt(s, new Set(ids))).toBeNull();
  });

  it("refuses to let new players join after the start", () => {
    const { s } = setup(2);
    expect(G.addPlayer(s, "Late", "late", "t", 0).ok).toBe(false);
  });
});

describe("quick play challenges", () => {
  function quickRoom() {
    const s = G.createState("QUICK", { mode: "quick", difficulty: "medium", timer: 0 }, false, 0);
    G.addPlayer(s, "Host", "h", "t", 0);
    G.addPlayer(s, "Guest", "g", "t", 0);
    return s;
  }
  const finishIt = (s: G.GameState, pid: string, n: number) =>
    G.submitRoute(
      s,
      pid,
      [...Array.from({ length: n - 1 }, (_, i) => ({ movie: `M${i}`, actor: `A${i}` })), { movie: "Last", actor: G.currentHole(s)!.target }],
      0,
    );

  it("solo Quick Play shuffles or skips a pair: same settings, no result, skips counted; nowhere else", () => {
    const solo = G.createState("SOLOQ", { mode: "quick", difficulty: "hard", timer: 60, category: "all" } as G.Settings, true, 0);
    G.addPlayer(solo, "Me", "m", "t", 0);
    expect(G.startGame(solo, "m", actors, seededRng(3), 0).ok).toBe(true);
    const first = { ...G.currentHole(solo)! };
    expect(G.swapPair(solo, "m", actors, seededRng(4), 1000, false).ok).toBe(true);
    const second = G.currentHole(solo)!;
    expect([second.start, second.target]).not.toEqual([first.start, first.target]);
    expect(second.number).toBe(1);
    expect(solo.settings).toMatchObject({ mode: "quick", difficulty: "hard", timer: 60 });
    expect(solo.deadline).toBe(1000 + 60_000);
    expect(solo.skips ?? 0).toBe(0);
    expect(G.swapPair(solo, "m", actors, seededRng(5), 2000, true).ok).toBe(true);
    expect(solo.skips).toBe(1);
    expect(solo.results).toEqual({});
    // Not after the pair is decided, not in multiplayer, the Daily, or on a chosen pair.
    finishIt(solo, "m", 3);
    expect(G.swapPair(solo, "m", actors, seededRng(6), 0, true).ok).toBe(false);
    const multi = quickRoom();
    G.startGame(multi, "h", actors, seededRng(1), 0);
    expect(G.swapPair(multi, "h", actors, seededRng(1), 0, false).ok).toBe(false);
    const daily = G.createState("DAILY", { mode: "quick", difficulty: "medium", timer: 0 }, true, 0, 24);
    G.addPlayer(daily, "Me", "m", "t", 0);
    G.startGame(daily, "m", actors, seededRng(1), 0);
    expect(G.swapPair(daily, "m", actors, seededRng(1), 0, false).ok).toBe(false);
    const chosen = G.createState("CHOSE", { mode: "quick", difficulty: "medium", timer: 0 }, true, 0);
    G.addPlayer(chosen, "Me", "m", "t", 0);
    G.startGame(chosen, "m", actors, seededRng(1), 0, { kind: "custom", start: "Tom Hanks", target: "Meg Ryan", par: 5 });
    expect(G.swapPair(chosen, "m", actors, seededRng(1), 0, false).ok).toBe(false);
  });

  it("starts a host-chosen challenge, matching dataset spelling and allowing any name", () => {
    const s = quickRoom();
    expect(G.startGame(s, "g", actors, seededRng(1), 0, { kind: "custom", start: "x", target: "y" }).ok).toBe(false);
    expect(G.startGame(s, "h", actors, seededRng(1), 0, { kind: "custom", start: "tom hanks", target: "Tom Hanks" }).ok).toBe(false);
    expect(G.startGame(s, "h", actors, seededRng(1), 0, { kind: "custom", start: "", target: "Tom Hanks" }).ok).toBe(false);
    const r = G.startGame(s, "h", actors, seededRng(1), 0, {
      kind: "custom",
      start: "penelope cruz",
      target: "My Uncle Dave",
      par: 5,
    });
    expect(r.ok).toBe(true);
    expect(G.currentHole(s)).toMatchObject({ number: 1, par: 5, start: "Penélope Cruz", target: "My Uncle Dave" });
  });

  it("plays one challenge at a time until the host ends the session", () => {
    const s = quickRoom();
    expect(G.startGame(s, "h", actors, seededRng(2), 0).ok).toBe(true); // random by default
    const first = G.currentHole(s)!;
    finishIt(s, "h", 3);
    finishIt(s, "g", 5);
    expect(s.phase).toBe("reveal");
    expect(G.advance(s, "h", 0).ok).toBe(false);
    expect(G.nextChallenge(s, "g", actors, seededRng(3), 0, { kind: "random" }).ok).toBe(false);
    expect(G.nextChallenge(s, "h", actors, seededRng(3), 0, { kind: "random" }).ok).toBe(true);
    const second = G.currentHole(s)!;
    expect(second.number).toBe(2);
    expect([second.start, second.target]).not.toContain(first.start);
    expect([second.start, second.target]).not.toContain(first.target);
    finishIt(s, "h", 4);
    finishIt(s, "g", 2);
    expect(G.endSession(s, "h").ok).toBe(true);
    expect(s.phase).toBe("finished");
    const lb = G.leaderboard(s);
    // Tied on 7; ties list alphabetically and share the rank.
    expect(lb.map((r) => [r.id, r.strokes, r.rank])).toEqual([["g", 7, 1], ["h", 7, 1]]);
    expect(G.viewFor(s, "h", new Set(), 0).room.totalHoles).toBe(2);
  });
});

describe("daily challenge", () => {
  it("numbers days from 1 December 2026 (UTC) and knows when the next one starts", () => {
    expect(dailyNumber(Date.UTC(2026, 11, 1, 0, 0))).toBe(1);
    expect(dailyNumber(Date.UTC(2026, 11, 1, 23, 59))).toBe(1);
    expect(dailyNumber(Date.UTC(2026, 11, 24, 12))).toBe(24);
    expect(nextDailyAt(Date.UTC(2026, 11, 24, 12))).toBe(Date.UTC(2026, 11, 25));
  });

  it("keeps retired actors for past dailies only, and never picks them later", () => {
    const gone = new Set(retired.actors.map((r) => r.name));
    expect(actors.some((a) => gone.has(a.name))).toBe(false);
    const past = dailyPool(actors, retired.lastDaily);
    expect(past).toHaveLength(actors.length + retired.actors.length);
    for (const r of retired.actors) expect(past[r.index].name).toBe(r.name);
    expect(dailyPool(actors, retired.lastDaily + 1)).toBe(actors);
    for (let n = retired.lastDaily + 1; n < retired.lastDaily + 400; n++) {
      const h = dailyHole(actors, n);
      expect(gone.has(h.start) || gone.has(h.target)).toBe(false);
    }
  });

  it("gives everyone the same challenge for a day, and a different one the next day", () => {
    expect(dailyHole(actors, 24)).toEqual(dailyHole(actors, 24));
    const pairs = new Set<string>();
    for (let n = 1; n <= 60; n++) {
      const h = dailyHole(actors, n);
      expect(h.start).not.toBe(h.target);
      expect(DAILY_PARS).toContain(h.par);
      pairs.add(h.start + ">" + h.target);
    }
    expect(pairs.size).toBe(60);
  });

  it("plays the daily hole in a solo room and refuses a second challenge", () => {
    const s = G.createState("DAILY", { mode: "quick", difficulty: "medium", timer: 0 }, true, 0, 24);
    G.addPlayer(s, "You", "me", "t", 0);
    expect(G.startGame(s, "me", actors, seededRng(1), 10, { kind: "custom", start: "A", target: "B" }).ok).toBe(true);
    expect(G.currentHole(s)).toEqual(dailyHole(actors, 24));
    expect(G.viewFor(s, "me", new Set(["me"]), 10).room.daily).toBe(24);
    G.giveUp(s, "me", 20);
    expect(G.nextChallenge(s, "me", actors, seededRng(1), 30, { kind: "random" }).ok).toBe(false);
  });
});

describe("course challenge", () => {
  const C = () => import("../src/engine/courses");
  const holes9 = (start: string, targets: string[]) => ({
    kind: "custom",
    creator: "Ann",
    name: "Ann's course",
    holes: targets.length,
    holeList: targets.map((t, i) => ({ target: t, par: [4, 5, 6, 7][i % 4] })),
    start,
  });
  const nine = Array.from({ length: 9 }, (_, i) => `Target ${i}`);

  it("generates a whole course up front, chained, with the usual pars", async () => {
    const { generatedCourse, coursePar } = await C();
    const r = generatedCourse({ creator: "Ann", holes: 18, difficulty: "easy", timer: 60 }, actors, seededRng(3), "ABCDEF", 0);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.holes).toHaveLength(18);
    expect(coursePar(r.value)).toBe(100);
    for (let i = 1; i < 18; i++) expect(r.value.holes[i].start).toBe(r.value.holes[i - 1].target);
    expect(r.value.settings).toEqual({ holes: 18, timer: 60, difficulty: "easy" });
    expect(r.value.name).toBe("Ann's 18");
  });

  it("builds a custom course: chained holes, proper spellings, totals, and checks", async () => {
    const { customCourse, coursePar } = await C();
    const ok = customCourse({ ...holes9("tom hanks", nine), timer: 120 }, actors, "ABCDEF", 0);
    if (!ok.ok) throw new Error(ok.error);
    expect(ok.value.holes[0].start).toBe("Tom Hanks");
    expect(ok.value.holes[1].start).toBe("Target 0");
    expect(coursePar(ok.value)).toBe(4 + 5 + 6 + 7 + 4 + 5 + 6 + 7 + 4);
    expect(ok.value.settings).toEqual({ holes: 9, timer: 120, difficulty: null });
    // Consecutive duplicates, missing targets, bad pars and short lists are refused.
    const dup = [...nine];
    dup[3] = dup[2];
    expect(customCourse(holes9("Tom Hanks", dup), actors, "X", 0)).toMatchObject({ ok: false, error: expect.stringMatching(/Hole 4/) });
    expect(customCourse(holes9("Target 0", nine), actors, "X", 0).ok).toBe(false);
    expect(customCourse(holes9("Tom Hanks", nine.slice(0, 8)), actors, "X", 0).ok).toBe(false);
    const badPar = { ...holes9("Tom Hanks", nine), holeList: nine.map((t) => ({ target: t, par: 9 })) };
    expect(customCourse(badPar, actors, "X", 0).ok).toBe(false);
    expect(customCourse({ ...holes9("Tom Hanks", nine), name: "" }, actors, "X", 0).ok).toBe(false);
  });

  it("ranks first attempts, shares ties, lists unfinished and practice rounds apart", async () => {
    const { customCourse, courseBoard, hasFinished, publicInfo } = await C();
    const r = customCourse(holes9("Tom Hanks", nine), actors, "ABCDEF", 0);
    if (!r.ok) throw new Error(r.error);
    const att = (id: string, hash: string, scores: (number | null)[], finishedAt: number | null, competitive = true) => ({
      id, playerHash: hash, name: id, roomCode: "AAAAA", competitive, startedAt: 1, updatedAt: 1, finishedAt,
      scores, statuses: scores.map(() => null), routes: scores.map(() => null),
    });
    const all = (n: number) => Array(9).fill(n);
    const attempts = [
      att("ann", "h-ann", all(5), 30),
      att("bob", "h-bob", all(4), 20),
      att("cal", "h-cal", all(5), 10),
      att("dee", "h-dee", [3, 3, null, null, null, null, null, null, null], null),
      att("bob2", "h-bob", all(2), 40, false),
    ];
    const b = courseBoard(r.value, attempts, "h-ann", "h-cal");
    expect(b.ranked.map((x) => [x.name, x.rank])).toEqual([["bob", 1], ["cal", 2], ["ann", 2]]);
    expect(b.ranked[0].leader).toBe(true);
    expect(b.ranked.find((x) => x.name === "ann")!.creator).toBe(true);
    expect(b.ranked.find((x) => x.name === "cal")!.you).toBe(true);
    expect(b.ranked[0].toPar).toBe(36 - 48);
    expect(b.inProgress.map((x) => [x.name, x.holesDone, x.toPar])).toEqual([["dee", 2, 6 - 9]]);
    expect(b.practice.map((x) => x.name)).toEqual(["bob2"]);
    expect(hasFinished(attempts, "h-dee")).toBe(false);
    expect(hasFinished(attempts, "h-cal")).toBe(true);
    const info = publicInfo(r.value, attempts);
    expect(info).toMatchObject({ players: 4, completed: 4, holeCount: 9, par: 48 });
    expect(JSON.stringify(info)).not.toContain("Target");
  });

  it("counts one player per signed-in account across devices; an unfinished first round no longer hides the best (the 'Dad Rules' case)", async () => {
    const { customCourse, courseBoard, publicInfo, byPlayer, hasFinished } = await C();
    const r = customCourse(holes9("Tom Hanks", nine), actors, "DADRUL", 0);
    if (!r.ok) throw new Error(r.error);
    const att = (id: string, hash: string, scores: (number | null)[], finishedAt: number | null, competitive: boolean, account?: string) => ({
      id, playerHash: hash, ...(account ? { account } : {}), name: "Steve", roomCode: "AAAAA", competitive, startedAt: finishedAt ?? 1, updatedAt: 1, finishedAt,
      scores, statuses: scores.map(() => null), routes: scores.map(() => null),
    });
    const all = (n: number) => Array(9).fill(n);
    // Before the fix: first round (Safari) left unfinished; later rounds on Safari and Chrome finished.
    const raw = [
      att("s1", "h-safari", [4, 4, null, null, null, null, null, null, null], null, true),
      att("s2", "h-safari", all(5), 20, false),
      att("c1", "h-chrome", all(4), 30, true),
      att("c2", "h-chrome", all(6), 40, false),
      att("x1", "h-kim", all(5), 25, true),
    ];
    const old = courseBoard(r.value, raw, "h-safari", "h-safari", false);
    // Two entries for one person (each device's first round), the Safari one stuck unfinished; the best (s2) is practice.
    expect([...old.ranked, ...old.inProgress].filter((x) => x.attemptId !== "x1").map((x) => x.attemptId)).toEqual(["c1", "s1"]);
    expect(publicInfo(r.value, raw.map((a) => ({ ...a, competitive: a.id === "s1" })))).toMatchObject({ completed: 4 });
    // Now: both devices belong to one account (Safari linked on a visit, Chrome round started signed in).
    const g = byPlayer(raw.map((a) => (a.playerHash === "h-chrome" ? { ...a, account: "acc-steve" } : a)), { "h-safari": "acc-steve" });
    const b = courseBoard(r.value, g.attempts, g.id("h-safari")!, g.id("h-safari"), true);
    expect(b.ranked.map((x) => [x.attemptId, x.strokes, x.rank, x.you])).toEqual([["c1", 36, 1, true], ["x1", 45, 2, false]]);
    expect(b.ranked.filter((x) => x.you)).toHaveLength(1);
    expect(b.practice.map((x) => x.attemptId).sort()).toEqual(["c2", "s1", "s2"]); // every round kept, listed apart
    const info = publicInfo(r.value, g.attempts);
    expect(info).toMatchObject({ players: 2, completed: 4 }); // all finished rounds; one player per account
    expect(hasFinished(g.attempts, g.id("h-safari"))).toBe(true);
    // Untouched devices stay separate players.
    expect(g.id("h-kim")).toBe("h-kim");
  });

  it("ranks each player's best round when the best counts (Official Championships)", async () => {
    const { customCourse, courseBoard } = await C();
    const r = customCourse(holes9("Tom Hanks", nine), actors, "ABCDEF", 0);
    if (!r.ok) throw new Error(r.error);
    const att = (id: string, hash: string, n: number | null, finishedAt: number | null, competitive = false) => ({
      id, playerHash: hash, name: id, roomCode: "AAAAA", competitive, startedAt: finishedAt ?? 50, updatedAt: 1, finishedAt,
      scores: Array(9).fill(n), statuses: Array(9).fill(null), routes: Array(9).fill(null),
    });
    const attempts = [
      att("ann1", "h-ann", 5, 10, true),
      att("ann2", "h-ann", 3, 20),
      att("ann3", "h-ann", 3, 30), // a tie with her earlier best: the earlier one stays
      att("bob1", "h-bob", 4, 15, true),
      att("bob2", "h-bob", 2, null), // unfinished: never replaces a finished round
      att("cal1", "h-cal", 1, null, true),
    ];
    const b = courseBoard(r.value, attempts, "h-x", "h-bob", true);
    expect(b.ranked.map((x) => [x.name, x.rank])).toEqual([["ann2", 1], ["bob1", 2]]);
    expect(b.inProgress.map((x) => x.name)).toEqual(["cal1"]);
    expect(b.practice.map((x) => x.name).sort()).toEqual(["ann1", "ann3", "bob2"]);
    // Without the rule, the first round counts as before.
    expect(courseBoard(r.value, attempts, "h-x", null).ranked.map((x) => x.name)).toEqual(["bob1", "ann1"]);
  });

  it("plays a fixed course in a room and reports each hole", () => {
    const fixed = Array.from({ length: 9 }, (_, i) => ({ number: i + 1, par: 6 as const, start: `S${i}`, target: `S${i + 1}` }));
    const s = G.createState("ABCDE", { mode: "nine", difficulty: "medium", timer: 0 }, true, 0);
    s.fixed = fixed;
    s.courseRef = { code: "ABCDEF", name: "C", attemptId: "a1" };
    G.addPlayer(s, "Ann", "a", "t", 0);
    expect(G.startGame(s, "a", actors, seededRng(1), 0).ok).toBe(true);
    expect(s.course.map((h) => h.target)).toEqual(fixed.map((h) => h.target));
    G.submitRoute(s, "a", [{ movie: "M", actor: "S1" }], 1);
    expect(G.courseReport(s)).toMatchObject({ scores: [1, null, null, null, null, null, null, null, null], finished: false });
    for (let i = 1; i < 9; i++) {
      G.advance(s, "a", 2);
      G.giveUp(s, "a", 3);
    }
    G.advance(s, "a", 4);
    const rep = G.courseReport(s);
    expect(rep.finished).toBe(true);
    expect(rep.scores).toEqual([1, ...Array(8).fill(RULES.incompletePenalty)]);
    expect(rep.routes[0]).toEqual([{ movie: "M", actor: "S1" }]);
    expect(G.playAgain(s, "a").ok).toBe(false);
  });
});

describe("held first hole (timed course rounds)", () => {
  const fixed = Array.from({ length: 3 }, (_, i) => ({ number: i + 1, par: 4 as const, start: i ? `Next Star ${i}` : "Tom Hanks", target: `Next Star ${i + 1}` }));
  const room = (timer: number) => {
    const s = G.createState("ABCDE", G.sanitizeSettings({ mode: "nine", timer }), true, 0);
    s.fixed = fixed;
    s.courseRef = { code: "ABCDEF", name: "C", attemptId: "a1" };
    s.holdFirst = timer > 0;
    G.addPlayer(s, "Ann", "a", "t", 0);
    expect(G.startGame(s, "a", actors, seededRng(1), 1000).ok).toBe(true);
    return s;
  };

  it("sends only initials and runs no clock until Play; Play reveals both and starts the clock once", () => {
    const s = room(180);
    const before = G.viewFor(s, "a", new Set(["a"]), 5000);
    expect(before.current).toMatchObject({ number: 1, start: "", target: "", deadline: null, held: { start: "TH", target: "N1" } });
    const raw = JSON.stringify(before);
    for (const name of ["Tom Hanks", "Next Star"]) expect(raw).not.toContain(name); // no names anywhere (holes, records...)
    expect(before.holes).toEqual([]);
    expect(G.nextDeadline(s)).toBe(null);
    expect(G.onDeadline(s, 10_000_000)).toBe(false); // waiting is never timed out
    expect(G.submitRoute(s, "a", [{ movie: "M", actor: "Next Star 1" }], 6000).ok).toBe(false);
    expect(G.giveUp(s, "a", 6000).ok).toBe(false);
    expect(G.endHole(s, "a", 6000).ok).toBe(false);

    expect(G.beginTurn(s, "a", 60_000).ok).toBe(true);
    const after = G.viewFor(s, "a", new Set(["a"]), 60_001);
    expect(after.current).toMatchObject({ start: "Tom Hanks", target: "Next Star 1", startedAt: 60_000, deadline: 60_000 + 180_000, held: null });
    // Pressing Play again (a refresh, a second tab) never restarts the clock.
    G.beginTurn(s, "a", 120_000);
    expect(s.deadline).toBe(240_000);
    // Later holes: hidden (target included) until Next hole, which reveals them with a fresh clock.
    G.submitRoute(s, "a", [{ movie: "M", actor: "Next Star 1" }], 70_000);
    const reveal = G.viewFor(s, "a", new Set(["a"]), 70_001);
    expect(JSON.stringify(reveal)).not.toContain("Next Star 2");
    G.advance(s, "a", 300_000);
    const hole2 = G.viewFor(s, "a", new Set(["a"]), 300_001);
    expect(hole2.current).toMatchObject({ number: 2, target: "Next Star 2", deadline: 480_000, held: null });
  });

  it("leaves untimed rounds and rooms without the hold as they were", () => {
    const s = room(0);
    expect(G.viewFor(s, "a", new Set(["a"]), 2000).current).toMatchObject({ start: "Tom Hanks", deadline: null, held: null });
    expect(G.initialsOf("Samuel L. Jackson")).toBe("SJ");
  });
});

describe("active playing time and the tiebreak", () => {
  const fixed = Array.from({ length: 2 }, (_, i) => ({ number: i + 1, par: 4 as const, start: i ? "Next Star 1" : "Tom Hanks", target: `Next Star ${i + 1}` }));
  const route = (t: string) => [{ movie: "M1", actor: "Mid" }, { movie: "M2", actor: t }];
  it("times each hole from the reveal to the result, never between holes or before Play; ties go to the faster player", () => {
    const s = G.createState("TIMES", G.sanitizeSettings({ mode: "nine", timer: 180 }), false, 0);
    s.fixed = fixed;
    s.holdFirst = false;
    G.addPlayer(s, "Ann", "a", "t", 0);
    G.addPlayer(s, "Bea", "b", "t", 0);
    expect(G.startGame(s, "a", actors, seededRng(1), 10_000).ok).toBe(true);
    G.submitRoute(s, "a", route("Next Star 1"), 40_000); // 30 s
    G.submitRoute(s, "b", route("Next Star 1"), 20_000); // 10 s
    expect(s.results[0].a.ms).toBe(30_000);
    G.advance(s, "a", 500_000); // five minutes on the scorecard: not counted
    G.submitRoute(s, "a", route("Next Star 2"), 510_000); // 10 s
    G.submitRoute(s, "b", route("Next Star 2"), 540_000); // 40 s
    expect(G.activeSeconds(s, "a")).toBe(40);
    expect(G.activeSeconds(s, "b")).toBe(50);
    const board = G.leaderboard(s);
    expect(board.map((r) => [r.name, r.rank, r.secs])).toEqual([["Ann", 1, 40], ["Bea", 2, 50]]);
    G.advance(s, "a", 600_000);
    expect(s.phase).toBe("finished");
    const rec = gameRecord(s, "a", { now: 600_000 })!;
    expect(rec).toMatchObject({ rank: 1, outcome: "win", active_seconds: 40 });
    expect(rec.holes.map((h) => h.duration_ms)).toEqual([30_000, 10_000]);
  });
  it("caps a timed-out hole at its limit and shares a place only when score and time are identical", () => {
    const s = G.createState("TIMEZ", G.sanitizeSettings({ mode: "nine", timer: 60 }), false, 0);
    s.fixed = fixed.slice(0, 1).concat(fixed.slice(1));
    G.addPlayer(s, "Ann", "a", "t", 0);
    G.addPlayer(s, "Bea", "b", "t", 0);
    G.startGame(s, "a", actors, seededRng(1), 0);
    G.onDeadline(s, 75_000); // the alarm ran late: still 60 s each
    expect([s.results[0].a.ms, s.results[0].b.ms]).toEqual([60_000, 60_000]);
    G.advance(s, "a", 90_000);
    G.giveUp(s, "a", 95_000);
    G.giveUp(s, "b", 95_000);
    expect(G.leaderboard(s).map((r) => r.rank)).toEqual([1, 1]);
  });
  it("course boards rank equal strokes by time; rounds with no time rank after", () => {
    const c = { holes: fixed } as never;
    const at = (id: string, ms?: (number | null)[]) => ({ id, playerHash: id, name: id, roomCode: "R", competitive: true, startedAt: 1, updatedAt: 2, finishedAt: 2, scores: [4, 4], statuses: [], routes: [], ms });
    const b = courseBoard(c, [at("old"), at("slow", [60_000, 60_000]), at("fast", [30_000, 40_000]), at("same", [35_000, 35_000])] as never, "", null);
    expect(b.ranked.map((r) => [r.name, r.rank, r.secs])).toEqual([["fast", 1, 70], ["same", 1, 70], ["slow", 3, 120], ["old", 4, null]]);
  });
});

describe("official courses", () => {
  const data = JSON.parse(readFileSync(fileURLToPath(new URL("../data/official-courses.json", import.meta.url).href), "utf8"));
  const official = data.courses;
  const names = new Set(actors.map((a) => a.name));
  const LEGACY = ["HLLYWD", "BRTSHN", "AWARDS", "LAUGHS", "DECADE", "SUPERH", "STUNTS", "CLASSC"];
  it("keeps every published code, with twelve championships of 9 and 18 holes", () => {
    const codes = official.map((c: { code: string }) => c.code);
    for (const code of LEGACY) expect(codes).toContain(code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(data.families).toHaveLength(12);
    expect(new Set(data.families.map((f: { icon: string }) => f.icon)).size).toBe(12);
    for (const f of data.families) {
      for (const len of ["9", "18"]) {
        const c = official.find((x: { code: string }) => x.code === f.codes[len]);
        expect(c.family).toBe(f.id);
        expect(c.holes).toHaveLength(+len);
        expect(c.week).toBeUndefined();
      }
    }
    for (const c of official) expect(c.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/); // the course code alphabet
  });
  it("every Official Course has timed 9- and 18-hole versions: the untimed holes with a fixed clock, each its own course", () => {
    expect(data.families).toHaveLength(12);
    const codes = new Set<string>();
    for (const f of data.families) {
      for (const len of ["9", "18"]) {
        const t = official.find((x: { code: string }) => x.code === f.timed.codes[len]);
        const base = official.find((x: { code: string }) => x.code === f.codes[len]);
        expect(t.holes).toEqual(base.holes);
        expect(t.settings.timer).toBe(f.timed.seconds);
        expect(RULES.timerOptions).toContain(t.settings.timer);
        expect(base.settings.timer).toBe(0);
        codes.add(t.code);
      }
    }
    expect(codes.size).toBe(24);
    // The timed versions already published keep their codes and clocks (and so their records).
    expect(data.families.find((f: { id: string }) => f.id === "comedy").timed).toMatchObject({ seconds: 60, codes: { "9": "QWKGAG" } });
    expect(data.families.find((f: { id: string }) => f.id === "action").timed).toMatchObject({ seconds: 120, codes: { "9": "STNTRS" } });
  });
  it("features a seasonal championship, wrapping the new year, with a weekly fallback", async () => {
    const { featured, FAMILIES } = await import("../src/official");
    expect(featured(Date.UTC(2026, 11, 23))?.family).toBe("festive");
    expect(featured(Date.UTC(2027, 0, 3))?.family).toBe("festive");
    expect(featured(Date.UTC(2027, 9, 31))?.family).toBe("horror");
    const ids = FAMILIES.map((f) => f.id);
    for (let d = 0; d < 366; d += 5) expect(ids).toContain(featured(Date.UTC(2027, 0, 1) + d * 86_400_000)?.family);
  });
  it("chains every hole from the last target, with real actors and pars from 4 to 7", () => {
    for (const c of official) {
      expect(c.holes).toHaveLength(c.settings.holes);
      c.holes.forEach((h: { start: string; target: string; par: number }, i: number) => {
        if (i) expect(h.start).toBe(c.holes[i - 1].target);
        expect(names.has(h.target)).toBe(true);
        expect([4, 5, 6, 7]).toContain(h.par);
      });
      expect(new Set([c.holes[0].start, ...c.holes.map((h: { target: string }) => h.target)]).size).toBe(c.holes.length + 1);
    }
  });
  it("has a Weekly Challenge for each week of the first year, with the database's codes", () => {
    const weekly = official.filter((c: { week?: number }) => c.week);
    expect(weekly.length).toBeGreaterThanOrEqual(52);
    const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    for (const c of weekly) expect(c.code).toBe(`WEEK${ALPHABET[Math.floor(c.week / 32) % 32]}${ALPHABET[c.week % 32]}`);
    expect(weekly[0].code).toBe("WEEKAB");
  });
});

describe("live rounds with handicaps", () => {
  it("is a stroke-play setting only, kept through lobby changes", () => {
    expect(G.sanitizeSettings({ mode: "nine", handicap: true }).handicap).toBe(true);
    expect(G.sanitizeSettings({ mode: "nine" }).handicap).toBe(false);
    expect(G.sanitizeSettings({ mode: "nine", format: "match", handicap: true }).handicap).toBe(false);
    expect(G.sanitizeSettings({ mode: "quick", handicap: true }).handicap).toBe(false);
    const base = G.sanitizeSettings({ mode: "eighteen", handicap: true });
    expect(G.sanitizeSettings({ timer: 60 }, base).handicap).toBe(true);
    expect(G.sanitizeSettings({ handicap: false }, base).handicap).toBe(false);
  });
  it("marks the game record so the database applies the locked handicaps (gross unchanged)", () => {
    const fixed = Array.from({ length: 2 }, (_, i) => ({ number: i + 1, par: 4 as const, start: i ? "Next Star 1" : "Tom Hanks", target: `Next Star ${i + 1}` }));
    const play = (handicap: boolean) => {
      const s = G.createState("HCAPS", G.sanitizeSettings({ mode: "nine", timer: 0, handicap }), false, 0);
      s.fixed = fixed;
      G.addPlayer(s, "Ann", "a", "t", 0);
      G.addPlayer(s, "Bea", "b", "t", 0);
      G.startGame(s, "a", actors, seededRng(1), 1000);
      for (const n of [1, 2]) {
        for (const p of ["a", "b"]) G.submitRoute(s, p, [{ movie: "M1", actor: "Mid" }, { movie: "M2", actor: `Next Star ${n}` }], 2000 * n);
        G.advance(s, "a", 2000 * n + 500);
      }
      return gameRecord(s, "a", { now: 10_000 })!;
    };
    expect(play(true)).toMatchObject({ handicap: true, strokes: 4 });
    expect(play(false).handicap).toBeUndefined();
  });
});

describe("competitive timing standard", () => {
  it("3 minutes a hole for every Tour event, Weekly and Ranked edition not yet underway; the Daily keeps 5", async () => {
    const tour = (await import("../data/tour.json")).default as { editions: { id: string; timer: number; startsAt: number }[] };
    const cutoff = Date.UTC(2026, 11, 26);
    const future = tour.editions.filter((e) => e.startsAt >= cutoff);
    expect(future.length).toBeGreaterThan(50);
    expect(future.filter((e) => e.timer !== 180)).toEqual([]);
    expect(future.filter((e) => new Date(e.startsAt).getUTCFullYear() === 2027).length).toBeGreaterThan(20);
    const { secondsFor } = await import("../src/editions");
    expect(secondsFor(0)).toBe(120); // December 2026, already underway
    for (let i = 1; i < 60; i++) expect(secondsFor(i)).toBe(180);
    const { OFFICIAL, WEEKLY_TIMED_FROM, legacyTimed } = await import("../src/official");
    const weeks = [...OFFICIAL.values()].filter((c) => c.week && c.week >= WEEKLY_TIMED_FROM);
    expect(weeks.length).toBeGreaterThan(40);
    expect(weeks.every((c) => c.settings.timer === 180)).toBe(true);
    expect(RULES.dailyTimer).toBe(300);
    expect(RULES.standardTimer).toBe(180);
    // Launch "Against the Clock" courses at 60 or 120 seconds no longer rank new rounds.
    const legacy = [...OFFICIAL.keys()].filter(legacyTimed);
    expect(legacy.length).toBe(24);
    expect(legacyTimed("HLWDC9") && !legacyTimed("HLLYW9") && !legacyTimed(weeks[0].code)).toBe(true);
  });
  it("each hole has its own clock: unused time never carries over", () => {
    const s = G.createState("CLOCK", G.sanitizeSettings({ mode: "nine", timer: 180 }), false, 0);
    s.fixed = Array.from({ length: 2 }, (_, i) => ({ number: i + 1, par: 4 as const, start: i ? "Next Star 1" : "Tom Hanks", target: `Next Star ${i + 1}` }));
    s.holdFirst = false;
    G.addPlayer(s, "Ann", "a", "t", 0);
    G.startGame(s, "a", actors, seededRng(1), 1000);
    expect(s.deadline).toBe(181_000);
    G.submitRoute(s, "a", [{ movie: "M1", actor: "Mid" }, { movie: "M2", actor: "Next Star 1" }], 11_000); // 170 s unused
    G.advance(s, "a", 20_000);
    expect(s.deadline).toBe(200_000);
  });
});

import { BEGINNER_PAIRS, BEGINNER_PAR, TUTORIAL_PAIR } from "../src/engine/beginner";
describe("first practice pool", () => {
  const castsRaw = readFileSync(fileURLToPath(new URL("../data/film-casts.txt", import.meta.url).href), "utf8");
  const films = castsRaw.split("\n").filter((l: string) => l.trim() && !l.startsWith("#")).map((l: string) => (l.split("|")[3] ?? "").split(";").map((a: string) => a.trim()));
  const shares = (a: string, b: string) => films.some((c: string[]) => c.includes(a) && c.includes(b));
  const costars = (a: string) => new Set(films.filter((c: string[]) => c.includes(a)).flat());
  it("has 10 to 15 known pairs, each one stroke with several two-stroke routes, never the tutorial pair", () => {
    expect(BEGINNER_PAIRS.length).toBeGreaterThanOrEqual(10);
    expect(BEGINNER_PAIRS.length).toBeLessThanOrEqual(15);
    expect(BEGINNER_PAR).toBe(5);
    for (const [a, b] of BEGINNER_PAIRS) {
      expect(shares(a, b), `${a} / ${b}`).toBe(true);
      const via = [...costars(a)].filter((m) => m !== a && m !== b && costars(b).has(m));
      expect(via.length, `${a} / ${b} alternatives`).toBeGreaterThanOrEqual(3);
      expect([a, b].sort().join()).not.toBe([...TUTORIAL_PAIR].sort().join());
    }
  });
  it("the tutorial example is two strokes: no film with both Tom Hanks and Brad Pitt", () => {
    expect(shares("Tom Hanks", "Brad Pitt")).toBe(false);
    expect(shares("Tom Hanks", "Leonardo DiCaprio") && shares("Leonardo DiCaprio", "Brad Pitt")).toBe(true);
  });
});
describe("first practice hole", () => {
  it("a solo practice opens on a pool pair at par 5; a shared room never does", () => {
    const solo = G.createState("FIRSTP", { mode: "quick", difficulty: "hard", timer: 0, category: "all" } as G.Settings, true, 0);
    G.addPlayer(solo, "Me", "m", "t", 0);
    expect(G.startGame(solo, "m", actors, seededRng(5), 0, { kind: "beginner" }).ok).toBe(true);
    const h = G.currentHole(solo)!;
    expect(BEGINNER_PAIRS.some(([a, b]) => a === h.start && b === h.target)).toBe(true);
    expect(h.par).toBe(5);
    const shared = G.createState("SHARED", { mode: "quick", difficulty: "hard", timer: 0, category: "all" } as G.Settings, false, 0);
    G.addPlayer(shared, "Me", "m", "t", 0);
    G.startGame(shared, "m", actors, seededRng(5), 0, { kind: "beginner" });
    const s2 = G.currentHole(shared)!;
    expect(BEGINNER_PAIRS.some(([a, b]) => a === s2.start && b === s2.target) && s2.par === 5).toBe(false);
  });
});

import { Verifier, titleKey, useVerifier } from "../src/engine/verify";
describe("connection checks and the shortest verified route", () => {
  const read = (f: string) => readFileSync(fileURLToPath(new URL(`../data/${f}`, import.meta.url).href), "utf8");
  const v = new Verifier(read("film-casts.txt"), actors.map((a) => a.name), JSON.parse(read("actor-born.json")));
  it("verifies a connection only when both actors are in that exact film", () => {
    expect(v.link("Tom Hanks", "Catch Me If You Can", "Leonardo DiCaprio")).toMatchObject({ status: "verified", movie: "Catch Me If You Can (2002)" });
    expect(v.link("Leonardo DiCaprio", "Once Upon a Time in Hollywood (2019)", "Brad Pitt").status).toBe("verified");
    // Spelling, punctuation and accents are not verification: only exact titles (normalised) count.
    expect(titleKey("The Lord of the Rings: The Fellowship of the Ring")).toBe(titleKey("lord of the rings the fellowship of the ring"));
    expect(titleKey("Rocky II")).toBe(titleKey("Rocky 2"));
  });
  it("marks proven impossibilities invalid, and missing information unknown (never invalid)", () => {
    expect(v.link("Tom Hanks", "Big", "Tom Hanks").status).toBe("invalid");
    const young = v.link("Mark Hamill", "Star Wars", "Tom Holland");
    expect(young.status).toBe("invalid");
    expect(young.reason).toMatch(/Tom Holland was born in 1996, after Star Wars \(1977\)/);
    const notListed = v.link("Tom Hanks", "Titanic", "Leonardo DiCaprio");
    expect(notListed.status).toBe("unknown");
    expect(notListed.reason).toMatch(/main cast, which doesn't include Tom Hanks/);
    expect(v.link("Tom Hanks", "A Film Nobody Made", "Brad Pitt")).toMatchObject({ status: "unknown", reason: expect.stringMatching(/isn't in our film records/) });
    expect(v.link("Tom Hanks", "Titanic (1953)", "Kate Winslet").reason).toMatch(/Titanic \(1997\), not a 1953 film/);
    expect(v.link("Tom Hanks", "Catch Me If You Can", "D Costar").reason).toMatch(/D Costar isn't in our actor records/);
  });
  it("asks for the year when several films share a title", () => {
    const dup = v.films.filter((f) => titleKey(f.title) === titleKey("Halloween"));
    if (dup.length > 1) expect(v.link("Tom Hanks", "Halloween", "Brad Pitt").reason).toMatch(/Several films are called Halloween/);
  });
  it("finds the shortest verified route by bidirectional search: real records only, deterministic", () => {
    const r = v.shortest("Tom Hanks", "Brad Pitt")!;
    expect(r).toHaveLength(2); // no film has both
    expect(v.shortest("Tom Hanks", "Brad Pitt")).toBe(r); // cached
    expect(v.route("Tom Hanks", r).every((c) => c.status === "verified")).toBe(true);
    expect(v.shortest("Tom Hanks", "Leonardo DiCaprio")).toEqual([{ movie: "Catch Me If You Can (2002)", actor: "Leonardo DiCaprio" }]);
    expect(v.shortest("Tom Hanks", "D Costar")).toBeNull();
  });
  it("the server refuses an impossible connection and records whether a route is verified", () => {
    useVerifier(v);
    try {
      const s = G.createState("CHECKS", { mode: "quick", difficulty: "easy", timer: 0, category: "all" } as G.Settings, true, 0);
      G.addPlayer(s, "Me", "m", "t", 0);
      G.startGame(s, "m", actors, seededRng(1), 0, { kind: "custom", start: "Tom Hanks", target: "Brad Pitt", par: 4 });
      const bad = G.submitRoute(s, "m", [{ movie: "Star Wars", actor: "Tom Holland" }, { movie: "Some Film", actor: "Brad Pitt" }], 1);
      expect(bad.ok).toBe(false); // Tom Holland was born after Star Wars
      expect(bad.ok ? "" : bad.error).toMatch(/Connection 1 isn't possible/);
      const good = G.submitRoute(s, "m", [{ movie: "Catch Me If You Can (2002)", actor: "Leonardo DiCaprio" }, { movie: "Once Upon a Time in Hollywood (2019)", actor: "Brad Pitt" }], 2);
      expect(good.ok).toBe(true);
      const r = s.results[0]?.m ?? s.submissions.m;
      expect(r).toMatchObject({ status: "completed", strokes: 2, verified: true, checks: ["v", "v"] });
    } finally {
      useVerifier(null);
    }
  });
});
