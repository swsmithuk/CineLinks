#!/usr/bin/env node
/**
 * One-time photo import (run by hand, never at runtime). Picks the most
 * widely known tier-A actors whose Wikidata record (data/actor-wikidata.json,
 * matched through their English Wikipedia article) names a Commons portrait,
 * checks each file's licence and author on Wikimedia Commons, and saves a
 * small square WebP to public/img/actors/ with its credit in
 * public/img/actors/credits.json.
 *
 *   NODE_USE_ENV_PROXY=1 node scripts/actor-photos.mjs [count=50]
 *
 * A file is used only when:
 *  - it is the actor's own Wikidata "image" (P18), so it is tied to that
 *    person's identity, and its file name or description names the actor;
 *  - its licence is free for reuse with attribution (CC BY, CC BY-SA),
 *    CC0 or public domain. GFDL-only and anything unclear is skipped.
 * Needs ImageMagick (`convert`) with WebP support.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const COUNT = Number(process.argv[2] ?? 50);
const UA = "CineLinksDataImport/1.0 (https://github.com/swsmithuk/CineLinks; one-time actor photo import)";
const DIR = new URL("../public/img/actors/", import.meta.url);
const CREDITS = new URL("credits.json", DIR);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const wd = JSON.parse(readFileSync(new URL("../data/actor-wikidata.json", import.meta.url), "utf8"));
const tiers = new Map(
  readFileSync(new URL("../data/actors.csv", import.meta.url), "utf8")
    .split(/\r?\n/).slice(1).filter(Boolean)
    .map((l) => {
      const cells = l.startsWith('"') ? [l.slice(1, l.indexOf('"', 1)), ...l.slice(l.indexOf('"', 1) + 2).split(",")] : l.split(",");
      return [cells[0], cells[1]];
    }),
);
mkdirSync(DIR, { recursive: true });
const credits = existsSync(CREDITS) ? JSON.parse(readFileSync(CREDITS, "utf8")) : {};

async function get(url) {
  for (let i = 0; i < 8; i++) {
    const res = await fetch(url, { headers: { "user-agent": UA } });
    if (res.status === 429 || res.status >= 500) {
      await sleep(30000 * (i + 1));
      continue;
    }
    return res;
  }
  throw new Error("rate limited: " + url);
}

/** File slug used in URLs: ascii letters and digits only. */
export const slug = (name) =>
  name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Wiki markup to plain text: links, templates, tags. */
function plain(s) {
  return String(s ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\{\{\s*creator\s*:\s*([^}|]+)[^}]*\}\}/gi, "$1")
    .replace(/\{\{\s*(?:c|u|user)\s*\|([^{}]*)\}\}/gi, (_, a) => a.split("|").filter((x) => !x.includes("=")).pop() ?? "")
    .replace(/\{\{[^{}]*\}\}/g, "")
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, "$1")
    .replace(/\[\S+\s+([^\]]+)\]/g, "$1")
    .replace(/\[\S+\]/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/'{2,}/g, "")
    .replace(/\s*\(\d{4}\s*[-–]\s*\d{4}\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/[\s.,;:]+$/, "")
    .replace(/^(?:none visible|unknown|not stated)\s*[/,;-]\s*/i, "")
    .trim();
}

/** A field of {{Information}}: everything up to the next top-level "|name=" line. */
function field(text, name) {
  const m = new RegExp(`\\|\\s*${name}\\s*=`, "i").exec(text);
  if (!m) return "";
  let depth = 0;
  let i = m.index + m[0].length;
  const start = i;
  for (; i < text.length; i++) {
    const two = text.slice(i, i + 2);
    if (two === "{{" || two === "[[") (depth++, i++);
    else if (two === "}}" || two === "]]") {
      if (depth === 0) break;
      depth--;
      i++;
    } else if (text[i] === "\n" && depth === 0 && /^\n\s*\|/.test(text.slice(i, i + 40))) break;
  }
  return text.slice(start, i).trim();
}

/** {{Creator|Wikidata=Q…}} names the author by Wikidata item: use its English label. */
async function resolveCreators(s) {
  for (const m of [...s.matchAll(/\{\{\s*creator\s*\|[^}]*wikidata\s*=\s*(Q\d+)[^}]*\}\}/gi)]) {
    const res = await get(`https://www.wikidata.org/wiki/Special:EntityData/${m[1]}.json`);
    const label = res.ok ? (await res.json()).entities?.[m[1]]?.labels?.en?.value : null;
    s = s.replace(m[0], label ?? "");
  }
  return s;
}

