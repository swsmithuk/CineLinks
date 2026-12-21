#!/usr/bin/env node
/**
 * Actor photo coverage: find, verify and store a licensed photo for every
 * actor in data/actors.csv. Run by hand, never at runtime; resumable and
 * safe to re-run. Uses only free Wikimedia page endpoints (no API keys).
 *
 *   NODE_USE_ENV_PROXY=1 node scripts/photo-coverage.mjs            # source missing photos
 *   node scripts/photo-coverage.mjs --report                        # just the coverage report
 *   NODE_USE_ENV_PROXY=1 node scripts/photo-coverage.mjs --retry    # also retry earlier failures
 *   ... --limit 100   --only "Tom Hanks,Meryl Streep"   --concurrency 3
 *
 * For each actor without an approved photo, candidates are tried in order:
 *   1. a manual choice in data/photo-overrides.json ({"Name": {"file": "File:…"}}),
 *   2. every image (P18) on the actor's Wikidata item,
 *   3. photos in the actor's own Commons category (P373),
 *   4. a Commons file search for the actor's full name.
 * A candidate is used only if:
 *   - its licence is CC BY, CC BY-SA, CC0 or public domain (nothing non-free,
 *     non-commercial, no-derivatives, GFDL-only, or tagged for deletion);
 *   - it isn't credited to a stock agency, and a CC file names its author;
 *   - it is tied to the actor: their Wikidata image, or a file in their own
 *     category or found by search that names them in full, and isn't a
 *     group photo, poster, signature, grave, star, statue and so on;
 *   - no other actor already uses it, and it is at least 160 px on its short side.
 * Approved photos are 160×160 WebP in assets/img/actors/, credited in
 * assets/img/actors/credits.json (served free as Workers static assets).
 * Actors still without a photo are listed, with reasons, in
 * data/photo-report.json. Resolve those by hand (or with AI help) in
 * data/photo-overrides.json: {"file": "File:…"} to use a specific Commons
 * file (it is still checked), or {"skip": "reason"} to accept initials.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const REPORT_ONLY = flag("--report");
const RETRY = flag("--retry");
const LIMIT = Number(opt("--limit", Infinity));
const ONLY = opt("--only", "") ? new Set(opt("--only").split(",").map((s) => s.trim())) : null;
const CONCURRENCY = Number(opt("--concurrency", 3));

const root = new URL("../", import.meta.url);
const DIR = new URL("assets/img/actors/", root);
const CREDITS = new URL("credits.json", DIR);
const WD = new URL("data/actor-wikidata.json", root);
const ATTEMPTS = new URL("data/photo-attempts.json", root);
const OVERRIDES = new URL("data/photo-overrides.json", root);
const REPORT = new URL("data/photo-report.json", root);
const UA = "CineLinksDataImport/1.0 (https://github.com/swsmithuk/CineLinks; one-time actor photo import)";
const SIZE = 160;
const FACE_CROP = new URL("scripts/face-crop.py", root).pathname;
const RECROP = flag("--recrop");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (u, d) => (existsSync(u) ? JSON.parse(readFileSync(u, "utf8")) : d);
const fold = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// ---------- Data ----------
const actors = readFileSync(new URL("data/actors.csv", root), "utf8")
  .split(/\r?\n/).slice(1).filter(Boolean)
  .map((l) => (l.startsWith('"') ? l.slice(1, l.indexOf('"', 1)) : l.split(",")[0]).trim());
const wd = readJson(WD, {});
const overrides = readJson(OVERRIDES, {});
const attempts = readJson(ATTEMPTS, {});
mkdirSync(DIR, { recursive: true });
const credits = readJson(CREDITS, {});
const saveAll = () => {
  writeFileSync(CREDITS, JSON.stringify(sortKeys(credits), null, 1));
  writeFileSync(ATTEMPTS, JSON.stringify(sortKeys(attempts), null, 1));
  writeFileSync(WD, JSON.stringify(wd, null, 1));
};
const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

export const slug = (name) => fold(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---------- Rules ----------
const STOCK = /getty|alamy|shutterstock|corbis|associated press|\bap photo|reuters|rex features|everett collection|wireimage|filmmagic|afp\b/i;
const BLOCKING = /\{\{\s*(?:copyvio|delete|deletion request|speedy|no permission|no license|no source|non-free|fair use|db-|nsd|npd|nld)/i;
const NOT_A_PORTRAIT =
  /\b(?:signatures?|autographs?|graves?|tombs?|headstones?|memorials?|walk of fame|hollywood star|handprints?|footprints?|plaques?|statues?|busts?|sculptures?|wax|tussauds?|murals?|graffiti|drawings?|sketch(?:es)?|caricatures?|paintings?|cartoons?|stamps?|coins?|banknotes?|posters?|logos?|covers?|albums?|books?|dvds?|vhs|tickets?|programm?e?s?|house|home of|birthplace|residence|maps?|troph(?:y|ies)|screenshots?|trailers?|still from|in the film|title cards?|credits|cast|family|wedding|funeral)\b/i;
// Even an actor's own Wikidata image can be an object rather than a photo of them.
const NOT_A_PERSON =
  /\b(?:signatures?|autographs?|graves?|tombs?|headstones?|memorials?|tributes?|walk of fame|hollywood star|handprints?|plaques?|statues?|busts?|sculptures?|wax|murals?|posters?|stamps?|coins?)\b/i;
const MEDIA_OK = /\.(jpe?g|png|webp|tiff?)$/i;
// A licence is a template ({{cc-by-sa-4.0}}) or a parameter of {{self|…}}; nested
// templates (an author's {{user|…}}) can come first, so match the token itself.
const T = String.raw`(?:\{\{|\|)\s*`;
const LICENCES = [
  [new RegExp(T + String.raw`(?:bild-)?(?:cc-zero|cc0|cc-0)\b`, "i"), "CC0 1.0", "https://creativecommons.org/publicdomain/zero/1.0/"],
  // "-all": every version of the licence, so the newest applies.
  [new RegExp(T + String.raw`cc-by-sa-all\b`, "i"), "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"],
  [new RegExp(T + String.raw`cc-by-all\b`, "i"), "CC BY 4.0", "https://creativecommons.org/licenses/by/4.0/"],
  [new RegExp(T + String.raw`cc-by-sa[- ](\d\.\d)(?:-([a-z]{2}))?\b`, "i"), "CC BY-SA $1", "https://creativecommons.org/licenses/by-sa/$1/$2"],
  [new RegExp(T + String.raw`cc-by[- ](\d\.\d)(?:-([a-z]{2}))?\b`, "i"), "CC BY $1", "https://creativecommons.org/licenses/by/$1/$2"],
  // YouTube's and Vimeo's Creative Commons option is CC BY 3.0.
  // Nationaal Archief photos (Anefo) default to CC BY-SA 3.0 NL unless the template names another.
  [/\{\{\s*Nationaal Archief-license\s*\}\}/i, "CC BY-SA 3.0 NL", "https://creativecommons.org/licenses/by-sa/3.0/nl/"],
  [new RegExp(T + String.raw`(?:youtube|vimeo)[ -]cc-by\b`, "i"), "CC BY 3.0", "https://creativecommons.org/licenses/by/3.0/"],
  [new RegExp(String.raw`\{\{\s*youtube\s*(?:\||\}\})[\s\S]*\{\{\s*(?:licen[cs]e|youtube)review`, "i"), "CC BY 3.0", "https://creativecommons.org/licenses/by/3.0/"],
  [new RegExp(T + String.raw`PD-[\w-]+`, "i"), "Public domain", "https://commons.wikimedia.org/wiki/Help:Public_domain"],
];

/** The licence a file's wikitext grants, or null if it isn't one we accept. */
export function licenceOf(text) {
  const body = text.replace(/<!--[\s\S]*?-->/g, "").replace(/<nowiki>[\s\S]*?<\/nowiki>/g, "");
  if (BLOCKING.test(body)) return null;
  for (const [re, label, url] of LICENCES) {
    const m = body.match(re);
    if (m) {
      const port = m[2] ? m[2].toLowerCase() : "";
      return {
        licence: label.replace("$1", m[1] ?? "") + (port ? ` ${port.toUpperCase()}` : ""),
        licenceUrl: url.replace("$1", m[1] ?? "").replace("$2", port ? port + "/" : ""),
      };
    }
  }
  return null;
}

