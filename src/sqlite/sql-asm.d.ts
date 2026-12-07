// The part of sql.js this package uses. sql.js ships no types for its dist files.
declare module 'sql.js/dist/sql-asm.js' {
  type Value = string | number | null;

  export interface SqlJsStatement {
    bind(values?: readonly Value[]): boolean;
    /** Moves to the next row. False when there are no more. */
    step(): boolean;
    getAsObject(): Record<string, Value>;
    reset(): void;
    free(): boolean;
  }

  export interface SqlJsDatabase {
    prepare(sql: string): SqlJsStatement;
    run(sql: string): unknown;
    getRowsModified(): number;
    /** The whole database as a SQLite file. Frees every prepared statement. */
    export(): Uint8Array;
    close(): void;
  }

  export interface SqlJsStatic {
    Database: new (data?: Uint8Array | null) => SqlJsDatabase;
  }

  export default function initSqlJs(config?: object): Promise<SqlJsStatic>;
}
