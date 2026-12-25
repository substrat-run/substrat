import { ImapSyntaxError } from './errors.js';
import type { Token } from './tokens.js';

export type FetchItem =
  | { kind: 'simple'; name: 'FLAGS' | 'UID' | 'INTERNALDATE' | 'RFC822.SIZE' | 'ENVELOPE' | 'BODYSTRUCTURE' | 'BODY' }
  | {
      kind: 'section';
      /** What the response names the data: `BODY[HEADER]`, or `RFC822` for the old spelling. */
      label: string;
      section: string;
      fields: string[];
      /** BODY[...] without PEEK marks the message seen; the old RFC822.HEADER never did. */
      marksSeen: boolean;
      partial: { start: number; length: number } | null;
    };

export const MAX_FETCH_ITEMS = 32;
export const MAX_HEADER_FIELDS = 64;
const MACROS: Record<string, string[]> = {
  ALL: ['FLAGS', 'INTERNALDATE', 'RFC822.SIZE', 'ENVELOPE'],
  FAST: ['FLAGS', 'INTERNALDATE', 'RFC822.SIZE'],
  FULL: ['FLAGS', 'INTERNALDATE', 'RFC822.SIZE', 'ENVELOPE', 'BODY'],
};
const SIMPLE = new Set(['FLAGS', 'UID', 'INTERNALDATE', 'RFC822.SIZE', 'ENVELOPE', 'BODYSTRUCTURE', 'BODY']);
const BODY = /^BODY(\.PEEK)?\[([^\]]*)\](?:<(\d{1,10})\.(\d{1,10})>)?$/i;
const SECTION = /^((?:\d+\.)*\d+)?(?:\.?(HEADER\.FIELDS\.NOT|HEADER\.FIELDS|HEADER|TEXT|MIME))?$/i;

/** The items of a FETCH, from its second argument. A macro, one item, or a list. */
export function parseFetchItems(arg: Token | undefined): FetchItem[] {
  const atoms = arg?.t === 'list' ? arg.v : arg ? [arg] : [];
  const names: string[] = [];
  for (const a of atoms) {
    if (a.t !== 'atom') throw new ImapSyntaxError('a fetch item was expected');
    names.push(...(MACROS[a.v.toUpperCase()] ?? [a.v]));
  }
  if (names.length === 0 || names.length > MAX_FETCH_ITEMS) throw new ImapSyntaxError('wrong number of fetch items');
  return names.map(item);
}

function item(name: string): FetchItem {
  const up = name.toUpperCase();
  if (SIMPLE.has(up)) return { kind: 'simple', name: up as never };
  if (up === 'RFC822') return { kind: 'section', label: 'RFC822', section: '', fields: [], marksSeen: true, partial: null };
  if (up === 'RFC822.HEADER') return { kind: 'section', label: 'RFC822.HEADER', section: 'HEADER', fields: [], marksSeen: false, partial: null };
  if (up === 'RFC822.TEXT') return { kind: 'section', label: 'RFC822.TEXT', section: 'TEXT', fields: [], marksSeen: true, partial: null };
  const m = BODY.exec(name);
  if (!m) throw new ImapSyntaxError('unknown fetch item');
  let section = m[2]!.trim();
  let fields: string[] = [];
  // `HEADER.FIELDS (a b)`: cut at the parenthesis by hand, since a pattern over a client's long run of spaces backtracks.
  const open = section.indexOf('(');
  const list = open >= 0 && section.endsWith(')') && !section.slice(open + 1, -1).includes('(') && !section.slice(open + 1, -1).includes(')');
  if (list) {
    const inner = section.slice(open + 1, -1);
    section = section.slice(0, open).trimEnd();
    fields = [...inner.matchAll(/"((?:[^"\\]|\\.)*)"|([^\s"]+)/g)].map((x) => (x[1] ?? x[2]!).replace(/\\(.)/g, '$1'));
    if (fields.length > MAX_HEADER_FIELDS) throw new ImapSyntaxError('too many header fields');
  }
  const s = SECTION.exec(section);
  if (!s || (/^HEADER\.FIELDS/i.test(s[2] ?? '') !== list)) throw new ImapSyntaxError('bad section');
  const partial = m[3] === undefined ? null : { start: Number(m[3]), length: Number(m[4]) };
  const label = `BODY[${section}${list ? ` (${fields.map((f) => (/^[^\s"()\\]+$/.test(f) ? f : `"${f.replace(/["\\]/g, '\\$&')}"`)).join(' ')})` : ''}]${partial ? `<${partial.start}>` : ''}`;
  return { kind: 'section', label, section, fields, marksSeen: !m[1], partial };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** An ISO timestamp as an IMAP date-time: `25-Dec-2026 10:00:00 +0000`. */
export function imapDate(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

/** `after(ranges, n)`: what is left of the ranges above `n`, so a long FETCH is answered a page at a time. */
export function after(ranges: [number, number][], n: number): [number, number][] {
  return ranges.flatMap(([a, b]) => (b <= n ? [] : [[Math.max(a, n + 1), b] as [number, number]]));
}
