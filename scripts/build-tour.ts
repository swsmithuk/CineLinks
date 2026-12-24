// Builds data/tour.json (The 6° Tour: every championship edition with its frozen
// 9-hole and 18-hole courses) from data/tour-calendar.json, and writes the
// theme audit to docs/tour-audit.md.
//
//   npm run tour:build            (add or refresh editions that haven't started; report)
//   npm run tour:build -- --check (report only, write nothing)
//
// Rules, all checked before anything is written:
//   - Slots run from 00:00 UTC on their start date until the next slot starts: no gaps, no overlaps.
//   - Every hole's start and target actors match the championship's theme (verified data only:
//     data/actors.csv tags, Wikidata facts in data/actor-wikidata.json and data/tour-metadata.json,
//     and the reference casts in data/film-casts.txt). Intermediate links are unrestricted.
//   - Every hole has a route proved by the reference casts, its par is set from the shortest one,
//     holes chain (each starts at the previous target) and no actor appears twice on a course.
//   - An edition that has started is frozen: its courses, pars and timer are kept exactly.
//   - A replacement for a dynamic slot that fails validation is skipped (with a warning) and the
//     slot keeps its validated fallback championship.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { seededRng, type Hole } from "../src/engine/course";
import { type Actor, actors, type Diff, dist, distances, type Film, filmsOf, generate, links, root } from "./lib/film-graph";

type Rule = {
  tags?: string[]; tiers?: string[]; era?: string[]; gender?: "female" | "male"; birthMonth?: number; bornFrom?: number; bornTo?: number;
  tv?: boolean; nonAnglo?: boolean; partners?: number; actors?: string[]; any?: Rule[];
  films?: { genre?: string; blockbuster?: boolean; series?: boolean; literary?: boolean; director?: string; yearFrom?: number; yearTo?: number; min?: number };
};
type Champ = { abbr: string; name: string; tier: 1 | 2 | 3; major?: string; theme: string; difficulty: Diff; timer: number; icon: string; description: string; detail?: string };
type Replacement = Partial<Champ> & { slot: string; from?: string; to?: string; rule?: Rule; label?: string };
// TOUR_CALENDAR / TOUR_OUT: other paths, for testing replacements without touching the real files.
const cal = JSON.parse(readFileSync(process.env.TOUR_CALENDAR ?? root + "data/tour-calendar.json", "utf8")) as {
  tiers: Record<string, { name: string; multiplier: number }>;
  championships: Record<string, Champ>;
  calendar: [string, string][];
  years: number[];
  bridge: { championship: string; from: string; to: string };
  themes: Record<string, { label: string; rule: Rule; reserve?: string }>;
  replacements: Replacement[];
};
const metaPath = root + "data/tour-metadata.json";
const meta = (existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : { actors: {}, films: {} }) as {
  actors: Record<string, { gender: string | null; birthMonth: number | null; tv: boolean }>;
  films: Record<string, { genres: string[]; series: string[]; directors: string[]; subjects: string[]; literary: boolean }>;
};
const wiki: Record<string, { description?: string; born?: number; citizenship?: string[] }> = JSON.parse(readFileSync(root + "data/actor-wikidata.json", "utf8"));
const photos: Record<string, unknown> = JSON.parse(readFileSync(root + "assets/img/actors/credits.json", "utf8"));
const out = process.env.TOUR_OUT ?? root + "data/tour.json";
const checkOnly = process.argv.includes("--check");
const NOW = process.env.TOUR_NOW ? Date.parse(process.env.TOUR_NOW) : Date.now(); // TOUR_NOW: simulate a later date (testing)
const DAY = 86_400_000;
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const yearChar = (y: number) => ALPHABET[(y - 2022) % 32];

