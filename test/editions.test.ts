import { describe, expect, it } from "vitest";
import editionsData from "../data/official-editions.json";
import tourData from "../data/tour.json";
import officialData from "../data/official-courses.json";
import { currentIndex, editionCode, editionInfo, editionOpen, monthIndex, monthStart, nextRefresh, parseEdition, rankedNow } from "../src/editions";
import { isOpen, OFFICIAL, officialList, familiesNow } from "../src/official";

const DEC_2026 = Date.UTC(2026, 11, 24);
const JAN_2027 = Date.UTC(2027, 0, 1);
const pair = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
type Month = { month: string; courses: Record<string, Record<"9" | "18", [string, string, number][]>> };
const months = (editionsData as unknown as { months: Month[] }).months;

describe("monthly Official Course editions", () => {
  it("roll over at 00:00 UTC on the 1st, with the next refresh shown", () => {
    expect(monthIndex(DEC_2026)).toBe(0);
    expect(nextRefresh(DEC_2026)).toBe(JAN_2027);
    expect(editionInfo("hollywood", DEC_2026)).toMatchObject({ label: "December 2026", fallback: false, ranked: { "9": "RHWAA9", "18": "RHWAAX" }, untimed: { "9": "UHWAA9" } });
    expect(editionInfo("hollywood", JAN_2027 - 1)?.label).toBe("December 2026");
    const jan = editionInfo("hollywood", JAN_2027)!;
    expect(jan).toMatchObject({ label: "January 2027", ranked: { "9": "RHWAB9" } });
    expect(jan.past.map((p) => p.label)).toEqual(["December 2026"]);
  });

  it("every course has a fresh validated edition each month to December 2030, keeping names and themes", () => {
    expect(months).toHaveLength(49);
    const fams = officialData.families.map((f) => f.id);
    for (const m of months) expect(Object.keys(m.courses).sort()).toEqual([...fams].sort());
    const c = OFFICIAL.get("RHWAB9")!;
    expect(c).toMatchObject({ name: "Hollywood Hills", icon: "star", family: "hollywood", settings: { holes: 9, timer: 180, difficulty: "medium" } });
    expect(OFFICIAL.get("UHWABX")!.settings).toMatchObject({ holes: 18, timer: 0 });
    // December 2026 keeps the 2 minutes it opened with; from January the standard 3 minutes.
    expect(OFFICIAL.get("RHWAA9")!.settings.timer).toBe(120);
    expect(editionInfo("hollywood", DEC_2026)!.seconds).toBe(120);
    expect(OFFICIAL.get("UHWAB9")!.holes).toEqual(c.holes);
    // Chained holes, each pairing once per edition, and nothing shared with the month before.
    for (const [i, m] of months.entries())
      for (const [fam, c] of Object.entries(m.courses)) {
        const pairs = [...c["9"], ...c["18"]].map(([a, b]) => pair(a, b));
        expect(new Set(pairs).size).toBe(pairs.length);
        for (const len of ["9", "18"] as const) c[len].forEach((h, n) => n && expect(h[0]).toBe(c[len][n - 1][1]));
        if (i) {
          const prev = new Set([...months[i - 1].courses[fam]["9"], ...months[i - 1].courses[fam]["18"]].map(([a, b]) => pair(a, b)));
          expect(pairs.some((p) => prev.has(p))).toBe(false);
        }
      }
  });

  it("never uses a Tour championship's pairing, so no championship can be rehearsed", () => {
    const tour = new Set((tourData as unknown as { courses: { holes: { start: string; target: string }[] }[] }).courses.flatMap((c) => c.holes.map((h) => pair(h.start, h.target))));
    for (const m of months) for (const c of Object.values(m.courses)) for (const [a, b] of [...c["9"], ...c["18"]]) expect(tour.has(pair(a, b))).toBe(false);
  });

  it("codes never clash with existing courses, and parse back", () => {
    const launch = new Set([...officialData.courses.map((c) => c.code), ...(tourData as unknown as { courses: { code: string }[] }).courses.map((c) => c.code)]);
    for (const code of OFFICIAL.keys()) if (parseEdition(code)) expect(launch.has(code)).toBe(false);
    expect(parseEdition("RCMAB9")).toEqual({ kind: "R", family: "comedy", index: 1, len: "9" });
    expect(parseEdition("HLLYW9")).toBeNull();
    expect(editionCode("U", "festive", 33, "18")).toBe("UFSBBX");
  });

  it("a future edition stays closed and unlisted until its month starts", () => {
    expect(isOpen("RHWAB9", DEC_2026)).toBe(false);
    expect(isOpen("RHWAB9", JAN_2027)).toBe(true);
    expect(isOpen("HLLYW9", DEC_2026)).toBe(true); // the launch courses stay open
    expect(officialList(DEC_2026).some((c) => c.code === "RHWAB9")).toBe(false);
    expect(officialList(DEC_2026).some((c) => c.code === "RHWAA9")).toBe(true);
    expect(editionOpen(parseEdition("RHWAA9")!, monthStart(0))).toBe(true);
  });

  it("only a Ranked round on the live edition counts; Untimed and earlier editions never do", () => {
    const dec = parseEdition("RHWAA9")!;
    expect(rankedNow(dec, DEC_2026)).toBe(true);
    expect(rankedNow(parseEdition("UHWAA9")!, DEC_2026)).toBe(false);
    expect(rankedNow(dec, JAN_2027)).toBe(false); // started after its month: kept off December's board
    // ...but December stays open, so a round started in December can still be finished on its own course.
    expect(isOpen("RHWAA9", JAN_2027) && isOpen("UHWAAX", Date.UTC(2028, 0, 1))).toBe(true);
  });

  it("keeps the last good edition live when a month's course was not built (fallback)", () => {
    // Every month is built, so simulate the horizon running out: after December 2030 the last one stays live.
    const later = Date.UTC(2031, 2, 10);
    const info = editionInfo("horror", later)!;
    expect(info.label).toBe("December 2030");
    expect(info.fallback).toBe(true);
    expect(currentIndex("horror", later)).toBe(48);
    expect(rankedNow(parseEdition(info.ranked["9"])!, later)).toBe(true);
    expect(familiesNow(later).every((f) => f.edition?.label === "December 2030")).toBe(true);
  });
});