const LICENCES = [
  [/\bcc-zero\b|\bcc0\b/i, "CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/"],
  [/\bcc-by-sa-(\d\.\d)/i, "CC BY-SA $1", "https://creativecommons.org/licenses/by-sa/$1/"],
  [/\bcc-by-(\d\.\d)/i, "CC BY $1", "https://creativecommons.org/licenses/by/$1/"],
  [/\{\{\s*PD-[\w-]+/i, "Public domain", "https://commons.wikimedia.org/wiki/Help:Public_domain"],
];
/** The licence a file's wikitext grants, or null if it isn't one we accept. */
function licenceOf(text) {
  const body = text.replace(/<!--[\s\S]*?-->/g, "");
  for (const [re, label, url] of LICENCES) {
    const m = body.match(re);
    if (m) return { licence: label.replace("$1", m[1] ?? ""), licenceUrl: url.replace("$1", m[1] ?? "") };
  }
  return null;
}

const candidates = Object.entries(wd)
  .filter(([name, f]) => f?.image && tiers.get(name) === "A")
  .sort((a, b) => b[1].sitelinks - a[1].sitelinks);

let kept = Object.keys(credits).length;
for (const [name, f] of candidates) {
  if (kept >= COUNT) break;
  if (credits[name]) continue;
  const file = f.image;
  const title = "File:" + file.replace(/ /g, "_");
  const raw = await get(`https://commons.wikimedia.org/w/index.php?title=${encodeURIComponent(title)}&action=raw`);
  if (!raw.ok) {
    console.log("skip (no file page)", name);
    continue;
  }
  const text = await raw.text();
  const lic = licenceOf(text);
  if (!lic) {
    console.log("skip (licence)", name, file);
    continue;
  }
  const surname = name.split(/\s+/).pop().normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const about = (file + " " + plain(field(text, "description"))).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  if (!about.includes(surname)) {
    console.log("skip (name not in file)", name, file);
    continue;
  }
  const rawAuthor = field(text, "author") || field(text, "photographer");
  const author = plain(await resolveCreators(rawAuthor)).slice(0, 120);
  // Stock agencies claim rights whatever the tag says: leave such files out.
  if (/getty|alamy|shutterstock|corbis|associated press/i.test(rawAuthor + " " + field(text, "source"))) {
    console.log("skip (stock agency)", name, file);
    continue;
  }
  // Creative Commons licences need a named author; public-domain files don't.
  if (!author && lic.licence !== "Public domain") {
    console.log("skip (no author)", name, file);
    continue;
  }
  // Commons' own 330px thumbnail (a standard size), addressed by the file name's MD5 path.
  const name_ = file.replace(/ /g, "_");
  const h = createHash("md5").update(name_).digest("hex");
  const enc = encodeURIComponent(name_);
  const img = await get(`https://upload.wikimedia.org/wikipedia/commons/thumb/${h[0]}/${h.slice(0, 2)}/${enc}/330px-${enc}${/\.tiff?$/i.test(name_) ? ".jpg" : ""}`);
  if (!img.ok) {
    console.log("skip (download)", name);
    continue;
  }
  const out = slug(name) + ".webp";
  const tmp = new URL("_tmp", DIR);
  writeFileSync(tmp, Buffer.from(await img.arrayBuffer()));
  // Square, faces are usually in the upper part of a portrait; 160px covers the
  // largest (58px) avatar at 2x with room to spare.
  execFileSync("convert", [tmp.pathname + "[0]", "-auto-orient", "-resize", "160x160^", "-gravity", "north", "-crop", "160x160+0+0", "+repage", "-strip", "-quality", "70", new URL(out, DIR).pathname]);
  execFileSync("rm", [tmp.pathname]);
  credits[name] = {
    file: out,
    qid: f.qid,
    source: "https://commons.wikimedia.org/wiki/" + encodeURIComponent(title).replace(/%3A/g, ":"),
    photographer: author || "Unknown photographer",
    ...lic,
    attribution: `${author || "Unknown photographer"}, ${lic.licence}, via Wikimedia Commons`,
  };
  kept++;
  console.log(`${kept}/${COUNT}`, name, "·", lic.licence, "·", author);
  writeFileSync(CREDITS, JSON.stringify(credits, null, 1));
  await sleep(6000);
}
writeFileSync(CREDITS, JSON.stringify(credits, null, 1));
console.log(kept, "photos");
