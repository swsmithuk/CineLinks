// Minimal types for Node's built-in SQLite, used only by the unit tests.
declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(path: string);
    prepare(sql: string): { all(...params: unknown[]): unknown[] };
  }
}
