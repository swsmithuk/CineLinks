/**
 * The Daily Screen Test: a 5 × 5 sliding puzzle of a mystery actor's photo, one a day, the same for
 * everyone. Pure functions shared by the Worker (and mirrored in public/js/screentest.js).
 *
 * Tiles are numbered 0–24 in solved order (row by row); 24 is the empty square, bottom right.
 * A board is an array of 25 tile numbers by position. A move is the direction a tile slides into
 * the empty square: U, D, L or R. A round's moves, as one string, replay from the day's scramble.
 */
import { DAY_MS } from "./config";
import { seededRng } from "./course";

export const ST_SIZE = 5;
export const ST_EMPTY = ST_SIZE * ST_SIZE - 1;
/** The first Daily Screen Test (#1, 25 December 2026). Days turn at UTC midnight, like the Daily Challenge. */
export const ST_EPOCH = Date.UTC(2026, 11, 25);
export const stNumber = (now: number) => Math.floor((now - ST_EPOCH) / DAY_MS) + 1;
export const stNextAt = (now: number) => ST_EPOCH + stNumber(now) * DAY_MS;
/** Player Points: solving, and naming the actor at the first attempt. */
export const ST_POINTS = { solve: 10, identify: 5 } as const;
// Salts keep the Screen Test independent of the Daily and Weekly Challenges' random streams.
const PHOTO_SALT = 0x5c7e_e57, BOARD_SALT = 0x51d3_7113, CHOICE_SALT = 0xc401_ce5;

export type Dir = "U" | "D" | "L" | "R";
const STEP: Record<Dir, number> = { U: ST_SIZE, D: -ST_SIZE, L: 1, R: -1 }; // where the tile comes from, relative to the empty square

/** Slide the tile that moves in direction `d` into the empty square; false when no tile can. */
export function slide(board: number[], d: Dir): boolean {
  const e = board.indexOf(ST_EMPTY);
  const from = e + STEP[d];
  if (from < 0 || from >= board.length) return false;
  if ((d === "L" || d === "R") && Math.floor(from / ST_SIZE) !== Math.floor(e / ST_SIZE)) return false;
  board[e] = board[from];
  board[from] = ST_EMPTY;
  return true;
}

export const solvedBoard = () => Array.from({ length: ST_SIZE * ST_SIZE }, (_, i) => i);
export const isSolved = (board: number[]) => board.every((t, i) => t === i);
const OPPOSITE: Record<Dir, Dir> = { U: "D", D: "U", L: "R", R: "L" };

/**
 * Day n's starting board: the solved photo shuffled by legal slides only, so it can always be
 * solved. Never an immediate undo, and at least 20 of the 24 picture tiles end up out of place.
 */
export function stScramble(n: number): number[] {
  return scramble(n).board;
}
/** The slides that made day n's scramble: reversed, they solve it (used by tests). */
export function stSolution(n: number): string {
  return [...scramble(n).moves].reverse().map((d) => OPPOSITE[d as Dir]).join("");
}
function scramble(n: number): { board: number[]; moves: string } {
  const rng = seededRng((n * 2654435761) ^ BOARD_SALT);
  for (let attempt = 0; ; attempt++) {
    const b = solvedBoard();
    let moves = "";
    let last: Dir | null = null;
    for (let i = 0; i < 400; ) {
      const d = (["U", "D", "L", "R"] as Dir[])[Math.floor(rng() * 4)];
      if (last && d === OPPOSITE[last]) continue;
      if (slide(b, d)) (last = d), (moves += d), i++;
    }
    // Finish with the empty square home (bottom right), as in the solved photo.
    while (b.indexOf(ST_EMPTY) % ST_SIZE < ST_SIZE - 1) slide(b, "L"), (moves += "L");
    while (b.indexOf(ST_EMPTY) < ST_EMPTY) slide(b, "U"), (moves += "U");
    if (b.filter((t, i) => t !== ST_EMPTY && t !== i).length >= 20 || attempt > 20) return { board: b, moves };
  }
}

/** Replay a round's moves from day n's scramble. Invalid when a move is not a legal slide. */
export function stReplay(n: number, moves: string): { valid: boolean; solved: boolean; count: number; board: number[] } {
  const board = stScramble(n);
  if (!/^[UDLR]*$/.test(moves)) return { valid: false, solved: false, count: 0, board };
  for (const d of moves) if (!slide(board, d as Dir)) return { valid: false, solved: false, count: 0, board };
  return { valid: true, solved: isSolved(board), count: moves.length, board };
}

function permutation(size: number, seed: number): number[] {
  const rng = seededRng(seed);
  const p = Array.from({ length: size }, (_, i) => i);
  for (let i = size - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  return p;
}

/**
 * Which photo (an index into the pool) day n shows. The pool is dealt in shuffled cycles: no actor
 * repeats until every photo has been used, and a new cycle never opens with the actor who closed
 * the last one. `size` is the pool size, fixed for a schedule (the pool only grows by appending).
 */
export function stPhotoIndex(n: number, size: number): number {
  const k = Math.max(0, n - 1);
  const cycle = Math.floor(k / size), pos = k % size;
  const p = permutation(size, (cycle * 40503 + 1) ^ PHOTO_SALT);
  if (cycle > 0 && size > 1) {
    const prev = permutation(size, ((cycle - 1) * 40503 + 1) ^ PHOTO_SALT);
    if (p[0] === prev[size - 1]) [p[0], p[1]] = [p[1], p[0]];
  }
  return p[pos];
}

/** Four names for the identification question: the actor and three others (the same gender where possible), shuffled. */
export function stChoices(n: number, pool: { name: string; g?: string }[], answer: number): string[] {
  const rng = seededRng((n * 7919) ^ CHOICE_SALT);
  const a = pool[answer];
  const same = pool.filter((p, i) => i !== answer && (!a.g || p.g === a.g));
  const from = same.length >= 3 ? same : pool.filter((_, i) => i !== answer);
  const picked = new Set<string>();
  while (picked.size < 3) picked.add(from[Math.floor(rng() * from.length)].name);
  const out = [a.name, ...picked];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
