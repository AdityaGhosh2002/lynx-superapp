import type { HostSql, SqlRow, SqlStatement, SqlValue } from '../../index.js';
import { Listeners } from './Listeners.js';
import type { SqlEngine } from './services.js';

/** Transactions belong to `batch`: one left open would hold up every other mini-app. */
const TRANSACTION_CONTROL =
  /^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i;

const CHANGE = 'change';

/**
 * The shared database, in front of whichever engine the shell chose.
 *
 * It adds what every engine would otherwise repeat: calls run one at a time
 * in the order they were made, and subscribers hear about every write.
 */
export class SqlDatabase implements HostSql {
  private readonly source: SqlEngine | (() => SqlEngine) | undefined;
  private engine: SqlEngine | undefined;
  private readonly listeners = new Listeners<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  /** `source` may be a function, so a costly engine is created only when first used. */
  constructor(source?: SqlEngine | (() => SqlEngine)) {
    this.source = source;
  }

  query<Row = SqlRow>(
    sql: string,
    params?: readonly SqlValue[],
  ): Promise<Row[]> {
    return this.enqueue(
      sql,
      (engine) => engine.query({ sql, params }) as Promise<Row[]>,
    );
  }

  async run(sql: string, params?: readonly SqlValue[]): Promise<number> {
    const changes = await this.enqueue(sql, (engine) =>
      engine.run({ sql, params }),
    );
    this.changed();
    return changes;
  }

  async batch(statements: readonly SqlStatement[]): Promise<void> {
    if (statements.length === 0) {
      return;
    }
    await this.enqueue(
      statements.map((statement) => statement.sql),
      (engine) => engine.transaction(statements),
    );
    this.changed();
  }

  subscribe(listener: () => void): () => void {
    return this.listeners.add(CHANGE, listener);
  }

  /** Runs `task` after every call made before it, whether those succeeded or not. */
  private enqueue<T>(
    sql: string | readonly string[],
    task: (engine: SqlEngine) => Promise<T>,
  ): Promise<T> {
    const texts = typeof sql === 'string' ? [sql] : sql;
    const result = this.queue.then(() => {
      if (texts.some((text) => TRANSACTION_CONTROL.test(text))) {
        throw new Error(
          'Transactions cannot be opened or closed by hand on the shared database. Use host.sql.batch.',
        );
      }
      return task(this.open());
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  private open(): SqlEngine {
    if (!this.engine) {
      if (!this.source) {
        throw new Error(
          'This shell has no SQL engine. Pass one to SuperAppProvider as `sql`.',
        );
      }
      this.engine =
        typeof this.source === 'function' ? this.source() : this.source;
    }
    return this.engine;
  }

  private changed(): void {
    for (const listener of this.listeners.of(CHANGE)) {
      try {
        listener();
      } catch (error) {
        // One subscriber failing must not hide the write from the others.
        console.error('[sql] a change listener threw:', error);
      }
    }
  }
}
