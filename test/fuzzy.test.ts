import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain browser module, without type declarations
import { makeIndex, rank, searchKey } from "../public/js/fuzzy.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Verifier } from "../src/engine/verify";

const read = (f: string) => readFileSync(fileURLToPath(new URL(`../data/${f}`, import.meta.url).href), "utf8");
const names = read("actors.csv").split("\n").slice(1).map((l) => l.split(",")[0].trim()).filter(Boolean);
const films = new Verifier(read("film-casts.txt"), names).films.map((f) => [f.title, f.year]);
const actors = makeIndex("actor", names);
const movies = makeIndex("movie", films);
const top = (idx: unknown, kind: string, q: string) => rank(idx, kind, q).items.map((x: { label: string }) => x.label);

describe("fuzzy search", () => {
  it("ignores accents, punctuation, '&', apostrophes, Roman numerals and a leading 'The'", () => {
    expect(searchKey("Amélie")).toBe("amelie");
    expect(searchKey("The Lord of the Rings: The Two Towers")).toBe("lord of the rings the two towers");
    expect(searchKey("Rocky II")).toBe(searchKey("rocky 2"));
    expect(searchKey("Fast & Furious")).toBe(searchKey("fast and furious"));
    expect(searchKey("Schindler's List")).toBe(searchKey("schindlers list"));
  });
  it("puts exact matches first, then close matches", () => {
    expect(top(actors, "actor", "tom hanks")[0]).toBe("Tom Hanks");
    expect(rank(actors, "actor", "tom hanks").fuzzy).toBe(false);
    expect(top(actors, "actor", "Leonardo Di Caprio")[0]).toBe("Leonardo DiCaprio");
    expect(top(movies, "movie", "Titanic")[0]).toBe("Titanic (1997)");
  });
  it("suggests close spellings ('Did you mean?') with years on films", () => {
    const r = rank(movies, "movie", "catch me if you cn");
    expect(r.fuzzy).toBe(true);
    expect(r.items[0].label).toBe("Catch Me If You Can (2002)");
    expect(top(actors, "actor", "Scarlet Johanson")[0]).toBe("Scarlett Johansson");
    expect(top(actors, "actor", "brad pit")[0]).toBe("Brad Pitt");
  });
  it("lists every film sharing a title with its year, and narrows by a typed year", () => {
    const h = top(movies, "movie", "Halloween");
    expect(h).toEqual(expect.arrayContaining(["Halloween (1978)", "Halloween (2018)"]));
    expect(top(movies, "movie", "Halloween (2018)")).toEqual(["Halloween (2018)"]);
  });
  it("finds nothing for unrelated text, and never more than the limit", () => {
    expect(rank(actors, "actor", "zzzzqqq").items).toEqual([]);
    expect(rank(movies, "movie", "the", 6).items.length).toBeLessThanOrEqual(6);
  });
});