// ---------- Film facts (Wikidata by title and year, plus the reference list's own tags) ----------
const rawKey = new Map<string, string>(); // "Title|year" as the graph knows it → the line's own key
for (const l of readFileSync(root + "data/film-casts.txt", "utf8").split("\n")) {
  if (!l.trim() || l.startsWith("#")) continue;
  const [title, year] = l.split("|");
  rawKey.set(`${title.replace(/ \(.*\)$/, "")}|${year}`, `${title}|${year}`);
}
const factsOf = (f: Film) => meta.films[rawKey.get(`${f.title}|${f.year}`) ?? ""];
const text = (f: Film) => [...f.tags, ...(factsOf(f)?.genres ?? []), ...(factsOf(f)?.subjects ?? [])].join(" | ").toLowerCase();
function filmTest(t: NonNullable<Rule["films"]>) {
  const genre = t.genre ? new RegExp(t.genre, "i") : null;
  const director = t.director ? new RegExp(t.director, "i") : null;
  return (f: Film) =>
    (!genre || genre.test(text(f))) &&
    (!t.blockbuster || f.tags.includes("action") || f.tags.includes("superhero") || !!factsOf(f)?.series.length || /adventure|science fiction|fantasy|superhero/.test(text(f))) &&
    (!t.series || !!factsOf(f)?.series.length) &&
    (!t.literary || !!factsOf(f)?.literary) &&
    (!director || (factsOf(f)?.directors ?? []).some((d) => director.test(d))) &&
    (t.yearFrom === undefined || f.year >= t.yearFrom) &&
    (t.yearTo === undefined || f.year <= t.yearTo);
}
const ANGLO_DESC = /^(American|British|English|Scottish|Welsh|Northern Irish|Irish|Canadian|Australian|New Zealand)\b|^[\w\s]+-(American|British|Canadian|Australian)\b|\bborn (American|British|English|Scottish|Welsh|Irish|Canadian|Australian|New Zealand)\b/i;
const ANGLO = new Set(["Q30", "Q145", "Q16", "Q408", "Q27", "Q664"]); // US, UK, Canada, Australia, Ireland, New Zealand
function partnersMax(a: string) {
  const n = new Map<string, number>();
  for (const f of filmsOf.get(a) ?? []) for (const b of f.cast) if (b !== a) n.set(b, (n.get(b) ?? 0) + 1);
  return Math.max(0, ...n.values());
}
function eligible(a: Actor, r: Rule): boolean {
  const w = wiki[a.name] ?? {};
  const m = meta.actors[a.name];
  if (r.any && !r.any.some((x) => eligible(a, x))) return false;
  if (r.actors && !r.actors.includes(a.name)) return false;
  if (r.tags && !r.tags.some((t) => a.tags?.includes(t))) return false;
  if (r.tiers && !r.tiers.includes(a.tier)) return false;
  if (r.era && !r.era.includes(a.era)) return false;
  if (r.gender && (m?.gender ? m.gender !== (r.gender === "female" ? "Q6581072" : "Q6581097") : !(r.gender === "female" ? /actress/i : /\bactor\b/i).test(w.description ?? ""))) return false;
  if (r.birthMonth && m?.birthMonth !== r.birthMonth) return false;
  if (r.bornFrom && !(w.born && w.born >= r.bornFrom)) return false;
  if (r.bornTo && !(w.born && w.born <= r.bornTo)) return false;
  if (r.tv && !m?.tv) return false;
  // Outside the English-speaking industries: a non-Anglo citizenship, and not described first as American,
  // British, Irish, Canadian, Australian or New Zealander, nor as hyphenated American (heritage, not industry).
  if (r.nonAnglo && (!(w.citizenship ?? []).some((c) => !ANGLO.has(c)) || ANGLO_DESC.test(w.description ?? ""))) return false;
  if (r.partners && partnersMax(a.name) < r.partners) return false;
  if (r.films && (filmsOf.get(a.name) ?? []).filter(filmTest(r.films)).length < (r.films.min ?? 1)) return false;
  return true;
}

