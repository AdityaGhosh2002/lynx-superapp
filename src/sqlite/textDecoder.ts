/** Turns UTF-8 bytes into a string. Malformed input is decoded loosely, not rejected. */
export function decodeUtf8(bytes: ArrayLike<number>): string {
  const parts: string[] = [];
  let chunk: number[] = [];
  const length = bytes.length;
  let i = 0;
  const next = () => (bytes[i++] ?? 0) & 0x3f;

  while (i < length) {
    const first = bytes[i++] ?? 0;
    let codePoint: number;
    if (first < 0x80) {
      codePoint = first;
    } else if (first < 0xe0) {
      codePoint = ((first & 0x1f) << 6) | next();
    } else if (first < 0xf0) {
      codePoint = ((first & 0x0f) << 12) | (next() << 6) | next();
    } else {
      codePoint =
        ((first & 0x07) << 18) | (next() << 12) | (next() << 6) | next();
    }
    chunk.push(Math.min(codePoint, 0x10ffff));

    // Long strings are built in pieces to stay under argument-count limits.
    if (chunk.length === 4096) {
      parts.push(String.fromCodePoint(...chunk));
      chunk = [];
    }
  }
  parts.push(String.fromCodePoint(...chunk));
  return parts.join('');
}

/**
 * SQLite's JavaScript build reads its strings with `TextDecoder`, which not
 * every Lynx runtime has. This supplies a UTF-8 one where it is missing and
 * leaves an existing one alone.
 */
export function ensureTextDecoder(): void {
  const scope = globalThis as { TextDecoder?: unknown };
  if (typeof scope.TextDecoder === 'undefined') {
    scope.TextDecoder = class {
      decode(bytes?: ArrayLike<number>): string {
        return bytes ? decodeUtf8(bytes) : '';
      }
    };
  }
}
