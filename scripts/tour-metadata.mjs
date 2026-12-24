#!/usr/bin/env node
/**
 * One-time data import for The 6° Tour themes (run by hand, never at runtime).
 * Reads verified facts from Wikidata and saves them to data/tour-metadata.json:
 *   - actors (by the Wikidata items in data/actor-wikidata.json): sex or gender (P21),
 *     birth month (P569), and whether they are also a television actor (P106);
 *   - reference films (data/film-casts.txt, matched by title and year): genres (P136),
 *     film series (P179), director (P57), main subjects (P921) and whether the film is
 *     based on (P144) a literary work (novel, play, short story...).
 * Nothing is inferred beyond these statements; films that can't be matched are listed.
 *
 *   NODE_USE_ENV_PROXY=1 node scripts/tour-metadata.mjs
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const OUT = new URL("../data/tour-metadata.json", import.meta.url);
const API = "https://www.wikidata.org/w/api.php?format=json&";
const UA = "SixToThePinDataImport/1.0 (https://bit.ly/sixtothepin; one-time film metadata import)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ids = (claims, p) => (claims?.[p] ?? []).map((c) => c.mainsnak?.datavalue?.value?.id).filter(Boolean);

// Wikimedia rate limits: one request at a time, a pause between them, longer pauses after a 429.
let last = 0;
async function get(url, html = false) {
  for (let i = 0; i < 8; i++) {
    await sleep(Math.max(0, last + 800 - Date.now()));
    last = Date.now();
    const res = await fetch(url, { headers: { "user-agent": UA } }).catch(() => null);
    if (res?.ok) return html ? res.text() : res.json();
    if (res?.status === 404) return null;
    await sleep(10_000 * (i + 1));
  }
  throw new Error("Wikidata unavailable: " + url.slice(0, 100));
}
const api = (q) => get(API + q);
const entity = async (q) => (await get(`https://www.wikidata.org/wiki/Special:EntityData/${q}.json`))?.entities?.[q] ?? null;
async function entities(list, props) {
  const out = {};
  for (let i = 0; i < list.length; i += 50) {
    const r = await api(`action=wbgetentities&props=${props}&languages=en&ids=${list.slice(i, i + 50).join("|")}`);
    Object.assign(out, r.entities ?? {});
  }
  return out;
}

const out = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { actors: {}, films: {}, unmatched: [] };

// ---------- Actors ----------
const wiki = JSON.parse(readFileSync(new URL("../data/actor-wikidata.json", import.meta.url), "utf8"));
const byQid = new Map(Object.entries(wiki).filter(([, v]) => v?.qid).map(([name, v]) => [v.qid, name]));
const todo = [...byQid.keys()].filter((q) => !out.actors[byQid.get(q)]);
console.log(`actors to fetch: ${todo.length}`);
let n = 0;
for (const q of todo) {
  const e = await entity(q);
  if (!e) continue;
  const t = e.claims?.P569?.[0]?.mainsnak?.datavalue?.value?.time;
  out.actors[byQid.get(q)] = {
    gender: ids(e.claims, "P21")[0] ?? null,
    birthMonth: t && t.slice(6, 8) !== "00" ? Number(t.slice(6, 8)) : null,
    tv: ids(e.claims, "P106").includes("Q10798782"),
  };
  if (++n % 50 === 0) (writeFileSync(OUT, JSON.stringify(out, null, 1)), console.log(`actors ${n}/${todo.length}`));
}
writeFileSync(OUT, JSON.stringify(out, null, 1));

// ---------- Films ----------
const films = readFileSync(new URL("../data/film-casts.txt", import.meta.url), "utf8")
  .split("\n").filter((l) => l.trim() && !l.startsWith("#"))
  .map((l) => { const [title, year] = l.split("|"); return { key: `${title}|${year}`, title: title.replace(/ \(.*\)$/, ""), year: +year }; });
const left = films.filter((f) => !out.films[f.key]);
console.log(`films to match: ${left.length}`);
out.pending ??= {};
const basedOn = new Set();
const refs = new Set();
let m = 0;
for (const f of left) {
  if (out.pending[f.key] || out.unmatched.includes(f.key)) continue;
  const page = await get(`https://www.wikidata.org/w/index.php?title=Special:Search&ns0=1&fulltext=1&limit=10&search=${encodeURIComponent(`${f.title} ${f.year} film`)}`, true);
  const search = [...(page ?? "").matchAll(/<li class="mw-search-result[\s\S]*?href="\/wiki\/(Q\d+)"[\s\S]*?<\/li>/g)].map((m) => ({
    id: m[1],
    description: (m[0].match(/wb-itemlink-description">([\s\S]*?)<\/span><\/div>/)?.[1] ?? "").replace(/<[^>]+>/g, ""),
  }));
  const hit = search.find((s) => /\bfilm\b/i.test(s.description ?? "") && [f.year, f.year - 1, f.year + 1].some((y) => (s.description ?? "").includes(String(y))));
  if (!hit) { out.unmatched.push(f.key); if (out.unmatched.length % 50 === 0) console.log(`unmatched ${out.unmatched.length}`); continue; }
  const c = (await entity(hit.id))?.claims;
  out.pending[f.key] = { qid: hit.id, P136: ids(c, "P136"), P179: ids(c, "P179"), P57: ids(c, "P57"), P921: ids(c, "P921"), P144: ids(c, "P144") };
  if (++m % 50 === 0) (writeFileSync(OUT, JSON.stringify(out, null, 1)), console.log(`films ${m}/${left.length}`));
}
for (const v of Object.values(out.pending)) { for (const p of ["P136", "P179", "P57", "P921"]) v[p].forEach((q) => refs.add(q)); v.P144.forEach((q) => basedOn.add(q)); }
writeFileSync(OUT, JSON.stringify(out, null, 1));
const labels = {};
let k = 0;
for (const q of new Set([...refs, ...basedOn])) {
  const e = await entity(q);
  labels[q] = { labels: { en: { value: e?.labels?.en?.value ?? e?.labels?.mul?.value ?? q } }, descriptions: { en: { value: e?.descriptions?.en?.value ?? "" } } };
  if (++k % 100 === 0) console.log(`labels ${k}`);
}
const label = (q) => labels[q]?.labels?.en?.value ?? q;
const LITERARY = /\b(novel|novella|novelette|play|short story|book|memoir|poem|fairy tale|literary work|stage play|story by|novel series)\b/i;
for (const [key, v] of Object.entries(out.pending)) {
  const d = (q) => labels[q]?.descriptions?.en?.value ?? "";
  out.films[key] = {
    qid: v.qid,
    genres: v.P136.map(label),
    series: v.P179.map(label),
    directors: v.P57.map(label),
    subjects: v.P921.map(label),
    literary: v.P144.some((q) => LITERARY.test(d(q)) && !/comic|film|television|video game/i.test(d(q))),
    basedOn: v.P144.map((q) => `${label(q)} (${d(q)})`),
  };
}
delete out.pending;
out.note = "Facts from Wikidata (CC0) for The 6° Tour themes, built by scripts/tour-metadata.mjs. gender is a Wikidata item (Q6581072 female, Q6581097 male).";
writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log(`films matched: ${Object.keys(out.films).length}, unmatched: ${out.unmatched.length}`);
