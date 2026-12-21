#!/usr/bin/env node
/**
 * One-time data import (run by hand, never at runtime): match every actor in
 * data/actors.csv to their Wikidata record and save the facts used for actor
 * categories and photographs to data/actor-wikidata.json.
 *
 *   NODE_USE_ENV_PROXY=1 node scripts/wikidata-actors.mjs   # all actors (resumes)
 *
 * A match must be a human whose occupation is acting or comedy (the item
 * linked to the actor's English Wikipedia article). Unmatched actors are
 * listed so they can be checked by hand.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const OUT = new URL("../data/actor-wikidata.json", import.meta.url);
const UA = "CineLinksDataImport/1.0 (https://cinelinks.cinelinks.workers.dev; one-time actor metadata import)";
const ACTING = new Set(["Q33999", "Q10800557", "Q10798782", "Q245068", "Q2405480", "Q2259451", "Q4610556", "Q11481802", "Q36180", "Q177220", "Q488111", "Q3282637", "Q2526255", "Q578109"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ids = (claims, p) => (claims?.[p] ?? []).map((c) => c.mainsnak?.datavalue?.value?.id).filter(Boolean);
const str = (claims, p) => claims?.[p]?.[0]?.mainsnak?.datavalue?.value ?? null;
const year = (claims, p) => {
  const t = claims?.[p]?.[0]?.mainsnak?.datavalue?.value?.time;
  return t ? Number(t.slice(1, 5)) : null;
};

const names = readFileSync(new URL("../data/actors.csv", import.meta.url), "utf8")
  .split(/\r?\n/).slice(1).filter(Boolean)
  .map((l) => (l.startsWith('"') ? l.slice(1, l.indexOf('"', 1)) : l.split(",")[0]));
const out = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : {};

/** The facts kept for an actor's Wikidata entity, or null if it isn't a performer. */
function facts(e) {
  if (!e?.claims || !ids(e.claims, "P31").includes("Q5")) return null;
  if (!ids(e.claims, "P106").some((o) => ACTING.has(o))) return null;
  return {
    qid: e.id,
    label: e.labels?.en?.value ?? null,
    description: e.descriptions?.en?.value ?? null,
    sitelinks: Object.keys(e.sitelinks ?? {}).length,
    born: year(e.claims, "P569"),
    citizenship: ids(e.claims, "P27"),
    awards: ids(e.claims, "P166"),
    image: str(e.claims, "P18"),
  };
}
const save = () => writeFileSync(OUT, JSON.stringify(out, null, 1));

// Each actor: the Wikidata item linked to their English Wikipedia article
// ("Name", then "Name (actor)" / "(actress)"), read from the item's JSON
// export. Plain page endpoints, one request at a time.
const WIKI = "https://www.wikidata.org/wiki/";
async function get(url, redirect = "follow") {
  for (let i = 0; i < 6; i++) {
    const res = await fetch(url, { headers: { "user-agent": UA }, redirect });
    if (res.status === 429 || res.status >= 500) {
      await sleep(20000 * (i + 1));
      continue;
    }
    return res;
  }
  throw new Error(`Gave up on ${url}`);
}
const PERFORMER = /act(?:or|ress)|perform|comedian|entertain|film|television|stunt|voice/i;
async function itemFor(title) {
  const res = await get(`${WIKI}Special:ItemByTitle/enwiki/${encodeURIComponent(title.replace(/ /g, "_"))}`, "manual");
  const q = res.headers.get("location")?.match(/\/wiki\/(Q\d+)$/)?.[1];
  if (!q) return null;
  const data = await (await get(`${WIKI}Special:EntityData/${q}.json`)).json();
  const e = data.entities?.[q] ?? Object.values(data.entities ?? {})[0];
  return e ? facts({ ...e, id: e.id ?? q }) : null;
}
let n = 0;
for (const name of names) {
  if (name in out) continue;
  // The plain name can be someone else (Graham Greene the novelist): prefer an
  // item that describes a performer, else the first match.
  let found = null;
  for (const t of [name, `${name} (actor)`, `${name} (actress)`]) {
    const item = await itemFor(t);
    await sleep(400);
    if (item && PERFORMER.test(item.description ?? "")) {
      found = item;
      break;
    }
    found ??= item;
  }
  out[name] = found;
  if (++n % 20 === 0) {
    save();
    console.log(`${Object.keys(out).length}/${names.length}`);
  }
}
save();
const missing = names.filter((n) => !out[n]);
console.log(`Done. ${names.length - missing.length} matched, ${missing.length} unmatched${missing.length ? ": " + missing.join(", ") : ""}`);
