/**
 * A small SQL scanner: just enough of SQLite's lexical rules to find where
 * each statement starts and what its leading keywords are. Comments, quoted
 * strings and identifiers are skipped, so `/* x *\/ BEGIN` and
 * `SELECT 'a;BEGIN'` are read correctly.
 *
 * It is not a parser. `SqlDatabase` uses it to refuse transaction control
 * and to keep `query` read-only; the engine still validates the SQL.
 */

/** The leading keywords of one statement, upper-cased. Empty for an empty statement. */
export type StatementHead = readonly string[];

const HEAD_LENGTH = 4;

/** Splits `sql` into statements and returns the first few keywords of each non-empty one. */
export function statementHeads(sql: string): StatementHead[] {
  const heads: string[][] = [];
  let head: string[] = [];
  // Inside CREATE TRIGGER ... BEGIN ... END, `;` does not end the statement.
  let triggerDepth = 0;
  let sawTrigger = false;
  let i = 0;
  const n = sql.length;

  const finish = () => {
    if (head.length > 0) {
      heads.push(head);
    }
    head = [];
    sawTrigger = false;
    triggerDepth = 0;
  };

  while (i < n) {
    const c = sql[i]!;
    // Whitespace.
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f') {
      i++;
      continue;
    }
    // -- line comment
    if (c === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i + 2);
      i = end === -1 ? n : end + 1;
      continue;
    }
    // /* block comment */ (unterminated runs to the end, as in SQLite)
    if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    // Quoted string or identifier: '...', "...", `...` (doubled quote escapes), [...]
    if (c === "'" || c === '"' || c === '`') {
      i = skipQuoted(sql, i, c);
      pushToken(head, '?');
      continue;
    }
    if (c === '[') {
      const end = sql.indexOf(']', i + 1);
      i = end === -1 ? n : end + 1;
      pushToken(head, '?');
      continue;
    }
    if (c === ';') {
      i++;
      if (triggerDepth === 0) {
        finish();
      }
      continue;
    }
    if (isWordStart(c)) {
      let j = i + 1;
      while (j < n && isWordPart(sql[j]!)) {
        j++;
      }
      const word = sql.slice(i, j).toUpperCase();
      i = j;
      pushToken(head, word);
      if (head.length <= 3 && word === 'TRIGGER' && head[0] === 'CREATE') {
        sawTrigger = true;
      }
      if (sawTrigger) {
        if (word === 'BEGIN' || word === 'CASE') {
          triggerDepth++;
        } else if (word === 'END' && triggerDepth > 0) {
          triggerDepth--;
        }
      }
      continue;
    }
    // Any other character: numbers, operators, punctuation.
    pushToken(head, '?');
    i++;
  }
  finish();
  return heads;
}

/** Keeps only the first few tokens of a statement; that is all anyone looks at. */
function pushToken(head: string[], token: string): void {
  if (head.length < HEAD_LENGTH) {
    head.push(token);
  }
}

function skipQuoted(sql: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return sql.length;
}

function isWordStart(c: string): boolean {
  return /[A-Za-z_]/.test(c) || c.charCodeAt(0) > 127;
}

function isWordPart(c: string): boolean {
  return /[A-Za-z0-9_$]/.test(c) || c.charCodeAt(0) > 127;
}

const TRANSACTION_KEYWORDS = new Set([
  'BEGIN',
  'COMMIT',
  'END',
  'ROLLBACK',
  'SAVEPOINT',
  'RELEASE',
]);

/** True if any statement in `sql` opens, closes or names a transaction. */
export function controlsTransaction(sql: string): boolean {
  return statementHeads(sql).some((head) =>
    TRANSACTION_KEYWORDS.has(head[0] ?? ''),
  );
}

const WRITE_KEYWORDS = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'REPLACE',
  'UPSERT',
]);

/**
 * True if `sql` is a single statement that only reads: SELECT, VALUES,
 * EXPLAIN, or WITH ... SELECT. Anything it cannot be sure of counts as a
 * write, so `query` refuses it and the caller uses `run`.
 */
export function isReadOnly(sql: string): boolean {
  const heads = statementHeads(sql);
  if (heads.length !== 1) {
    return false;
  }
  const first = heads[0]![0];
  if (first === 'SELECT' || first === 'VALUES' || first === 'EXPLAIN') {
    return true;
  }
  if (first === 'WITH') {
    // A common table expression can lead into INSERT, UPDATE or DELETE.
    return !containsKeyword(sql, WRITE_KEYWORDS);
  }
  return false;
}

/** True if any bare keyword (outside strings and comments) is in `keywords`. */
function containsKeyword(sql: string, keywords: ReadonlySet<string>): boolean {
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i]!;
    if (c === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i + 2);
      i = end === -1 ? n : end + 1;
    } else if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
    } else if (c === "'" || c === '"' || c === '`') {
      i = skipQuoted(sql, i, c);
    } else if (c === '[') {
      const end = sql.indexOf(']', i + 1);
      i = end === -1 ? n : end + 1;
    } else if (isWordStart(c)) {
      let j = i + 1;
      while (j < n && isWordPart(sql[j]!)) {
        j++;
      }
      if (keywords.has(sql.slice(i, j).toUpperCase())) {
        return true;
      }
      i = j;
    } else {
      i++;
    }
  }
  return false;
}