// ---------- Theme pools and the audit ----------
const recognisable = (a: Actor) => a.tier === "A" || a.tier === "B";
type PoolInfo = { all: Actor[]; picked: Actor[]; note: string };
const pools = new Map<string, PoolInfo>();
function poolFor(key: string, rule: Rule): PoolInfo {
  if (pools.has(key)) return pools.get(key)!;
  const all = actors.filter((a) => eligible(a, rule));
  const linked = all.filter((a) => links.has(a.name));
  // The best-known actors first: tiers A and B, adding C only when that leaves too few to build from.
  let picked = linked.filter(recognisable);
  let note = "tiers A–B";
  if (picked.length < 24) (picked = linked.filter((a) => a.tier !== "D"), (note = "tiers A–C (too few A–B)"));
  if (picked.length < 24) (picked = linked, (note = "all tiers (small pool)"));
  const info = { all, picked, note };
  pools.set(key, info);
  return info;
}
/** Share of pairs in a pool that the reference casts connect within 5 links. */
function connectivity(pool: Actor[]) {
  if (pool.length < 2) return 0;
  const names = pool.slice(0, 60).map((a) => a.name);
  let ok = 0, n = 0;
  for (const a of names) for (const b of names) if (a < b) (n++, (dist(a, b) <= 5 ? ok++ : 0));
  return ok / n;
}

// ---------- The calendar ----------
const md = (y: number, s: string) => Date.UTC(y, Number(s.slice(0, 2)) - 1, Number(s.slice(3, 5)));
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
type Slot = { id: string; championship: string; c: Champ; year: number; startsAt: number; endsAt: number; code: string; rule: Rule; label: string; replacement?: boolean; fallbackFor?: string };
const slots: Slot[] = [];
const themeOf = (c: Champ) => cal.themes[c.theme] ?? (() => { throw new Error(`Unknown theme ${c.theme}`); })();
for (const [id, c] of Object.entries(cal.championships))
  if (!/^[A-HJ-NP-Z2-9]{3}$/.test(c.abbr)) throw new Error(`${id}: "abbr" must be three letters or digits, without I, O, 0 or 1`);
function slot(id: string, year: number, startsAt: number, endsAt: number, abbr?: string): Slot {
  const c = cal.championships[id];
  if (!c) throw new Error(`Unknown championship ${id}`);
  const t = themeOf(c);
  return { id: `${id}-${year}`, championship: id, c, year, startsAt, endsAt, code: `T${yearChar(year)}${abbr ?? c.abbr}`, rule: t.rule, label: t.label };
}
{
  const b = cal.bridge;
  slots.push(slot(b.championship, Number(b.from.slice(0, 4)), Date.parse(b.from + "T00:00:00Z"), Date.parse(b.to + "T00:00:00Z")));
}
for (const y of cal.years) {
  cal.calendar.forEach(([start, id], i) => {
    const next = cal.calendar[i + 1];
    slots.push(slot(id, y, md(y, start), next ? md(y, next[0]) : Date.UTC(y + 1, 0, 1)));
  });
}
// Replacements for dynamic slots (validated below; a failure keeps the fallback).
const warnings: string[] = [];
const replacementSlots: Slot[] = [];
for (const r of cal.replacements) {
  const base = slots.find((s) => iso(s.startsAt) === r.slot);
  if (!base || base.c.tier !== 3) { warnings.push(`Replacement for ${r.slot}: no Special Event starts that day; ignored.`); continue; }
  if (base.startsAt <= NOW) { warnings.push(`Replacement for ${r.slot}: that championship has already started and is frozen; ignored.`); continue; }
  const from = r.from ? Date.parse(r.from + "T00:00:00Z") : base.startsAt;
  const to = r.to ? Date.parse(r.to + "T00:00:00Z") + DAY : base.endsAt;
  if (from > base.startsAt && to < base.endsAt) { warnings.push(`Replacement for ${r.slot}: it must start on the slot's first day or run to its last day (the fallback keeps the rest); ignored.`); continue; }
  if (!(from >= base.startsAt && to <= base.endsAt && from < to)) { warnings.push(`Replacement for ${r.slot}: dates must stay within ${iso(base.startsAt)}–${iso(base.endsAt - DAY)}; ignored.`); continue; }
  const theme = r.theme ? cal.themes[r.theme] : null;
  const c: Champ = { ...base.c, detail: undefined, ...r, tier: 3, abbr: (r.abbr ?? "").toUpperCase(), major: undefined } as Champ;
  if (!/^[A-HJ-NP-Z2-9]{3}$/.test(c.abbr) || Object.values(cal.championships).some((x) => x.abbr === c.abbr)) { warnings.push(`Replacement for ${r.slot}: give a new three-letter "abbr" (letters, no I or O); ignored.`); continue; }
  const rule = r.rule ?? theme?.rule;
  if (!rule) { warnings.push(`Replacement for ${r.slot}: give a "theme" or a "rule"; ignored.`); continue; }
  replacementSlots.push({ ...base, id: `${slugify(c.name)}-${base.year}`, championship: slugify(c.name), c, startsAt: from, endsAt: to, code: `T${yearChar(base.year)}${c.abbr}`, rule, label: r.label ?? theme?.label ?? "Custom theme", replacement: true, fallbackFor: base.id });
}
function slugify(s: string) { return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""); }

