/**
 * The public course directory: one row per public course, kept in step by
 * each course's own Durable Object. Private and archived courses are never
 * stored here. Pure SQL over a minimal interface so it can be unit-tested.
 */
import type { Sql } from "./atlas";

export interface DirEntry {
  code: string;
  name: string;
  creator: string;
  description: string;
  holes: number;
  par: number;
  timer: number;
  completed: number;
  publishedAt: number;
}

export type DirSort = "popular" | "recent";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS courses (
    code TEXT PRIMARY KEY, name TEXT NOT NULL, name_lc TEXT NOT NULL, creator TEXT NOT NULL,
    description TEXT NOT NULL, holes INTEGER NOT NULL, par INTEGER NOT NULL, timer INTEGER NOT NULL,
    completed INTEGER NOT NULL, published_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS courses_recent ON courses (published_at DESC)`,
  `CREATE INDEX IF NOT EXISTS courses_popular ON courses (completed DESC, published_at DESC)`,
];

export const DIR_PAGE = 50;

export class Directory {
  constructor(private sql: Sql) {
    for (const q of SCHEMA) sql.exec(q);
  }

  upsert(e: DirEntry) {
    this.sql.exec(
      `INSERT INTO courses (code, name, name_lc, creator, description, holes, par, timer, completed, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET name = excluded.name, name_lc = excluded.name_lc, creator = excluded.creator,
         description = excluded.description, holes = excluded.holes, par = excluded.par, timer = excluded.timer,
         completed = excluded.completed, published_at = excluded.published_at`,
      e.code, e.name, e.name.toLowerCase(), e.creator, e.description, e.holes, e.par, e.timer, e.completed, e.publishedAt,
    );
  }

  remove(code: string) {
    this.sql.exec(`DELETE FROM courses WHERE code = ?`, code);
  }

  list(opts: { q?: string; holes?: number; sort?: DirSort; offset?: number }): { courses: DirEntry[]; more: boolean } {
    const where: string[] = [];
    const params: unknown[] = [];
    const q = (opts.q ?? "").trim().toLowerCase().slice(0, 40);
    if (q) {
      where.push(`name_lc LIKE ? ESCAPE '\\'`);
      params.push(`%${q.replace(/[\\%_]/g, (m) => "\\" + m)}%`);
    }
    if (opts.holes === 9 || opts.holes === 18) {
      where.push(`holes = ?`);
      params.push(opts.holes);
    }
    const order = opts.sort === "recent" ? `published_at DESC` : `completed DESC, published_at DESC`;
    const offset = Math.max(0, Math.min(10_000, Math.floor(opts.offset ?? 0)));
    const rows = this.sql
      .exec(
        `SELECT code, name, creator, description, holes, par, timer, completed, published_at AS publishedAt FROM courses
         ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${order} LIMIT ? OFFSET ?`,
        ...params, DIR_PAGE + 1, offset,
      )
      .toArray() as unknown as DirEntry[];
    return { courses: rows.slice(0, DIR_PAGE), more: rows.length > DIR_PAGE };
  }
}
