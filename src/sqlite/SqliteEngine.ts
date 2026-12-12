/// <reference path="./sql-asm.d.ts" />
import initSqlJs from 'sql.js/dist/sql-asm.js';
import type { SqlJsDatabase, SqlJsStatement } from 'sql.js/dist/sql-asm.js';

import type { SqlRow, SqlStatement } from '../index.js';
import type { SqlEngine } from '../host/core/services.js';
import { ensureTextDecoder } from './textDecoder.js';

/** Where the database is kept between runs of the app, as a SQLite file. */
export interface SnapshotStore {
  /** The last saved database, or null if there is none yet. */
  load(): Promise<Uint8Array | null>;
  save(database: Uint8Array): Promise<void>;
}

export interface SqliteEngineOptions {
  /** Without it the database lives in memory and is lost when the app closes. */
  snapshots?: SnapshotStore;
  /** How long after the last write the database is saved, in milliseconds. Defaults to 400. */
  saveDelay?: number;
  /** How many compiled statements are kept for reuse. Defaults to 64. */
  statementCache?: number;
  /** Told when a save fails. Defaults to a console warning. The save is retried after the next write. */
  onSaveError?: (error: unknown) => void;
}

/**
 * SQLite running inside the app: the real SQLite, compiled to JavaScript, so
 * it needs neither WebAssembly nor a native module. A query is a function
 * call, not a network request.
 *
 * It starts on first use: nothing is loaded until someone runs SQL. Each
 * distinct SQL text is compiled once and reused. The database is saved to the
 * snapshot store shortly after a burst of writes, not after each one.
 *
 * One statement per call: anything after the first `;` is ignored.
 */
export class SqliteEngine implements SqlEngine {
  private readonly snapshots: SnapshotStore | undefined;
  private readonly saveDelay: number;
  private readonly cacheSize: number;
  private readonly onSaveError: (error: unknown) => void;

  private opening: Promise<SqlJsDatabase> | undefined;
  private readonly statements = new Map<string, SqlJsStatement>();
  private dirty = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(options: SqliteEngineOptions = {}) {
    this.snapshots = options.snapshots;
    this.saveDelay = options.saveDelay ?? 400;
    this.cacheSize = options.statementCache ?? 64;
    this.onSaveError =
      options.onSaveError ??
      ((error) => console.warn('[sqlite] could not save the database:', error));
  }

  async query(statement: SqlStatement): Promise<SqlRow[]> {
    const database = await this.open();
    // SqlDatabase keeps `query` read-only. If a write gets here anyway (the
    // engine used directly, a function with side effects), it is still saved.
    const before = this.totalChanges(database);
    const rows = this.execute(database, statement);
    if (this.totalChanges(database) !== before) {
      this.wrote();
    }
    return rows;
  }

  async run(statement: SqlStatement): Promise<number> {
    const database = await this.open();
    this.execute(database, statement);
    this.wrote();
    return database.getRowsModified();
  }

  async transaction(statements: readonly SqlStatement[]): Promise<void> {
    const database = await this.open();
    database.run('BEGIN');
    try {
      for (const statement of statements) {
        this.execute(database, statement);
      }
      database.run('COMMIT');
    } catch (error) {
      try {
        database.run('ROLLBACK');
      } catch (rollbackError) {
        // The statement's error is what the caller needs; keep both.
        throw Object.assign(
          new Error(
            `${error instanceof Error ? error.message : String(error)} (and the rollback failed)`,
          ),
          { cause: error, rollbackError },
        );
      }
      throw error;
    }
    this.wrote();
  }

  /** Saves now, without waiting for the delay. Resolves when the save has finished. */
  flush(): Promise<void> {
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }
    this.saving = this.saving.then(() => this.save());
    return this.saving;
  }

  /** Loads SQLite and the saved database once. A failed start is tried again on the next call. */
  private open(): Promise<SqlJsDatabase> {
    if (!this.opening) {
      this.opening = this.start().catch((error: unknown) => {
        this.opening = undefined;
        throw error;
      });
    }
    return this.opening;
  }

  private async start(): Promise<SqlJsDatabase> {
    ensureTextDecoder();
    // If the saved database cannot be read, starting fails: opening an empty
    // one instead would overwrite the saved one at the next write.
    const [sqlite, saved] = await Promise.all([
      initSqlJs(),
      this.snapshots ? this.snapshots.load() : null,
    ]);
    return new sqlite.Database(saved);
  }

  /** Everything here is synchronous, so a statement is never interrupted by a save. */
  private execute(database: SqlJsDatabase, statement: SqlStatement): SqlRow[] {
    const compiled = this.compiled(database, statement.sql);
    try {
      compiled.bind(statement.params ?? []);
      const rows: SqlRow[] = [];
      while (compiled.step()) {
        rows.push(compiled.getAsObject());
      }
      return rows;
    } finally {
      compiled.reset();
    }
  }

  /** Rows changed since the database was opened, by any statement. */
  private totalChanges(database: SqlJsDatabase): number {
    const [row] = this.execute(database, { sql: 'SELECT total_changes() AS n' });
    return typeof row?.n === 'number' ? row.n : 0;
  }

  /** The compiled form of `sql`, from the cache when it has been seen before. */
  private compiled(database: SqlJsDatabase, sql: string): SqlJsStatement {
    const cached = this.statements.get(sql);
    if (cached) {
      // Move to the end: the least recently used statement is evicted first.
      this.statements.delete(sql);
      this.statements.set(sql, cached);
      return cached;
    }
    const fresh = database.prepare(sql);
    this.statements.set(sql, fresh);
    if (this.statements.size > this.cacheSize) {
      for (const [oldestSql, oldest] of this.statements) {
        oldest.free();
        this.statements.delete(oldestSql);
        break;
      }
    }
    return fresh;
  }

  private wrote(): void {
    this.dirty = true;
    if (!this.snapshots) {
      return;
    }
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => void this.flush(), this.saveDelay);
  }

  private async save(): Promise<void> {
    if (!this.dirty || !this.snapshots || !this.opening) {
      return;
    }
    this.dirty = false;
    try {
      const database = await this.opening;
      const file = database.export();
      // Exporting frees every compiled statement, so the cache starts over.
      this.statements.clear();
      await this.snapshots.save(file);
    } catch (error) {
      this.dirty = true;
      this.onSaveError(error);
    }
  }
}