// ---------- Generation ----------
type Stored = { code: string; holes: Hole[]; settings: { holes: number; timer: number; difficulty: Diff }; createdAt: number; [k: string]: unknown };
type Edition = { id: string; championship: string; year: number; name: string; tier: number; major?: string; description: string; detail?: string; theme: string; difficulty: Diff; timer: number; icon: string;
  startsAt: number; endsAt: number; codes: { "9": string; "18": string }; pars: { "9": number; "18": number }; replacement?: boolean; hash: string };
const prev = existsSync(out) && !process.argv.includes("--draft") ? (JSON.parse(readFileSync(out, "utf8")) as { editions: Edition[]; courses: Stored[] }) : { editions: [], courses: [] };
const prevCourses = new Map(prev.courses.map((c) => [c.code, c]));
const prevEditions = new Map(prev.editions.map((e) => [e.id, e]));
// What the holes depend on (the clock doesn't change them). Older builds also hashed the clock: still accepted.
const hashOf = (s: Slot) => JSON.stringify([s.code, s.c.difficulty, s.rule, s.startsAt]);
const legacyHash = (s: Slot, timer: number) => JSON.stringify([s.code, s.c.difficulty, timer, s.rule, s.startsAt]);
const report: string[] = [];
const courses: Stored[] = [];
const editions: Edition[] = [];
let recent: string[][] = [];

// No hole may repeat a start–target pairing that can already be played: a permanent (official or
// Weekly) course, or an earlier Tour edition (replayable once closed). Either direction counts.
const pairOf = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const officialCourses = (JSON.parse(readFileSync(root + "data/official-courses.json", "utf8")) as { courses: { holes: Hole[] }[] }).courses;
const permanentPairs = new Set(officialCourses.flatMap((c) => c.holes.map((h) => pairOf(h.start, h.target))));
// Monthly editions of the Official Courses too, so a new championship is never rehearsed on one.
const editionsFile = root + "data/official-editions.json";
if (existsSync(editionsFile))
  for (const m of JSON.parse(readFileSync(editionsFile, "utf8")).months as { courses: Record<string, Record<string, [string, string, number][]>> }[])
    for (const c of Object.values(m.courses)) for (const holes of Object.values(c)) for (const [a, b] of holes) permanentPairs.add(pairOf(a, b));