/** Wiki markup to plain text: creator and user templates, links, other templates, tags. */
export function plain(s) {
  return String(s ?? "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\{\{\s*creator\s*:\s*([^}|]+)[^}]*\}\}/gi, "$1")
    .replace(/\{\{\s*(?:user at project|institution)\s*[|:]\s*([^{}|]*)[^{}]*\}\}/gi, "$1")
    .replace(/\{\{\s*anefo\s*\|\s*([^{}|]*)\}\}/gi, "$1 / Anefo")
    .replace(/\{\{\s*(?:w|wikipedia)\s*\|([^{}]*)\}\}/gi, (_, a) => a.split("|").pop() ?? "")
    .replace(/\{\{\s*(?:c|u|user)\s*\|([^{}]*)\}\}/gi, (_, a) => a.split("|").filter((x) => !x.includes("=")).pop() ?? "")
    .replace(/\{\{\s*(?:en|de|fr|es|it)\s*\|\s*(?:1=)?([^{}]*)\}\}/gi, "$1")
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
export function field(text, name) {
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

/** Does this text name the actor? strict: first and last name; otherwise the surname. */
export function names(text, actor, strict) {
  const t = fold(text).replace(/[_.]/g, " ");
  const parts = fold(actor).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);
  const last = parts[parts.length - 1];
  const has = (w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(t);
  return strict ? parts.length < 2 ? has(last) : has(parts[0]) && has(last) : has(last);
}
/** Group photos: "A and B", "A with B", "A & B". */
const GROUP = /\b(?:and|with|und)\b|&/i;

// ---------- HTTP (polite: one shared back-off when Wikimedia says slow down) ----------
let pauseUntil = 0;
async function get(url, { redirect = "follow", tries = 8 } = {}) {
  for (let i = 0; i < tries; i++) {
    const wait = pauseUntil - Date.now();
    if (wait > 0) await sleep(wait);
    let res;
    try {
      res = await fetch(url, { headers: { "user-agent": UA }, redirect });
    } catch {
      await sleep(5000 * (i + 1));
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      const after = Number(res.headers.get("retry-after")) || 10 * (i + 1);
      pauseUntil = Math.max(pauseUntil, Date.now() + after * 1000);
      continue;
    }
    return res;
  }
  return null;
}

// ---------- Wikimedia lookups ----------
const WIKI = "https://www.wikidata.org/wiki/";
const COMMONS = "https://commons.wikimedia.org/";
const fileTitle = (f) => "File:" + String(f).replace(/^File:/i, "").replace(/ /g, "_");

/** All P18 images and the Commons category (P373) of an actor's item, cached in actor-wikidata.json. */
async function itemExtras(name) {
  const f = wd[name];
  if (!f?.qid) return { images: [], category: null };
  if (!f.images) {
    const res = await get(`${WIKI}Special:EntityData/${f.qid}.json`);
    const e = res?.ok ? Object.values((await res.json()).entities ?? {})[0] : null;
    const claims = e?.claims ?? {};
    f.images = (claims.P18 ?? []).map((c) => c.mainsnak?.datavalue?.value).filter(Boolean);
    f.commonsCategory = claims.P373?.[0]?.mainsnak?.datavalue?.value ?? null;
  }
  return { images: f.images.length ? f.images : f.image ? [f.image] : [], category: f.commonsCategory };
}

/** File links on a Commons HTML page (category gallery or search results), in page order. */
async function filesOn(url) {
  const res = await get(url);
  if (!res?.ok) return [];
  const html = await res.text();
  const seen = new Set();
  for (const m of html.matchAll(/href="\/wiki\/(File:[^"#?]+)"/g)) seen.add(decodeURIComponent(m[1]).replace(/_/g, " "));
  return [...seen];
}

/** Candidate files for an actor, best first, each with how it is tied to the actor. */
async function candidates(name) {
  const out = [];
  const add = (file, via) => {
    const t = fileTitle(file).replace(/_/g, " ");
    if (!out.some((c) => c.file === t)) out.push({ file: t, via });
  };
  // A manual decision is the only candidate: if it fails, the gap says why.
  if (overrides[name]?.file) {
    add(overrides[name].file, "override");
    return out;
  }
  const { images, category } = await itemExtras(name);
  for (const img of images) add(img, "wikidata");
  const usable = (f, strict) => MEDIA_OK.test(f) && !NOT_A_PORTRAIT.test(f) && !GROUP.test(f.replace(/^File:/, "").replace(/\.[a-z]+$/i, "")) && names(f, name, strict);
  if (category) {
    const files = await filesOn(`${COMMONS}w/index.php?title=${encodeURIComponent("Category:" + category)}`);
    // Prefer close-ups: "cropped", "portrait", "headshot" first.
    const ranked = files.filter((f) => usable(f, false)).sort((a, b) => score(b) - score(a));
    for (const f of ranked.slice(0, 5)) add(f, "category");
  }
  if (out.length < 3) {
    const q = name; // a quoted phrase returns nothing on Commons search; the strict name filter does the matching
    const files = await filesOn(`${COMMONS}w/index.php?search=${encodeURIComponent(q)}&title=Special:Search&profile=images&fulltext=1&ns6=1`);
    for (const f of files.filter((f) => usable(f, true)).slice(0, 4)) add(f, "search");
  }
  return out;
}
const score = (f) => (/crop/i.test(f) ? 3 : 0) + (/portrait|headshot|face/i.test(f) ? 2 : 0) + (/\b(19|20)\d\d\b/.test(f) ? 1 : 0);

// ---------- Verify and store ----------
const used = new Map(Object.entries(credits).map(([n, c]) => [c.commonsFile, n]));

/** Check one candidate; returns the credit to store, or a reason it was refused. */
async function verify(name, cand) {
  const title = fileTitle(cand.file);
  if (used.has(title.replace(/_/g, " ")) && used.get(title.replace(/_/g, " ")) !== name) return { reason: "used for another actor" };
  if (!MEDIA_OK.test(title)) return { reason: "not a photo format" };
  const res = await get(`${COMMONS}w/index.php?title=${encodeURIComponent(title)}&action=raw`);
  if (!res) return { reason: "rate limited", retry: true };
  if (!res.ok) return { reason: "file page missing" };
  let text = await res.text();
  const redirect = text.match(/^#REDIRECT\s*\[\[(File:[^\]]+)\]\]/i);
  if (redirect) return verify(name, { ...cand, file: redirect[1] });
  const lic = licenceOf(text);
  if (!lic) return { reason: "licence not accepted" };
  const description = plain(field(text, "description"));
  const rawAuthor = field(text, "author") || field(text, "photographer");
  if (STOCK.test(rawAuthor + " " + field(text, "source") + " " + field(text, "permission"))) return { reason: "stock agency" };
  // Identity: Wikidata images are the actor's own; other files must name them, and not a crowd.
  const about = title + " " + description;
  // Weaker ties (not the actor's own named Wikidata image) must pass the strict face check too.
  // Overrides were chosen by eye, so a missed face doesn't refuse them (a group still does).
  let strict = cand.via !== "wikidata" && cand.via !== "override";
  if (cand.via === "wikidata" && !names(about, name, false)) strict = true;
  // A search hit must say it depicts this very person (its Commons "depicts" is their Wikidata item).
  if (cand.via === "search") {
    const qid = wd[name]?.qid;
    if (!qid) return { reason: "can't confirm who it shows (actor not on Wikidata)" };
    const page = await get(`${COMMONS}wiki/${encodeURIComponent(title)}`);
    if (!page) return { reason: "rate limited", retry: true };
    if (!page.ok || !(await page.text()).includes(`"${qid}"`)) return { reason: "doesn't depict the actor's Wikidata item" };
  }
  if (cand.via === "wikidata") {
    // The actor's own Wikidata image: identity comes from Wikidata. A file that
    // doesn't name them (another spelling or script) must still look like a portrait.
    const bare = title.replace(/^File:/, "").replace(/\.[a-z]+$/i, "");
    if (!names(about, name, false) && !fold(about).replace(/[^a-z]/g, "").includes(fold(name).split(/\s+/).pop().replace(/[^a-z]/g, "")) && (GROUP.test(bare) || NOT_A_PORTRAIT.test(bare)))
      return { reason: "doesn't name the actor" };
    // A title that mentions a plaque, star or tribute must show one clear face.
    // (The actor's own name is left out: Peter Graves, Terence Stamp.)
    const rest = fold(bare).replace(new RegExp(fold(name).split(/\s+/).map((w) => w.replace(/[^a-z]/g, "")).filter(Boolean).join("|"), "g"), " ");
    if (NOT_A_PERSON.test(rest.replace(/\bno (?:signature|autograph)\b/g, ""))) strict = true;
  } else if (cand.via !== "override" && !names(about, name, true)) return { reason: "doesn't name the actor" };
  if (cand.via !== "wikidata" && cand.via !== "override" && NOT_A_PORTRAIT.test(description)) return { reason: "not a portrait" };
  // A YouTube or Vimeo CC BY still names its channel in the licence template.
  const channel = text.match(/\{\{\s*(?:youtube|vimeo)[ -]cc-by\s*\|([^{}]*)\}\}/i)?.[1].split("|").find((x) => !x.includes("=")) ?? "";
  // Flickr imports (Flickypedia) name the Flickr account that published the photo.
  const flickrUser = text.match(/\|\s*flickrUser\s*=\s*([^|}\n]+)/i)?.[1] ?? "";
  const author = (plain(await resolveCreators(rawAuthor)) || plain(channel) || plain(flickrUser)).slice(0, 120);
  if (!author && lic.licence !== "Public domain") return { reason: "no author for a CC licence" };
  return {
    credit: {
      qid: wd[name]?.qid ?? overrides[name]?.qid ?? null,
      commonsFile: title.replace(/_/g, " "),
      source: COMMONS + "wiki/" + encodeURIComponent(title).replace(/%3A/g, ":"),
      photographer: author || "Unknown photographer",
      ...lic,
      attribution: `${author || "Unknown photographer"}, ${lic.licence}, via Wikimedia Commons`,
      via: cand.via,
    },
    strict,
  };
}

/** {{Creator|Wikidata=Q…}} names the author by Wikidata item: use its English label. */
async function resolveCreators(s) {
  for (const m of [...s.matchAll(/\{\{\s*creator\s*\|[^}]*wikidata\s*=\s*(Q\d+)[^}]*\}\}/gi)]) {
    const res = await get(`${WIKI}Special:EntityData/${m[1]}.json`);
    const label = res?.ok ? (await res.json()).entities?.[m[1]]?.labels?.en?.value : null;
    s = s.replace(m[0], label ?? "");
  }
  return s;
}

/** Download Commons' standard 330px thumbnail, check its size, and save a square WebP. */
async function store(name, credit, strict, wide = false) {
  const n = credit.commonsFile.replace(/^File:/, "").replace(/ /g, "_");
  const h = createHash("md5").update(n).digest("hex");
  const enc = encodeURIComponent(n);
  const ext = /\.tiff?$/i.test(n) ? ".jpg" : "";
  const thumb = (px) => get(`https://thumb.wikimedia.org/wikipedia/commons/thumb/${h[0]}/${h.slice(0, 2)}/${enc}/${px}px-${enc}${ext}`);
  let res = await thumb(wide ? 960 : 330);
  // Files narrower than 330px have no such thumbnail: use the original.
  if (res && !res.ok && !ext) res = await get(`https://upload.wikimedia.org/wikipedia/commons/${h[0]}/${h.slice(0, 2)}/${enc}`);
  if (!res?.ok) return { reason: res ? `download ${res.status}` : "rate limited", retry: !res };
  const tmp = new URL(`_${slug(name)}.tmp`, DIR).pathname;
  writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  try {
    const file = slug(name) + ".webp";
    // Centred on the face (local OpenCV); strict: exactly one prominent face.
    const r = JSON.parse(execFileSync("python3", ["-I", FACE_CROP, tmp, new URL(file, DIR).pathname, String(SIZE), overrides[name]?.crop ?? (strict ? "strict" : "loose")]).toString());
    // A panorama's 330px-wide thumbnail is too short: fetch a wider one.
    if (!r.ok && !wide && /^too small/.test(r.reason) && !ext) return store(name, credit, strict, true);
    return r.ok ? { file, faces: r.faces } : { reason: r.reason };
  } catch {
    return { reason: "unreadable image" };
  } finally {
    rmSync(tmp, { force: true });
  }
}

async function source(name) {
  const tried = [];
  for (const cand of await candidates(name)) {
    const v = await verify(name, cand);
    if (v.retry) return { status: "retry", reason: v.reason, tried };
    if (!v.credit) {
      tried.push(`${cand.file} (${cand.via}): ${v.reason}`);
      continue;
    }
    const s = await store(name, v.credit, v.strict);
    if (s.retry) return { status: "retry", reason: s.reason, tried };
    if (!s.file) {
      tried.push(`${cand.file} (${cand.via}): ${s.reason}`);
      continue;
    }
    credits[name] = { file: s.file, ...v.credit };
    used.set(v.credit.commonsFile, name);
    return { status: "ok", tried };
  }
  return { status: "gap", reason: !wd[name] ? "not on Wikidata" : tried.length ? "no candidate passed" : "no candidates found", tried };
}

// ---------- Run ----------
// Approved photos stay; drop any whose credit no longer meets the rules.
for (const [name, c] of Object.entries(credits)) {
  if (STOCK.test(c.photographer) || !existsSync(new URL(c.file, DIR)) || !actors.includes(name)) {
    rmSync(new URL(c.file, DIR), { force: true });
    delete credits[name];
    console.log("dropped", name);
  } else c.commonsFile ??= decodeURIComponent(c.source.split("/wiki/")[1]).replace(/_/g, " ");
}

// --recrop: re-crop every approved photo around the face, and re-check the
// weaker matches (category and search) under the current rules.
if (RECROP && !REPORT_ONLY) {
  const names_ = Object.keys(credits).filter((n) => !ONLY || ONLY.has(n));
  let n = 0;
  const worker = async () => {
    for (let name; (name = names_.shift()); ) {
      const c = credits[name];
      const strict = c.via !== "wikidata" || !names(c.commonsFile, name, false);
      const r = c.via === "category" || c.via === "search" ? { reason: "re-checked" } : await store(name, c, strict);
      if (!r.file) {
        if (r.retry) continue;
        rmSync(new URL(c.file, DIR), { force: true });
        used.delete(c.commonsFile);
        delete credits[name];
        attempts[name] = { status: "retry", reason: `re-crop: ${r.reason}` };
      }
      if (++n % 100 === 0) {
        saveAll();
        console.log(`${n} re-cropped`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  saveAll();
}

if (!REPORT_ONLY) {
  const queue = actors.filter(
    (n) => !credits[n] && !overrides[n]?.skip && (!ONLY || ONLY.has(n)) && (RETRY || ONLY || !attempts[n] || attempts[n].status === "retry"),
  ).slice(0, LIMIT);
  console.log(`${queue.length} actors to source (${Object.keys(credits).length} already approved)`);
  let done = 0;
  let found = 0;
  const worker = async () => {
    for (let name; (name = queue.shift()); ) {
      const r = await source(name);
      if (r.status === "ok") {
        found++;
        delete attempts[name];
      } else attempts[name] = { ...r, at: new Date().toISOString().slice(0, 10) };
      if (++done % 10 === 0) {
        saveAll();
        console.log(`${done} checked, ${found} new photos, ${queue.length} left`);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  saveAll();
}

// ---------- Report ----------
const covered = actors.filter((n) => credits[n]).length;
const gaps = actors
  .filter((n) => !credits[n])
  .map((n) => ({
    name: n,
    qid: wd[n]?.qid ?? null,
    reason: overrides[n]?.skip ? `skipped: ${overrides[n].skip}` : attempts[n]?.reason ?? "not tried yet",
    tried: attempts[n]?.tried ?? [],
  }));
const byReason = {};
for (const g of gaps) byReason[g.reason.replace(/^skipped: .*/, "skipped")] = (byReason[g.reason.replace(/^skipped: .*/, "skipped")] ?? 0) + 1;
const report = {
  date: new Date().toISOString().slice(0, 10),
  totalActors: actors.length,
  withPhoto: covered,
  coverage: `${((covered / actors.length) * 100).toFixed(1)}%`,
  bySource: Object.values(credits).reduce((m, c) => ((m[c.via ?? "wikidata"] = (m[c.via ?? "wikidata"] ?? 0) + 1), m), {}),
  gapsByReason: byReason,
  gaps,
};
writeFileSync(REPORT, JSON.stringify(report, null, 1));
console.log(`\nActors: ${report.totalActors}\nWith photos: ${covered} (${report.coverage})\nBy source: ${JSON.stringify(report.bySource)}\nGaps: ${gaps.length} ${JSON.stringify(byReason)}\nDetails: data/photo-report.json`);
