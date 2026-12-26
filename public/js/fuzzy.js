// Pure, deterministic fuzzy matching (no DOM): shared by the search boxes and the unit tests.
const ROMAN = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };
/** For matching: accents, case, apostrophes, punctuation, "&", Roman part numbers and a leading "The" ignored. */
export function searchKey(s) {
  return String(s)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’.]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .map((w) => ROMAN[w] ?? w)
    .join(" ")
    .replace(/^the /, "");
}
export const withYear = (s) => {
  const m = /^(.*?)\s*\((\d{4})\)\s*$/.exec(String(s).trim());
  return m ? { text: m[1], year: Number(m[2]) } : { text: String(s), year: null };
};

/** Edit distance with adjacent swaps (optimal string alignment), stopping early past `max`. */
export function dist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** Search entries for actor names (strings) or films ([title, year]). */
export function makeIndex(kind, src) {
  const items = kind === "actor"
    ? src.map((n) => ({ label: n, k: searchKey(n) }))
    : src.map(([t, y]) => ({ label: `${t} (${y})`, year: y, k: searchKey(t) }));
  for (const it of items) it.words = it.k.split(" ");
  return items;
}

/**
 * Up to `limit` matches for what the player typed. `fuzzy` is true when nothing matched
 * as typed and the matches are close spellings instead.
 */
export function rank(index, kind, typed, limit = 6) {
  const { text, year } = kind === "movie" ? withYear(typed) : { text: typed, year: null };
  const q = searchKey(text);
  if (q.length < 2) return { items: [], fuzzy: false };
  const max = q.length <= 4 ? 1 : q.length <= 8 ? 2 : 3;
  const qw = q.split(" ");
  const hits = [];
  for (const it of index) {
    if (year && it.year !== year) continue;
    let s = null;
    if (it.k === q) s = 0;
    else if (it.k.startsWith(q)) s = 1;
    else if (it.k.replace(/ /g, "") === q.replace(/ /g, "")) s = 1; // "Di Caprio" for "DiCaprio"
    else if (qw.every((w) => it.words.some((x) => x.startsWith(w)))) s = 2;
    else if (it.k.includes(q)) s = 3;
    else if (q.length >= 3) {
      const d = Math.min(dist(q, it.k, max), dist(q, it.k.slice(0, q.length), max));
      if (d <= max) s = 10 + d;
      // Word by word: every typed word close to (or starting) one of the name's words.
      else if (qw.every((w) => it.words.some((x) => x.startsWith(w) || (w.length >= 4 && dist(w, x.slice(0, Math.max(w.length, x.length)), 1) <= 1)))) s = 13;
    }
    if (s !== null) hits.push({ ...it, s });
  }
  hits.sort((a, b) => a.s - b.s || a.label.length - b.label.length || a.label.localeCompare(b.label));
  const items = hits.slice(0, limit);
  return { items, fuzzy: items.length > 0 && items[0].s >= 10 };
}