const tourPairs = new Set<string>();
function validate(holes: Hole[], ok: Set<string>, n: number): string | null {
  if (holes.length !== n) return `${holes.length} holes`;
  const seen = new Set<string>();
  for (const [i, h] of holes.entries()) {
    if (i && h.start !== holes[i - 1].target) return `hole ${i + 1} doesn't start at the previous target`;
    if (!ok.has(h.start) || !ok.has(h.target)) return `hole ${i + 1} has an actor outside the theme`;
    const d = dist(h.start, h.target);
    if (!(d >= 1 && d <= h.par && d <= 5)) return `hole ${i + 1} has no proved route within par`;
    if (h.par < 4 || h.par > 7) return `hole ${i + 1} par ${h.par}`;
    if (permanentPairs.has(pairOf(h.start, h.target))) return `hole ${i + 1} repeats a pairing from a permanent course`;
    if (tourPairs.has(pairOf(h.start, h.target))) return `hole ${i + 1} repeats a pairing from an earlier championship`;
    for (const a of i ? [h.target] : [h.start, h.target]) { if (seen.has(a)) return `${a} appears twice`; seen.add(a); }
  }
  return null;
}
function seedOf(s: string) { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; }

// --draft (local testing only, never committed): a theme that can't be built yet uses any linked actors.
const draft = process.argv.includes("--draft");
function build(s: Slot): Edition | null {
  let p = poolFor(s.replacement ? s.id : s.c.theme, s.rule);
  if (draft && p.all.length < 12) p = poolFor(`draft-${s.id}`, {} as Rule);
  const ok = new Set(p.all.map((a) => a.name));
  const kept = prevEditions.get(s.id);
  const frozen = kept && kept.startsAt <= NOW;
  const reuse = kept && (frozen || kept.hash === hashOf(s) || kept.hash === legacyHash(s, kept.timer));
  const lens = { "9": 9, "18": 18 } as const;
  const made: Record<string, Stored> = {};
  for (const len of ["9", "18"] as const) {
    const code = s.code + (len === "9" ? "9" : "X");
    const old = prevCourses.get(code);
    let holes = reuse && old && (frozen || !validate(old.holes, ok, lens[len])) ? old.holes : null;
    if (!holes) {
      const avoid = new Set(recent.flat());
      for (let t = 0; t < 80 && !holes; t++) {
        const h = generate(p.picked, lens[len], s.c.difficulty, seededRng(seedOf(code) + t * 7919), avoid);
        if (h && !validate(h, ok, lens[len])) holes = h;
      }
    }
    const problem = holes ? (frozen ? null : validate(holes, ok, lens[len])) : "could not build a course";
    if (problem) { warnings.push(`${s.id} ${len} holes: ${problem}`); return null; }
    made[len] = {
      code, kind: "generated", name: `${s.c.name} ${s.year}`, description: s.c.description, creator: "6° to the pin", createdAt: s.startsAt,
      settings: { holes: lens[len], timer: s.c.timer, difficulty: s.c.difficulty }, holes: holes!, icon: s.c.icon, visibility: "public", publishedAt: s.startsAt,
      category: "tour", official: true, family: s.championship, tour: s.id,
    };
    if (frozen && old) made[len] = old; // exactly as published
    made[len].holes.forEach((h) => tourPairs.add(pairOf(h.start, h.target)));
  }
  for (const c of Object.values(made)) (courses.push(c), c.holes.forEach((h) => tourPairs.add(pairOf(h.start, h.target))));
  recent = [...recent, [...made["9"].holes, ...made["18"].holes].flatMap((h) => [h.start, h.target])].slice(-2);
  const par = (c: Stored) => c.holes.reduce((n, h) => n + h.par, 0);
  return {
    id: s.id, championship: s.championship, year: s.year, name: s.c.name, tier: s.c.tier, ...(s.c.major ? { major: s.c.major } : {}), description: s.c.description, ...(s.c.detail ? { detail: s.c.detail } : {}), theme: s.label,
    difficulty: made["9"].settings.difficulty, timer: made["9"].settings.timer, icon: s.c.icon, startsAt: s.startsAt, endsAt: s.endsAt,
    codes: { "9": made["9"].code, "18": made["18"].code }, pars: { "9": par(made["9"]), "18": par(made["18"]) }, ...(s.replacement ? { replacement: true } : {}),
    hash: frozen ? kept!.hash : hashOf(s),
  };
}

