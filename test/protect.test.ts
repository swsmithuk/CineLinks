import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseActorsCsv } from "../src/engine/actors";
import { REVEALS, revealAllowance } from "../src/engine/config";
import { dailyHole, dailyNumber, nextDailyAt } from "../src/engine/course";
import * as G from "../src/engine/game";
import { editionCode, monthIndex, monthStart } from "../src/editions";
import { FAMILIES, OFFICIAL, weekNumber, weekStart } from "../src/official";
import { courseLock, pairKey, pairLock, roomLock, useProtectActors } from "../src/protect";
import { EDITIONS } from "../src/tour";

const { actors } = parseActorsCsv(readFileSync(fileURLToPath(new URL("../data/actors.csv", import.meta.url).href), "utf8"));
useProtectActors(actors);
const NOW = Date.UTC(2027, 0, 13, 15, 30); // a Wednesday afternoon

describe("weekly reveal allowance", () => {
  it("is set in one place: 1 a week for guests, 5 for registered players", () => {
    expect(REVEALS).toEqual({ guest: 1, registered: 5 });
    expect(revealAllowance("registered")).toBe(5);
  });
  it("resets at the Weekly Challenge boundary: Monday 00:00 UTC, whatever the player's time zone", () => {
    const w = weekNumber(NOW);
    expect(new Date(weekStart(w + 1)).toISOString()).toBe("2027-01-18T00:00:00.000Z");
    expect(weekNumber(Date.UTC(2027, 0, 17, 23, 59, 59))).toBe(w); // Sunday 23:59:59 UTC: same week
    expect(weekNumber(Date.UTC(2027, 0, 18))).toBe(w + 1); // Monday 00:00 UTC: a new week
    // One instant everywhere: in New York it's Sunday evening, in Tokyo Monday morning.
    expect(new Date(weekStart(w + 1)).toLocaleString("en-GB", { timeZone: "America/New_York", weekday: "long", hour: "2-digit" })).toMatch(/Sunday.*19/);
    expect(new Date(weekStart(w + 1)).toLocaleString("en-GB", { timeZone: "Asia/Tokyo", weekday: "long", hour: "2-digit" })).toMatch(/Monday.*09/);
  });
});

describe("competitive solution protection", () => {
  const weekly = [...OFFICIAL.values()].find((c) => c.week === weekNumber(NOW))!;
  const permanent = [...OFFICIAL.values()].find((c) => !c.week && !/^T\d/.test(c.code) && c.code.length === 6 && !c.code.startsWith("WEEK") && courseLock(c.code, NOW)?.until === null)!;
  it("the Weekly Challenge until its week closes; past weeks are open", () => {
    expect(courseLock(weekly.code, NOW)?.until).toBe(weekStart(weekly.week! + 1));
    const past = [...OFFICIAL.values()].find((c) => c.week === weekNumber(NOW) - 1)!;
    expect(courseLock(past.code, NOW)).toBeNull();
  });
  it("monthly official editions until the edition expires", () => {
    const i = monthIndex(NOW);
    const code = editionCode("R", FAMILIES[0].id, i, "9");
    expect(courseLock(code, NOW)?.until).toBe(monthStart(i + 1));
    expect(courseLock(editionCode("R", FAMILIES[0].id, i - 1, "9"), NOW)).toBeNull();
  });
  it("The 6° Tour until the championship ends", () => {
    const e = EDITIONS.find((x) => x.startsAt <= NOW && NOW < x.endsAt) ?? EDITIONS[0];
    const at = Math.max(NOW, e.startsAt);
    expect(courseLock(e.codes["9"], at)?.until).toBe(e.endsAt);
    expect(courseLock(e.codes["9"], e.endsAt)).toBeNull();
  });
  it("courses that never close (permanent official, player-made) stay protected", () => {
    expect(permanent).toBeTruthy();
    expect(courseLock("ZZZZZ", NOW)).toEqual(expect.objectContaining({ until: null }));
  });
  it("today's Daily pairing is protected in every mode until the next Daily", () => {
    const d = dailyHole(actors, dailyNumber(NOW));
    expect(pairLock(d.target, d.start, NOW)?.until).toBe(nextDailyAt(NOW)); // either way round
    const tomorrow = nextDailyAt(NOW) + 1000;
    const lock = pairLock(d.start, d.target, tomorrow);
    expect(lock === null || lock.until !== nextDailyAt(NOW)).toBe(true);
  });
  it("a competition's pairing can't be revealed through Quick Play", () => {
    const h = weekly.holes[0];
    expect(pairLock(h.start, h.target, NOW)?.until).toBe(weekStart(weekly.week! + 1));
    expect(pairKey(h.start, h.target)).toBe(pairKey(h.target.toUpperCase(), h.start));
  });

  const room = (extra: Partial<G.GameState>, start = "Tom Hanks", target = "Brad Pitt", closed = true) => {
    const s = G.createState("PROTC", G.sanitizeSettings({ mode: "quick" }), true, NOW);
    s.course = [{ start, target, par: 4 } as G.GameState["course"][number]];
    if (closed) s.results = { 0: { p: { status: "completed", route: [], strokes: 2 } } } as unknown as G.GameState["results"];
    return Object.assign(s, extra);
  };
  it("rooms: only once the hole has closed; the Daily, courses and protected pairings stay locked", () => {
    expect(roomLock(room({}), 0, NOW)).toBeNull();
    expect(roomLock(room({}, "Tom Hanks", "Brad Pitt", false), 0, NOW)?.reason).toMatch(/Finish the hole/);
    expect(roomLock(room({ daily: dailyNumber(NOW) }), 0, NOW)?.until).toBe(nextDailyAt(NOW));
    expect(roomLock(room({ daily: dailyNumber(NOW) - 3 }), 0, NOW)).toBeNull(); // a past Daily, played later
    const ref = (code: string) => ({ courseRef: { code, name: "x", attemptId: "a" } });
    expect(roomLock(room(ref(weekly.code)), 0, NOW)?.until).toBe(weekStart(weekly.week! + 1));
    const past = [...OFFICIAL.values()].find((c) => c.week === weekNumber(NOW) - 1)!;
    expect(roomLock(room({ ...ref(past.code), phase: "playing" }), 0, NOW)?.reason).toMatch(/Finish the round/);
    expect(roomLock(room({ ...ref(past.code), phase: "finished" }), 0, NOW)).toBeNull();
    const h = weekly.holes[0];
    expect(roomLock(room({}, h.start, h.target), 0, NOW)).not.toBeNull();
  });
});

describe("Perfect Connections", () => {
  const r = (x: object) => ({ status: "completed", route: [], strokes: 2, verified: true, best: 2, ...x }) as never;
  it("a completed, fully verified route as short as the shortest verified one", () => {
    expect(G.isPerfect(r({}))).toBe(true);
    expect(G.isPerfect(r({ strokes: 3 }))).toBe(false);
    expect(G.perfectEligible(r({ strokes: 3 }))).toBe(true);
  });
  it("unverifiable results never count, either way", () => {
    expect(G.isPerfect(r({ verified: false }))).toBe(false);
    expect(G.perfectEligible(r({ verified: false }))).toBe(false);
    expect(G.perfectEligible(r({ best: undefined }))).toBe(false);
    expect(G.perfectEligible(r({ status: "incomplete" }))).toBe(false);
    expect(G.isPerfect(r({ resolution: "rejected" }))).toBe(false);
  });
});
