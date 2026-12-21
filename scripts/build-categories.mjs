#!/usr/bin/env node
/**
 * Build data/actor-categories.json (actor name -> category ids) from:
 *  - data/actor-wikidata.json (scripts/wikidata-actors.mjs): citizenship and acting Academy Awards;
 *  - data/curated-categories.json: hand-curated action, comedy and superhero lists.
 * Era categories (classic, 1980s and 1990s, modern) come from data/actors.csv at runtime.
 *
 *   node scripts/build-categories.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8");
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

const names = read("actors.csv").split(/\r?\n/).slice(1).filter(Boolean)
  .map((l) => (l.startsWith('"') ? l.slice(1, l.indexOf('"', 1)) : l.split(",")[0]));
const wd = JSON.parse(read("actor-wikidata.json"));
const curated = JSON.parse(read("curated-categories.json"));

// Wikidata items: United States; United Kingdom (and its countries, and the pre-1927 UK); Australia.
const NATION = {
  american: ["Q30"],
  british: ["Q145", "Q174193", "Q21", "Q22", "Q25", "Q26"],
  australian: ["Q408"],
};
// Academy Awards for Best Actor, Best Actress, Best Supporting Actor, Best Supporting Actress.
const OSCARS = ["Q103916", "Q103618", "Q106291", "Q106301"];

const curatedSets = Object.fromEntries(["action", "comedy", "superhero"].map((k) => [k, new Set(curated[k].map(norm))]));
const out = {};
const counts = {};
for (const name of names) {
  const tags = [];
  const w = wd[name];
  if (w) {
    for (const [tag, qs] of Object.entries(NATION)) if (w.citizenship.some((c) => qs.includes(c))) tags.push(tag);
    if (w.awards.some((a) => OSCARS.includes(a))) tags.push("oscar");
  }
  for (const [tag, set] of Object.entries(curatedSets)) if (set.has(norm(name))) tags.push(tag);
  if (tags.length) out[name] = tags;
  for (const t of tags) counts[t] = (counts[t] ?? 0) + 1;
}
writeFileSync(new URL("../data/actor-categories.json", import.meta.url), JSON.stringify(out) + "\n");
console.log(counts, `${Object.keys(wd).filter((n) => wd[n]).length} of ${names.length} actors matched on Wikidata`);