// Fallbacks first (so a replacement can fall back), then each replacement splits its slot.
const built = new Map<string, Edition>();
for (const s of slots) {
  const e = build(s);
  if (!e) throw new Error(`Could not build a valid ${s.id}: ${warnings.at(-1)}`);
  built.set(s.id, e);
}
for (const r of replacementSlots) {
  const e = build(r);
  if (!e) { warnings.push(`Replacement ${r.id} failed validation: the fallback ${r.fallbackFor} stays.`); continue; }
  const base = built.get(r.fallbackFor!)!;
  // The fallback keeps whatever part of the slot the replacement leaves (if any).
  const parts: Edition[] = [];
  if (r.startsAt > base.startsAt) parts.push({ ...base, endsAt: r.startsAt });
  parts.push(e);
  if (r.endsAt < base.endsAt) parts.push({ ...base, startsAt: r.endsAt });
  built.delete(r.fallbackFor!);
  for (const p of parts) built.set(p.id, p);
}
editions.push(...[...built.values()].sort((a, b) => a.startsAt - b.startsAt));
const usedCodes = new Set(editions.flatMap((e) => [e.codes["9"], e.codes["18"]]));
const finalCourses = courses.filter((c, i, a) => usedCodes.has(c.code) && a.findIndex((x) => x.code === c.code) === i);
// Frozen editions from earlier builds are never dropped.
for (const e of prev.editions) if (e.startsAt <= NOW && !editions.some((x) => x.id === e.id)) throw new Error(`Started edition ${e.id} is missing`);

// ---------- Calendar checks ----------
for (let i = 1; i < editions.length; i++) {
  const a = editions[i - 1], b = editions[i];
  if (a.endsAt !== b.startsAt) throw new Error(`Gap or overlap between ${a.id} (ends ${iso(a.endsAt)}) and ${b.id} (starts ${iso(b.startsAt)})`);
}
const y27 = editions.filter((e) => e.year === 2027);
const tierCount = (t: number) => y27.filter((e) => e.tier === t).length;
report.push(`2027: ${y27.length} championships (${tierCount(1)} Majors, ${tierCount(2)} Annual Championships, ${tierCount(3)} Special Events); ${editions.length} editions in all, ${finalCourses.length} courses; calendar continuous from ${iso(editions[0].startsAt)} to ${iso(editions.at(-1)!.endsAt)}.`);

