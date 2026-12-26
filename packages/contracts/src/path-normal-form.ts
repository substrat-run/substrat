/**
 * A request path in one normal form, for a check whose reader is not the one that serves the path.
 *
 * What it is for: a path judged here is then read by someone else, who may decode it again, read a
 * backslash as a slash, drop a `;` parameter or resolve a dot segment. A credential binding is judged
 * here and served by the provider's server; the invocation log redacts link secrets here while the
 * router decodes the path its own way. Each judges the path in this form, so a spelling that reads
 * one way to the check and another way to the reader is caught.
 *
 * Zero-import, so the platform's entry, which bundles the invocation log, carries nothing more.
 */

/** How many times a segment is percent-decoded. A segment that still changes after this is not settled. */
export const PATH_DECODE_BOUND = 3;

/** One decoding of every run of escapes; a `%` not followed by two hex digits is a literal percent. */
function decodeOnce(segment: string): string | null {
  let failed = false;
  const decoded = segment.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      failed = true;
      return run;
    }
  });
  return failed ? null : decoded;
}

/** `segment` decoded until it settles, or null if it does not decode or still changes at the bound. */
function settled(segment: string): string | null {
  let current = segment;
  for (let round = 0; round <= PATH_DECODE_BOUND; round++) {
    const next = decodeOnce(current);
    if (next === null) return null;
    if (next === current) return current;
    if (round === PATH_DECODE_BOUND) return null;
    current = next;
  }
  return null;
}

/** Dot segments resolved, as RFC 3986 §5.2.4 does; `merge` also drops empty segments, as some servers do. */
function resolved(path: string, merge: boolean): string {
  const out: string[] = [];
  const segments = path.split('/').slice(1);
  segments.forEach((segment, i) => {
    const last = i === segments.length - 1;
    if (segment === '.' || segment === '..') {
      if (segment === '..') out.pop();
      if (last) out.push('');
    } else if (segment !== '' || !merge || last) {
      out.push(segment);
    }
  });
  return `/${out.join('/')}`;
}

/** {@link decodedPath}'s answer. */
export interface DecodedPath {
  /**
   * The path with each segment percent-decoded until it settles. From the first segment that does
   * not decode, or still changes at {@link PATH_DECODE_BOUND}, the path is cut: only the segments
   * before it are here.
   */
  readonly decoded: string;
  /** Whether the path was cut. */
  readonly cut: boolean;
}

/**
 * `pathname` (a URL's path, as sent) decoded to the bound and cut where it does not settle: all a
 * reader that only needs the decoded segments (the invocation log) takes, without the readings.
 */
export function decodedPath(pathname: string): DecodedPath {
  const kept: string[] = [];
  for (const segment of pathname.split('/')) {
    const decoded = settled(segment);
    if (decoded === null) return { decoded: kept.join('/'), cut: true };
    kept.push(decoded);
  }
  return { decoded: kept.join('/'), cut: false };
}

/** {@link normalPath}'s answer. */
export interface NormalPath extends DecodedPath {
  /**
   * The decoded path as a lenient server could read it: a backslash as a slash, each segment's `;`
   * parameters stripped, dot segments resolved, first keeping empty segments and then merging them
   * (always these two, in this order, so two paths' readings compare position by position). Null
   * when the path was cut, since what it names is not certain.
   */
  readonly readings: readonly [kept: string, merged: string] | null;
}

/** `pathname` (a URL's path, as sent) decoded to the bound, and its lenient readings. */
export function normalPath(pathname: string): NormalPath {
  const path = decodedPath(pathname);
  if (path.cut) return { ...path, readings: null };
  const lenient = path.decoded
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => segment.split(';')[0]!)
    .join('/');
  const rooted = lenient.startsWith('/') ? lenient : `/${lenient}`;
  return { ...path, readings: [resolved(rooted, false), resolved(rooted, true)] };
}
