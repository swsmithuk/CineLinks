// The 6° Tour calendar and courses (data/tour.json): continuity, codes, courses
// and which championship is live at every boundary.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EDITIONS, TOUR_COURSES, editionOf, liveEdition, tourCalendar, tourLive, tourOpen } from "../src/tour";

const DAY = 86_400_000;
const credits = JSON.parse(readFileSync(fileURLToPath(new URL("../assets/img/actors/credits.json", import.meta.url).href), "utf8"));
const photos = new Set(Object.keys(credits.actors ?? credits));
const y2027 = EDITIONS.filter((e) => e.year === 2027);

describe("Tour calendar", () => {
  it("has no gaps or overlaps, from the festive bridge onwards", () => {
    expect(EDITIONS.length).toBeGreaterThanOrEqual(25);
    expect(new Date(EDITIONS[0].startsAt).toISOString().slice(0, 10)).toBe("2026-12-21");
    for (let i = 1; i < EDITIONS.length; i++) expect(EDITIONS[i].startsAt, EDITIONS[i].id).toBe(EDITIONS[i - 1].endsAt);
    for (const e of EDITIONS) {
      expect(e.endsAt - e.startsAt, e.id).toBeGreaterThanOrEqual(7 * DAY);
      expect(new Date(e.startsAt).getUTCHours(), "starts at midnight UTC").toBe(0);
    }
  });
  it("2027 has the four Majors, twelve Annual Championships and eight Special Events", () => {
    const n = (t: number) => y2027.filter((e) => e.tier === t).length;
    expect([n(1), n(2), n(3)]).toEqual([4, 12, 8]);
    expect(EDITIONS.every((e) => [1, 2, 3].includes(e.tier))).toBe(true);
    const date = (id: string) => { const e = y2027.find((x) => x.championship === id)!; return [e.startsAt, e.endsAt].map((t) => new Date(t).toISOString().slice(5, 10)).join(" "); };
    expect(date("british-open")).toBe("07-01 07-19");
    expect(date("hollywood-championship")).toBe("09-10 10-01");
    expect(date("sports-film-classic")).toBe("06-01 06-16");
    expect(date("friendship-cup")).toBe("07-19 08-01");
    expect(y2027.filter((e) => e.tier === 1).map((e) => e.major).sort()).toEqual(["academy", "british", "hollywood", "legends"]);
    expect(new Set(y2027.map((e) => e.id)).size).toBe(24);
  });
  it("gives each edition two valid, unique course codes and a disclosed timer", () => {
    const codes = EDITIONS.flatMap((e) => [e.codes["9"], e.codes["18"]]);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^T[A-HJ-NP-Z2-9]{5}$/);
    for (const e of EDITIONS) expect([30, 60, 90, 120, 180]).toContain(e.timer);
  });
});

describe("Tour courses", () => {
  it("are validated: chained holes, par 4–7, no actor twice, both ends with a photo", () => {
    expect(TOUR_COURSES.size).toBe(EDITIONS.length * 2);
    expect(TOUR_COURSES.size).toBeGreaterThanOrEqual(48);
    for (const c of TOUR_COURSES.values()) {
      const e = editionOf(c.code)!;
      expect(e, c.code).toBeTruthy();
      expect(c.holes.length).toBe(c.code === e.codes["9"] ? 9 : 18);
      expect(c.settings.timer).toBe(e.timer);
      expect(c.holes.reduce((n, h) => n + h.par, 0)).toBe(e.pars[c.code === e.codes["9"] ? "9" : "18"]);
      const seen = new Set<string>();
      c.holes.forEach((h, i) => {
        if (i) expect(h.start, `${c.code} hole ${i + 1}`).toBe(c.holes[i - 1].target);
        expect(h.par).toBeGreaterThanOrEqual(4);
        expect(h.par).toBeLessThanOrEqual(7);
        for (const a of i ? [h.target] : [h.start, h.target]) {
          expect(seen.has(a), `${c.code}: ${a} twice`).toBe(false);
          seen.add(a);
          expect(photos.has(a), `${a} has a photo`).toBe(true);
        }
      });
    }
  });
});