// ---------- Audit ----------
const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : "–");
const used = new Map<string, Edition[]>();
for (const e of editions) used.set(e.theme, [...(used.get(e.theme) ?? []), e]);
const lines = [
  "# The 6° Tour: actor database and course audit",
  "",
  `Generated by \`scripts/build-tour.ts\` on ${iso(NOW)}. Eligibility uses verified data only: the tags in data/actors.csv, Wikidata facts (data/actor-wikidata.json, data/tour-metadata.json) and the reference casts in data/film-casts.txt (${rawKey.size} films, ${Object.keys(meta.films).length} matched to Wikidata). "Recognisable" means tier A or B in data/actors.csv. Connectivity is the share of pairs of recognisable actors that the reference casts connect within 5 links. Photo coverage counts recognisable eligible actors with a licensed photo.`,
  "",
  "| Theme | Eligible | Recognisable | In reference casts | Pool used | Photos | Connectivity | Courses (par 9 / 18) | Limitations |",
  "|---|---|---|---|---|---|---|---|---|",
];
for (const [label, list] of used) {
  const e0 = list[0];
  const key = list.some((e) => e.replacement) ? e0.id.replace(/-\d{4}$/, "") : cal.championships[e0.championship]?.theme;
  const p = [...pools.entries()].find(([k]) => k === key || k === e0.id)?.[1] ?? poolFor(key!, cal.themes[key!]?.rule ?? {});
  const rec = p.all.filter(recognisable);
  const conn = connectivity(rec.filter((a) => links.has(a.name)));
  const limits = [rec.length < 30 ? `only ${rec.length} recognisable actors` : "", p.note !== "tiers A–B" ? p.note : "", conn < 0.6 ? "sparse connections" : ""].filter(Boolean).join("; ") || "none";
  lines.push(`| ${label} (${[...new Set(list.map((e) => e.name))].join(", ")}) | ${p.all.length} | ${rec.length} | ${p.all.filter((a) => links.has(a.name)).length} | ${p.picked.length} (${p.note}) | ${pct(rec.filter((a) => photos[a.name]).length, rec.length)} | ${pct(Math.round(conn * 100), 100)} | ${list.map((e) => `${e.year}: ${e.pars["9"]} / ${e.pars["18"]}`).join(", ")} | ${limits} |`);
}
lines.push("", "## Reserve themes (for replacing dynamic championships)", "", "| Reserve championship | Theme | Eligible | Recognisable | Note |", "|---|---|---|---|---|");
for (const [id, t] of Object.entries(cal.themes)) {
  if (!t.reserve) continue;
  const p = poolFor("reserve:" + id, t.rule);
  const rec = p.all.filter(recognisable).length;
  lines.push(`| ${t.reserve} | ${t.label} | ${p.all.length} | ${rec} | ${p.all.length < 12 ? "not enough data yet: needs a curated actor list or a broader rule" : rec < 30 ? "workable with tier C actors" : "ready"} |`);
}
lines.push("", "## Courses", "", "| Edition | Dates (UTC) | Tier | Timer | Difficulty | 9 holes | 18 holes |", "|---|---|---|---|---|---|---|");
for (const e of editions) lines.push(`| ${e.name} ${e.year}${e.replacement ? " (replacement)" : ""} | ${iso(e.startsAt)} – ${iso(e.endsAt - DAY)} | ${cal.tiers[e.tier].name} | ${e.timer}s | ${e.difficulty} | ${e.codes["9"]}, par ${e.pars["9"]} | ${e.codes["18"]}, par ${e.pars["18"]} |`);
if (warnings.length) lines.push("", "## Warnings", "", ...warnings.map((w) => `- ${w}`));

// Hole-level quality summary for the report.
const repeats = finalCourses.map((c) => new Set(c.holes.flatMap((h) => [h.start, h.target])).size === c.holes.length + 1).every(Boolean);
const photoHoles = finalCourses.flatMap((c) => c.holes.flatMap((h) => [h.start, h.target]));
report.push(`Every course validated: themed start and target actors, chained holes, routes within par, no actor repeated on a course, no start–target pairing that could be played first (permanent courses, earlier championships, the other length): ${repeats ? "yes" : "NO"}. Actors on Tour cards with a photo: ${pct(photoHoles.filter((a) => photos[a]).length, photoHoles.length)}.`);
for (const w of warnings) report.push("Warning: " + w);
console.log(report.join("\n"));
void distances;
if (!checkOnly) {
  writeFileSync(out, JSON.stringify({ note: (draft ? "DRAFT (local testing only; rebuild before committing). " : "") + "The 6° Tour editions and their frozen courses. Built by scripts/build-tour.ts from data/tour-calendar.json; started editions never change.", tiers: cal.tiers, editions, courses: finalCourses }, null, 1) + "\n");
  if (!draft && !process.env.TOUR_OUT) writeFileSync(root + "docs/tour-audit.md", lines.join("\n") + "\n");
}
