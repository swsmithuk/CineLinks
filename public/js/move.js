// Moving to a new web address. Browser storage belongs to one address, so a
// player opening an old address has their on-device data (guest progress,
// settings, sign-in, courses, games in progress) carried to the new one in the
// URL fragment, which never reaches any server, and is then sent on there.
// The new address only adds what it doesn't already have.
import { meta } from "./core.js";

const PREFIX = "cinelinks:";
const MARK = "#move=";
const MAX = 60000; // characters: well within every browser's URL limit
// Dropped first if the data is too big: saved routes of old rooms can be rebuilt or are finished.
const OPTIONAL = [/^cinelinks:route:/, /^cinelinks:stats:seen$/, /^cinelinks:claims$/];

const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function pipe(bytes, stream) {
  const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

function collect(skipOptional) {
  const data = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k?.startsWith(PREFIX)) continue;
    if (skipOptional && OPTIONAL.some((re) => re.test(k))) continue;
    data[k] = localStorage.getItem(k);
  }
  return data;
}

/** On an old address: send the player on, with this device's data. Returns true when leaving. */
export async function moveIfNeeded() {
  const to = meta?.moveTo;
  if (!to || typeof CompressionStream === "undefined") return false;
  // A sign-in or password link landed here: finish it first (the next visit moves, signed in).
  if (/(^|[#&])(access_token|error_description)=/.test(location.hash)) return false;
  let packed = "";
  try {
    for (const skip of [false, true]) {
      const json = new TextEncoder().encode(JSON.stringify(collect(skip)));
      packed = b64(await pipe(json, new CompressionStream("gzip")));
      if (packed.length <= MAX) break;
    }
  } catch {
    packed = "";
  }
  const dest = to + location.pathname + location.search;
  // Too much to carry (very unusual): still send them on; the old address keeps working for that data.
  location.replace(packed && packed.length <= MAX ? `${dest}${MARK}${packed}` : dest);
  return true;
}

/** On the new address: take in data carried from the old one. Returns true when it reloads. */
export async function importMove() {
  if (!location.hash.startsWith(MARK)) return false;
  const clean = location.pathname + location.search;
  try {
    const json = new TextDecoder().decode(await pipe(unb64(location.hash.slice(MARK.length)), new DecompressionStream("gzip")));
    const data = JSON.parse(json);
    for (const [k, v] of Object.entries(data)) {
      // Never overwrite: anything already here is newer or chosen on this address.
      if (k.startsWith(PREFIX) && typeof v === "string" && localStorage.getItem(k) === null) localStorage.setItem(k, v);
    }
    localStorage.setItem(PREFIX + "movedAt", JSON.stringify(Date.now()));
  } catch {
    // Damaged or cut-off data: carry on without it.
  }
  // Reload without the fragment so every screen starts from the moved data.
  location.replace(clean);
  return true;
}