describe("No rehearsal", () => {
  it("never repeats a start–target pairing from a permanent course, an earlier championship or the other length", () => {
    const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const official = JSON.parse(readFileSync(fileURLToPath(new URL("../data/official-courses.json", import.meta.url).href), "utf8")).courses as { holes: { start: string; target: string }[] }[];
    const seen = new Set(official.flatMap((c) => c.holes.map((h) => pair(h.start, h.target))));
    for (const e of EDITIONS) {
      for (const len of ["9", "18"] as const) {
        const c = TOUR_COURSES.get(e.codes[len])!;
        for (const h of c.holes) {
          const k = pair(h.start, h.target);
          if (e.startsAt > Date.UTC(2026, 11, 25)) expect(seen.has(k), `${c.code}: ${k}`).toBe(false);
          seen.add(k);
        }
      }
    }
  });
});

describe("Which championship is live", () => {
  it("switches exactly at midnight UTC, with no gap", () => {
    for (let i = 1; i < EDITIONS.length; i++) {
      const t = EDITIONS[i].startsAt;
      expect(liveEdition(t - 1)?.edition.id).toBe(EDITIONS[i - 1].id);
      expect(liveEdition(t)?.edition.id).toBe(EDITIONS[i].id);
      expect(liveEdition(t)?.ranked).toBe(true);
    }
  });
  it("rolls over the year: the festive bridge, then the first 2027 championship", () => {
    const ny = Date.UTC(2027, 0, 1);
    expect(liveEdition(ny - 1)?.edition.year).toBe(2026);
    expect(liveEdition(ny)?.edition.year).toBe(2027);
    expect(tourCalendar(2027, ny).editions.filter((e) => e.year === 2027)).toHaveLength(24);
  });
  it("opens a course only from its start, and ranks only while live", () => {
    const e = y2027[5];
    expect(tourOpen(e.codes["9"], e.startsAt - 1)).toBe(false);
    expect(tourOpen(e.codes["9"], e.startsAt)).toBe(true);
    expect(tourLive(e.codes["18"], e.endsAt - 1)).toBe(true);
    expect(tourLive(e.codes["18"], e.endsAt)).toBe(false);
    expect(tourOpen(e.codes["18"], e.endsAt + 400 * DAY), "past championships stay playable unranked").toBe(true);
  });
  it("never leaves the Tour empty: after the last edition the latest is offered unranked", () => {
    const last = EDITIONS.at(-1)!;
    const l = liveEdition(last.endsAt + DAY)!;
    expect(l.edition.id).toBe(last.id);
    expect(l.ranked).toBe(false);
  });
  it("never puts holes or actors in the calendar", () => {
    expect(JSON.stringify(tourCalendar(2027, Date.UTC(2027, 5, 1)))).not.toMatch(/"holes"|"start"|"target"/);
  });
});

describe("Tour lifetime", () => {
  it("is generated at least a year ahead (add the next year to data/tour-calendar.json and run npm run tour:build)", () => {
    expect(EDITIONS.at(-1)!.endsAt).toBeGreaterThan(Date.now() + 365 * DAY);
  });
});

describe("standard timing", () => {
  it("is 3 minutes a hole for every Tour championship (the Festive Opener moved from 90 seconds while live)", async () => {
    const tour = (await import("../data/tour.json")).default as { editions: { startsAt: number; timer: number; name: string }[] };
    const NOW = Date.UTC(2026, 11, 24);
    for (const e of tour.editions) expect(e.timer, e.name).toBe(180);
    const t = (await import("../data/tour.json")).default as { courses: { code: string; settings: { timer: number } }[] };
    for (const c of t.courses.filter((c) => c.code.startsWith("T6FSV"))) expect(c.settings.timer, c.code).toBe(180);
    void NOW;
  });
  it("times Weekly Challenges from week 2 at 3 minutes a hole; week 1 stays untimed", async () => {
    const o = (await import("../data/official-courses.json")).default as { courses: { week?: number; settings: { timer: number } }[] };
    for (const c of o.courses.filter((c) => c.week)) expect(c.settings.timer).toBe(c.week === 1 ? 0 : 180);
  });
});
