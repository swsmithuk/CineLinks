/**
 * Photos for The Daily Screen Test: larger versions (480×480) of the licensed Wikimedia Commons
 * photos already in the actor library (assets/img/actors/credits.json), for well-known actors
 * (tiers A and B in data/actors.csv, not retired).
 *
 *   node scripts/screen-test-photos.mjs
 *
 * Each photo is the same Commons file as the library photo, fetched at 960px, centred on the face
 * by scripts/face-crop.py (strict: exactly one prominent face) and kept only when the face crop is
 * at least 360px in the source, so the 5 × 5 puzzle stays sharp. Files get random ids
 * (assets/img/st/<id>.webp) so a photo's address never names the actor; data/screen-test.json
 * (bundled into the Worker only) maps ids to actors and their attribution. Existing entries are
 * kept as they are, so a published puzzle never changes; new eligible actors are appended.
 */
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const DIR = new URL("assets/img/st/", root);
const OUT = new URL("data/screen-test.json", root);
const FACE_CROP = new URL("scripts/face-crop.py", root).pathname;
const SIZE = 480, MIN_SIDE = 360;
const credits = JSON.parse(readFileSync(new URL("assets/img/actors/credits.json", root)));
const retired = new Set(JSON.parse(readFileSync(new URL("data/retired-actors.json", root))).actors.map((x) => x.name));
const tiers = new Map(readFileSync(new URL("data/actors.csv", root), "utf8").trim().split("\n").slice(1).map((l) => l.split(",")).map(([n, t]) => [n, t]));
const manifest = existsSync(OUT) ? JSON.parse(readFileSync(OUT)) : { note: "", photos: [], refused: {} };
const have = new Set(manifest.photos.map((p) => p.name));
const UA = { "user-agent": "six-to-the-pin-photo-build/1.0 (actor photo thumbnails; build script)" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(url, { headers: UA }).catch(() => null);
    if (res && res.status !== 429) return res;
    await sleep(2000 * (i + 1));
  }
  return null;
}

const names = Object.keys(credits).filter((n) => ["A", "B"].includes(tiers.get(n)) && !retired.has(n) && !have.has(n) && !manifest.refused[n]);
console.log(`${names.length} to try; ${have.size} kept`);
for (const name of names) {
  const c = credits[name];
  const n = c.commonsFile.replace(/^File:/, "").replace(/ /g, "_");
  const h = createHash("md5").update(n).digest("hex");
  const enc = encodeURIComponent(n);
  const ext = /\.tiff?$/i.test(n) ? ".jpg" : "";
  let res = await get(`https://thumb.wikimedia.org/wikipedia/commons/thumb/${h[0]}/${h.slice(0, 2)}/${enc}/960px-${enc}${ext}`);
  if (res && !res.ok && !ext) res = await get(`https://upload.wikimedia.org/wikipedia/commons/${h[0]}/${h.slice(0, 2)}/${enc}`);
  if (!res?.ok) {
    console.log(`  ${name}: download ${res?.status ?? "failed"}`);
    continue; // not recorded: tried again next run
  }
  const tmp = new URL(`_st.tmp`, DIR).pathname;
  writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  const id = randomBytes(6).toString("hex");
  const file = new URL(`${id}.webp`, DIR).pathname;
  let r;
  try {
    r = JSON.parse(execFileSync("python3", ["-I", FACE_CROP, tmp, file, String(SIZE), "strict", String(MIN_SIDE)]).toString());
  } catch {
    r = { ok: false, reason: "unreadable image" };
  }
  rmSync(tmp, { force: true });
  if (r.ok) {
    manifest.photos.push({ id, name, photographer: c.photographer, licence: c.licence, licenceUrl: c.licenceUrl, source: c.source, attribution: c.attribution });
  } else {
    rmSync(file, { force: true });
    manifest.refused[name] = r.reason;
  }
  await sleep(250);
}
manifest.note = "The Daily Screen Test photo pool, built by scripts/screen-test-photos.mjs. Append-only: an entry, once published, never changes.";
writeFileSync(OUT, JSON.stringify(manifest, null, 1) + "\n");
console.log(`${manifest.photos.length} photos; ${Object.keys(manifest.refused).length} refused`);
