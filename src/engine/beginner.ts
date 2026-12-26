// A player's first-ever practice hole: a pair of household names who share a well-known
// film (one stroke), with many two-stroke routes through famous co-stars as well.
// Each pair is checked against data/film-casts.txt in test/engine.test.ts. Used only for
// the first hole of a solo practice; never for competitive games or the 6° Handicap.
import type { Par } from "./config";

export const BEGINNER_PAR: Par = 5;

export const BEGINNER_PAIRS: [string, string][] = [
  ["Daniel Radcliffe", "Emma Watson"], // Harry Potter
  ["Robert Downey Jr.", "Scarlett Johansson"], // The Avengers
  ["Ben Stiller", "Owen Wilson"], // Zoolander, Meet the Parents
  ["Emma Thompson", "Hugh Grant"], // Love Actually
  ["Johnny Depp", "Keira Knightley"], // Pirates of the Caribbean
  ["Elijah Wood", "Ian McKellen"], // The Lord of the Rings
  ["Ryan Gosling", "Emma Stone"], // La La Land
  ["Harrison Ford", "Mark Hamill"], // Star Wars
  ["Hugh Jackman", "Patrick Stewart"], // X-Men
  ["Meryl Streep", "Anne Hathaway"], // The Devil Wears Prada
  ["Chris Pratt", "Bradley Cooper"], // Guardians of the Galaxy
  ["Julia Roberts", "George Clooney"], // Ocean's Eleven
];

/** The How to Play example (Tom Hanks to Brad Pitt) is never a first practice hole. */
export const TUTORIAL_PAIR: [string, string] = ["Tom Hanks", "Brad Pitt"];
