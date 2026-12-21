/**
 * Canonical keys for actor names and movie titles, so the connection
 * database does not fill up with near-duplicates. The rules are
 * deliberately conservative: two entries are only treated as the same
 * when the difference is cosmetic (case, accents, punctuation, spacing,
 * a leading article, "Part II" against "2"). Anything less certain stays
 * separate and can be merged by hand later with an alias.
 */
import { normalizeName } from "./actors";

/** Actor key: case, accents, punctuation and spacing ignored. */
export function actorKey(name: string): string {
  return normalizeName(name);
}

/**
 * Well-known alternative names. Only unambiguous ones belong here; the
 * database also has an alias table for corrections made later.
 */
export const ACTOR_ALIASES: Record<string, string> = {
  "the rock": "Dwayne Johnson",
  "dwayne the rock johnson": "Dwayne Johnson",
  "sly stallone": "Sylvester Stallone",
  "arnie": "Arnold Schwarzenegger",
  "leo dicaprio": "Leonardo DiCaprio",
  "sam l jackson": "Samuel L. Jackson",
  "samuel jackson": "Samuel L. Jackson",
  "michael j fox": "Michael J. Fox",
  "rdj": "Robert Downey Jr.",
  "j lo": "Jennifer Lopez",
  "jlo": "Jennifer Lopez",
  "ice t": "Ice-T",
  "mark wahlburg": "Mark Wahlberg",
  "matthew mcconaughy": "Matthew McConaughey",
  "arnold schwarzenegar": "Arnold Schwarzenegger",
  "arnold schwartzenegger": "Arnold Schwarzenegger",
  "keanu reaves": "Keanu Reeves",
  "jake gyllenhall": "Jake Gyllenhaal",
  "zach galifianakis": "Zach Galifianakis",
  "zach galifinakis": "Zach Galifianakis",
};

const ROMAN: Record<string, string> = {
  ii: "2",
  iii: "3",
  iv: "4",
  v: "5",
  vi: "6",
  vii: "7",
  viii: "8",
  ix: "9",
  x: "10",
};

export interface MovieKey {
  key: string;
  /** Release year when the player gave one, e.g. "Heat (1995)"; 0 if not. */
  year: number;
  /** The title as typed, without the year. */
  title: string;
}

/**
 * Movie key. "The Matrix", "matrix" and "Matrix, The" match; "Rocky II",
 * "Rocky 2" and "Rocky Part II" match; a year in brackets is kept apart so
 * films with the same title can be told apart.
 */
export function movieKey(raw: string): MovieKey {
  let title = String(raw ?? "").trim();
  let year = 0;
  const m = title.match(/^(.*?)[\s,]*[([]\s*((?:18|19|20)\d\d)\s*[)\]]\s*$/);
  if (m && m[1].trim()) {
    title = m[1].trim();
    year = Number(m[2]);
  }
  let words = normalizeName(title).split(" ").filter(Boolean);
  // "Matrix, The" → "the matrix"
  if (words.length > 1 && ["the", "a", "an"].includes(words[words.length - 1]) && /,\s*(the|a|an)\s*$/i.test(title))
    words = [words[words.length - 1], ...words.slice(0, -1)];
  if (words.length > 1 && ["the", "a", "an"].includes(words[0])) words = words.slice(1);
  words = words.map((w, i) => (i > 0 && ROMAN[w] ? ROMAN[w] : w));
  words = words.filter((w, i) => !(w === "part" && i > 0 && /^\d+$/.test(words[i + 1] ?? "")));
  return { key: words.join(" "), year, title };
}

/** Bidirectional pair key: A→B and B→A are the same pairing. */
export const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
