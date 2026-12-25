/**
 * The Daily Screen Test: a 4 × 4 (Standard) or 5 × 5 (Expert) sliding puzzle of a mystery actor's photo, one a day, the same for
 * everyone. Pure functions shared by the Worker (and mirrored in public/js/screentest.js).
 *
 * Tiles are numbered in solved order (row by row); the last is the empty square, bottom right.
 * A board is an array of tile numbers by position. A move is the direction a tile slides into
 * the empty square: U, D, L or R. A round's moves, as one string, replay from the day's scramble.
 */
import { DAY_MS } from "./config";
import { seededRng } from "./course";

/** Grid sizes: Easy (3 × 3), Standard (4 × 4, the default) and Expert (5 × 5). Same actor for all. */
export const ST_SIZES = [3, 4, 5] as const;
export type StSize = (typeof ST_SIZES)[number];
export const ST_SIZE: StSize = 5;
export const ST_EMPTY = ST_SIZE * ST_SIZE - 1;
export const isStSize = (n: unknown): n is StSize => n === 3 || n === 4 || n === 5;
/** The first Daily Screen Test (#1, 25 December 2026). Days turn at UTC midnight, like the Daily Challenge. */
export const ST_EPOCH = Date.UTC(2026, 11, 25);
export const stNumber = (now: number) => Math.floor((now - ST_EPOCH) / DAY_MS) + 1;
export const stNextAt = (now: number) => ST_EPOCH + stNumber(now) * DAY_MS;
/**
 * Player Points: solving Easy 5, Standard 10 or Expert 20 (a harder size earns only the difference, so at
 * most 20), and naming the actor at the first attempt 5: at most 25 a puzzle.
 */
export const ST_POINTS = { solve: { 3: 5, 4: 10, 5: 20 }, identify: 5 } as const;
// Salts keep the Screen Test independent of the Daily and Weekly Challenges' random streams.
const PHOTO_SALT = 0x5c7e_e57, BOARD_SALT = 0x51d3_7113, CHOICE_SALT = 0xc401_ce5, SMALL_SALT = 0x4b0a_4d16, EASY_SALT = 0x3e45_9a11;
const SALT: Record<StSize, number> = { 3: EASY_SALT, 4: SMALL_SALT, 5: BOARD_SALT };
// Scramble length and how many picture tiles must end up out of place, by size.
const SHUFFLE: Record<StSize, { slides: number; misplaced: number }> = { 3: { slides: 100, misplaced: 6 }, 4: { slides: 200, misplaced: 12 }, 5: { slides: 400, misplaced: 20 } };

export type Dir = "U" | "D" | "L" | "R";
// Where the tile comes from, relative to the empty square.
const step = (d: Dir, n: number) => ({ U: n, D: -n, L: 1, R: -1 })[d];

/** Slide the tile that moves in direction `d` into the empty square; false when no tile can. */
export function slide(board: number[], d: Dir, n: number = ST_SIZE): boolean {
  const empty = n * n - 1;
  const e = board.indexOf(empty);
  const from = e + step(d, n);
  if (from < 0 || from >= board.length) return false;
  if ((d === "L" || d === "R") && Math.floor(from / n) !== Math.floor(e / n)) return false;
  board[e] = board[from];
  board[from] = empty;
  return true;
}

export const solvedBoard = (n: number = ST_SIZE) => Array.from({ length: n * n }, (_, i) => i);
export const isSolved = (board: number[]) => board.every((t, i) => t === i);
const OPPOSITE: Record<Dir, Dir> = { U: "D", D: "U", L: "R", R: "L" };

/**
 * Day n's starting board at a size: the solved photo shuffled by legal slides only, so it can always
 * be solved. Never an immediate undo, and most picture tiles end up out of place.
 */
export function stScramble(n: number, size: StSize = ST_SIZE): number[] {
  return scramble(n, size).board;
}
/** The slides that made day n's scramble: reversed, they solve it (used by tests). */
export function stSolution(n: number, size: StSize = ST_SIZE): string {
  return [...scramble(n, size).moves].reverse().map((d) => OPPOSITE[d as Dir]).join("");
}
function scramble(n: number, size: StSize): { board: number[]; moves: string } {
  // Each size has its own stream; the 4 × 4 and 5 × 5 ones are unchanged, so saved rounds still replay.
  const rng = seededRng((n * 2654435761) ^ SALT[size]);
  const empty = size * size - 1;
  const { slides, misplaced } = SHUFFLE[size];
  for (let attempt = 0; ; attempt++) {
    const b = solvedBoard(size);
    let moves = "";
    let last: Dir | null = null;
    for (let i = 0; i < slides; ) {
      const d = (["U", "D", "L", "R"] as Dir[])[Math.floor(rng() * 4)];
      if (last && d === OPPOSITE[last]) continue;
      if (slide(b, d, size)) (last = d), (moves += d), i++;
    }
    // Finish with the empty square home (bottom right), as in the solved photo.
    while (b.indexOf(empty) % size < size - 1) slide(b, "L", size), (moves += "L");
    while (b.indexOf(empty) < empty) slide(b, "U", size), (moves += "U");
    if (b.filter((t, i) => t !== empty && t !== i).length >= misplaced || attempt > 20) return { board: b, moves };
  }
}

/** Replay a round's moves from day n's scramble. Invalid when a move is not a legal slide. */
export function stReplay(n: number, moves: string, size: StSize = ST_SIZE): { valid: boolean; solved: boolean; count: number; board: number[] } {
  const board = stScramble(n, size);
  if (!/^[UDLR]*$/.test(moves)) return { valid: false, solved: false, count: 0, board };
  for (const d of moves) if (!slide(board, d as Dir, size)) return { valid: false, solved: false, count: 0, board };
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
