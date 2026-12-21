import type { Era, Tier } from "./config";

export interface Actor {
  name: string;
  tier: Tier;
  era: Era;
  /** Category ids (see categories.ts), including the era. */
  tags?: string[];
}

const TIERS = new Set(["A", "B", "C", "D"]);
const ERAS = new Set(["classic", "eighties-nineties", "modern"]);

/**
 * Parse data/actors.csv (columns: name,tier,era). Names may be quoted if
 * they contain a comma. Bad rows are skipped and reported, so a typo in the
 * spreadsheet never takes the game down.
 */
export function parseActorsCsv(text: string): { actors: Actor[]; errors: string[] } {
  const actors: Actor[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  lines.forEach((line, i) => {
    if (i === 0 || !line.trim()) return;
    const cells = splitCsvLine(line);
    const [name = "", tier = "", era = ""] = cells.map((c) => c.trim());
    if (!name || !TIERS.has(tier) || !ERAS.has(era)) {
      errors.push(`line ${i + 1}: ${line}`);
      return;
    }
    const key = normalizeName(name);
    if (seen.has(key)) {
      errors.push(`line ${i + 1}: duplicate ${name}`);
      return;
    }
    seen.add(key);
    actors.push({ name, tier: tier as Tier, era: era as Era });
  });
  return { actors, errors };
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * Loose comparison key for names and titles: case, accents, punctuation
 * and extra spaces are ignored, so "Penelope Cruz" matches "Penélope Cruz"
 * and "Robert Downey Jr" matches "Robert Downey Jr.".
 */
export function normalizeName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
