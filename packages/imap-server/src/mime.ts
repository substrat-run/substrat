/**
 * Reading a stored message the way IMAP shows it: its header, its parts and where each starts, the
 * envelope a list is drawn from, the body structure and the numbered sections a client fetches. The
 * bytes are the message exactly as received; nothing here rewrites them, so every section is a slice.
 *
 * Text in this module is a *binary string* — one character per byte — so an offset into the string is
 * an offset into the message, and a header that is not ASCII goes back out as the bytes it came in.
 * Decoding is the client's job (encoded words, charsets).
 */

/** The most parts one message is walked into, and the deepest it nests: a message is not trusted to bound itself. */
export const MAX_PARTS = 1000;
export const MAX_NESTING = 16;
/** What is built from one message's headers, whatever it says: how many, how much text, how many addresses and parameters. */
export const MAX_HEADERS = 512;
export const MAX_HEADER_BLOCK = 256 * 1024;
export const MAX_HEADER_VALUE = 64 * 1024;
export const MAX_ADDRESSES = 256;
export const MAX_PARAMS = 32;
/** RFC 2046 §5.1.1: a boundary is 1 to 70 characters. A longer one names no parts. */
export const MAX_BOUNDARY = 70;

import type { Meter } from './glob.js';

/** What a parse did, for a test that holds its cost to the message's size. */
export interface ParseMeter {
  parts: number;
  /** Characters examined while looking for line ends, blank lines and delimiters. */
  scanned: number;
  /** Multipart delimiters collected. */
  delimiters: number;
}

export interface Header {
  name: string;
  /** Unfolded: the lines joined, without the fold's line break. */
  value: string;
  /** Where the header's own bytes (name to the end of its last line) sit in the message. */
  start: number;
  end: number;
}

export interface MimePart {
  /** The part's header block, up to and including the blank line that ends it. */
  headerStart: number;
  bodyStart: number;
  bodyEnd: number;
  headers: Header[];
  /** Lower-case. A part that says nothing is `text/plain`. */
  type: string;
  subtype: string;
  params: Record<string, string>;
  id: string | null;
  description: string | null;
  /** Upper-case, `7BIT` when absent. */
  encoding: string;
  disposition: { type: string; params: Record<string, string> } | null;
  language: string | null;
  location: string | null;
  md5: string | null;
  /** Bytes of the body, as stored (not decoded). */
  size: number;
  /** Lines of the body, counted for text and message parts. */
  lines: number;
  /** A multipart's parts; for `message/rfc822`, the one embedded message. */
  children: MimePart[];
}

export const toBinaryString = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.byteLength; i += 8192) s += String.fromCharCode(...b.subarray(i, Math.min(i + 8192, b.byteLength)));
  return s;
};
export const fromBinaryString = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

export interface ParsedMessage extends MimePart {
  /** The message as a binary string, kept so addresses and envelopes read from it without another copy. */
  readonly text: string;
}

export function parseMessage(raw: Uint8Array, meter?: ParseMeter): ParsedMessage {
  const text = toBinaryString(raw);
  const budget: ParseMeter = meter ?? { parts: 0, scanned: 0, delimiters: 0 };
  const root = parsePart(text, 0, text.length, 'text', 'plain', 0, budget);
  return Object.assign(root, { text });
}

/** The header block of `[start, end)`: where it ends, and where the body begins. Looks at no byte outside the part. */
function headerEnd(text: string, start: number, end: number, meter: ParseMeter): { headerEnd: number; bodyStart: number } {
  let at = start;
  while (at < end) {
    const nl = text.indexOf('\n', at);
    // What the search really covered, even where it ran past the part's end to find a line feed.
    meter.scanned += (nl < 0 ? text.length : nl + 1) - at;
    if (nl < 0 || nl >= end) return { headerEnd: end, bodyStart: end };
    if (nl === at || (nl === at + 1 && text[at] === '\r')) return { headerEnd: at, bodyStart: nl + 1 };
    at = nl + 1;
  }
  return { headerEnd: end, bodyStart: end };
}

function readHeaders(text: string, start: number, end: number, meter: ParseMeter): Header[] {
  const out: Header[] = [];
  let at = start;
  while (at < end && out.length < MAX_HEADERS) {
    let nl = text.indexOf('\n', at);
    if (nl < 0 || nl >= end) nl = end - 1;
    let lineEnd = nl + 1;
    // A line that starts with white space continues the one before.
    while (lineEnd < end && (text[lineEnd] === ' ' || text[lineEnd] === '\t')) {
      const n = text.indexOf('\n', lineEnd);
      lineEnd = n < 0 || n >= end ? end : n + 1;
    }
    meter.scanned += lineEnd - at;
    const raw = text.slice(at, lineEnd).replace(/\r?\n[ \t]+/g, ' ').replace(/\r?\n$/, '');
    const colon = raw.indexOf(':');
    if (colon > 0 && !/[\s\x00-\x1f]/.test(raw.slice(0, colon))) out.push({ name: raw.slice(0, colon), value: raw.slice(colon + 1).trim().slice(0, MAX_HEADER_VALUE), start: at, end: lineEnd });
    at = lineEnd;
  }
  return out;
}

const headerOf = (hs: Header[], name: string): string | null => hs.find((h) => h.name.toLowerCase() === name)?.value ?? null;

/** `type/subtype; a=b; c="d"` — parameters without RFC 2231 continuations, which only a filename ever needs. */
function parseParameterised(value: string | null): { main: string; params: Record<string, string> } {
  if (!value) return { main: '', params: Object.create(null) };
  const parts = splitOutsideQuotes(value, ';');
  const params: Record<string, string> = Object.create(null);
  for (const p of parts.slice(1, MAX_PARAMS + 1)) {
    const eq = p.indexOf('=');
    if (eq < 1) continue;
    let v = p.slice(eq + 1).trim();
    if (v.startsWith('"')) v = v.slice(1, v.lastIndexOf('"') > 0 ? v.lastIndexOf('"') : undefined).replace(/\\(.)/g, '$1');
    params[p.slice(0, eq).trim().toLowerCase()] = v;
  }
  return { main: parts[0]!.trim(), params };
}

function splitOutsideQuotes(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === '\\' && q) cur += c + (s[++i] ?? '');
    else if (c === '"') (q = !q), (cur += c);
    else if (c === sep && !q) (out.push(cur), (cur = ''));
    else cur += c;
  }
  out.push(cur);
  return out;
}

function parsePart(text: string, start: number, end: number, defType: string, defSub: string, depth: number, budget: ParseMeter): MimePart {
  budget.parts++;
  const { headerEnd: hEnd, bodyStart } = headerEnd(text, start, end, budget);
  const headers = readHeaders(text, start, Math.min(hEnd, start + MAX_HEADER_BLOCK), budget);
  const ct = parseParameterised(headerOf(headers, 'content-type'));
  const [t, s] = ct.main.toLowerCase().split('/');
  const type = t && s && /^[\w.+-]+$/.test(t) && /^[\w.+-]+$/.test(s) ? t : defType;
  const subtype = type === t ? s! : defSub;
  const cd = parseParameterised(headerOf(headers, 'content-disposition'));
  const part: MimePart = {
    headerStart: start,
    bodyStart,
    bodyEnd: end,
    headers,
    type,
    subtype,
    params: ct.params,
    id: headerOf(headers, 'content-id'),
    description: headerOf(headers, 'content-description'),
    encoding: (headerOf(headers, 'content-transfer-encoding') ?? '7BIT').trim().toUpperCase(),
    disposition: cd.main ? { type: cd.main.toLowerCase(), params: cd.params } : null,
    language: headerOf(headers, 'content-language'),
    location: headerOf(headers, 'content-location'),
    md5: headerOf(headers, 'content-md5'),
    size: end - bodyStart,
    lines: 0,
    children: [],
  };
  if (type === 'text' || (type === 'message' && subtype === 'rfc822')) part.lines = countLines(text, bodyStart, end);
  if (depth >= MAX_NESTING) return part;
  if (type === 'multipart' && ct.params.boundary && ct.params.boundary.length <= MAX_BOUNDARY) {
    for (const [a, b] of splitMultipart(text, bodyStart, end, ct.params.boundary, budget)) {
      if (budget.parts >= MAX_PARTS) break;
      part.children.push(parsePart(text, a, b, 'text', 'plain', depth + 1, budget));
    }
  } else if (type === 'message' && subtype === 'rfc822' && budget.parts < MAX_PARTS) {
    part.children.push(parsePart(text, bodyStart, end, 'text', 'plain', depth + 1, budget));
  }
  return part;
}

function countLines(text: string, a: number, b: number): number {
  let n = 0;
  for (let i = text.indexOf('\n', a); i >= 0 && i < b; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/**
 * The byte ranges between a multipart's delimiter lines; the preamble and epilogue belong to nobody.
 * Collects no more delimiters than the parts it will build, and looks only as far along a line as it
 * takes to know whether the line is a delimiter.
 */
function splitMultipart(text: string, start: number, end: number, boundary: string, meter: ParseMeter): [number, number][] {
  const delim = `--${boundary}`;
  const starts: { line: number; next: number }[] = [];
  // Line by line: a delimiter is a line that starts with the boundary, so each line costs its own length
  // and no more, whatever the text before it looked like, and the boundary is short.
  let line = start;
  while (line < end && starts.length <= MAX_PARTS) {
    const nl = text.indexOf('\n', line);
    const stop = nl < 0 || nl >= end ? end : nl;
    meter.scanned += (nl < 0 ? text.length : nl + 1) - line;
    if (text.startsWith(delim, line) && line + delim.length <= stop) {
      let j = line + delim.length;
      const closing = text.startsWith('--', j) && j + 2 <= stop;
      if (closing) j += 2;
      while (j < stop && (text[j] === ' ' || text[j] === '\t')) j++;
      if (text[j] === '\r') j++;
      if (j >= stop) {
        meter.delimiters++;
        starts.push({ line, next: Math.min(stop + 1, end) });
        if (closing) break;
      }
    }
    line = stop + 1;
  }
  const out: [number, number][] = [];
  for (let k = 0; k < starts.length - 1 && out.length < MAX_PARTS; k++) {
    // The line break before a delimiter belongs to the delimiter.
    let b = starts[k + 1]!.line;
    if (text[b - 1] === '\n') b--;
    if (text[b - 1] === '\r') b--;
    out.push([starts[k]!.next, Math.max(starts[k]!.next, b)]);
  }
  return out;
}

// ---- addresses and the envelope ----

type Address = { name: string | null; mailbox: string; host: string | null };

function splitAddresses(value: string, meter?: Meter): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  let angle = 0;
  let paren = 0;
  for (let i = 0; i < value.length; i++) {
    if (meter) meter.steps++;
    const c = value[i]!;
    if (c === '\\' && (q || paren)) cur += c + (value[++i] ?? '');
    else if (c === '"' && !paren) (q = !q), (cur += c);
    else if (!q && c === '(') (paren++, (cur += c));
    else if (!q && c === ')' && paren) (paren--, (cur += c));
    else if (!q && !paren && c === '<') (angle++, (cur += c));
    else if (!q && !paren && c === '>') (angle = Math.max(0, angle - 1), (cur += c));
    else if (c === ',' && !q && !angle && !paren) (out.push(cur), (cur = ''));
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

function stripComments(s: string, meter?: Meter): string {
  let out = '';
  let depth = 0;
  let q = false;
  for (let i = 0; i < s.length; i++) {
    if (meter) meter.steps++;
    const c = s[i]!;
    if (c === '\\' && (q || depth)) {
      if (!depth) out += c + (s[i + 1] ?? '');
      i++;
    } else if (c === '"' && !depth) (q = !q), (out += c);
    else if (!q && c === '(') depth++;
    else if (!q && c === ')' && depth) depth--;
    else if (!depth) out += c;
  }
  return out;
}

export function parseAddresses(value: string | null, meter?: Meter): Address[] {
  if (!value) return [];
  const out: Address[] = [];
  for (const item of splitAddresses(stripComments(value, meter), meter).slice(0, MAX_ADDRESSES)) {
    // The pattern below reads the item once, front to back.
    if (meter) meter.steps += item.length;
    const m = /^(.*?)<([^<>]*)>\s*$/s.exec(item);
    const spec = (m ? m[2]! : item).trim();
    let name: string | null = m ? m[1]!.trim() : null;
    if (name?.startsWith('"') && name.endsWith('"') && name.length >= 2) name = name.slice(1, -1).replace(/\\(.)/g, '$1');
    const at = spec.lastIndexOf('@');
    if (!spec) continue;
    out.push({ name: name || null, mailbox: at < 0 ? spec : spec.slice(0, at).replace(/^"|"$/g, ''), host: at < 0 ? null : spec.slice(at + 1) });
  }
  return out;
}

const hasHighBits = (s: string) => /[^\x20-\x7e]/.test(s);

/** An IMAP nstring: NIL, a quoted string, or a literal for what a quoted string cannot hold. */
export function nstring(s: string | null): string {
  if (s === null) return 'NIL';
  // A literal may hold any byte but NUL (IMAP4rev1; literal8 is another extension).
  s = s.replaceAll('\0', ' ');
  if (hasHighBits(s)) return `{${s.length}}\r\n${s}`;
  return `"${s.replace(/[\\"]/g, '\\$&')}"`;
}

const addressList = (a: Address[]): string =>
  a.length === 0 ? 'NIL' : `(${a.map((x) => `(${nstring(x.name)} NIL ${nstring(x.mailbox)} ${nstring(x.host)})`).join(' ')})`;

export function envelope(p: MimePart): string {
  const h = (n: string) => headerOf(p.headers, n);
  const from = parseAddresses(h('from'));
  const sender = parseAddresses(h('sender'));
  const reply = parseAddresses(h('reply-to'));
  return `(${[
    nstring(h('date')),
    nstring(h('subject')),
    addressList(from),
    addressList(sender.length ? sender : from),
    addressList(reply.length ? reply : from),
    addressList(parseAddresses(h('to'))),
    addressList(parseAddresses(h('cc'))),
    addressList(parseAddresses(h('bcc'))),
    nstring(h('in-reply-to')),
    nstring(h('message-id')),
  ].join(' ')})`;
}

// ---- body structure ----

const params = (p: Record<string, string>): string => {
  const e = Object.entries(p);
  return e.length === 0 ? 'NIL' : `(${e.map(([k, v]) => `${nstring(k.toUpperCase())} ${nstring(v)}`).join(' ')})`;
};

/** BODYSTRUCTURE (`extension` true) or BODY (false) of a part. */
export function bodyStructure(p: MimePart, extension: boolean): string {
  const disp = p.disposition ? `(${nstring(p.disposition.type.toUpperCase())} ${params(p.disposition.params)})` : 'NIL';
  if (p.type === 'multipart') {
    const kids = p.children.length ? p.children.map((c) => bodyStructure(c, extension)).join('') : '("TEXT" "PLAIN" NIL NIL NIL "7BIT" 0 0)';
    const ext = extension ? ` ${params(Object.fromEntries(Object.entries(p.params).filter(([k]) => k !== 'boundary')))} ${disp} ${nstring(p.language)} ${nstring(p.location)}` : '';
    return `(${kids} ${nstring(p.subtype.toUpperCase())}${ext})`;
  }
  const basic = `${nstring(p.type.toUpperCase())} ${nstring(p.subtype.toUpperCase())} ${params(p.params)} ${nstring(p.id)} ${nstring(p.description)} ${nstring(p.encoding)} ${p.size}`;
  let mid = '';
  if (p.type === 'message' && p.subtype === 'rfc822' && p.children[0]) mid = ` ${envelope(p.children[0])} ${bodyStructure(p.children[0], extension)} ${p.lines}`;
  else if (p.type === 'text') mid = ` ${p.lines}`;
  const ext = extension ? ` ${nstring(p.md5)} ${disp} ${nstring(p.language)} ${nstring(p.location)}` : '';
  return `(${basic}${mid}${ext})`;
}

// ---- sections ----

/**
 * The bytes of a FETCH section: `HEADER`, `TEXT`, `MIME`, `HEADER.FIELDS` (and `.NOT`) with their field
 * names, or a part number (`1.2`) with one of those after it. `null` when the message has no such part.
 * `section` is the text between the brackets, the field list given separately.
 */
export function sectionOf(raw: Uint8Array, msg: MimePart, section: string, fields: string[] = []): Uint8Array | null {
  const m = /^((?:\d+\.)*\d+)?\.?(HEADER\.FIELDS\.NOT|HEADER\.FIELDS|HEADER|TEXT|MIME)?$/i.exec(section.trim());
  if (!m || (!m[1] && !m[2] && section.trim() !== '')) return null;
  let part: MimePart = msg;
  let isMessage = true;
  if (m[1]) {
    for (const n of m[1].split('.')) {
      const i = Number(n);
      // A part's children are its multipart parts; a message part's one child is the message, whose own parts are numbered through it.
      const holder: MimePart | undefined = part.type === 'message' && part.subtype === 'rfc822' && part.children[0] ? part.children[0] : part;
      // A single part has one part, itself, only when it is the message or sits inside an embedded one.
      const next = holder.type === 'multipart' ? holder.children[i - 1] : i === 1 && (holder !== part || part === msg) ? holder : undefined;
      if (!next) return null;
      part = next;
    }
    isMessage = false;
  }
  const kind = m[2]?.toUpperCase();
  const slice = (a: number, b: number) => raw.slice(a, b);
  if (!kind) {
    // A numbered part's content; the whole message when no number.
    if (isMessage) return raw.slice();
    return slice(part.bodyStart, part.bodyEnd);
  }
  const target = !isMessage && part.type === 'message' && part.subtype === 'rfc822' && kind !== 'MIME' && part.children[0] ? part.children[0] : part;
  if (kind === 'MIME') return isMessage ? null : slice(part.headerStart, part.bodyStart);
  if (!isMessage && part.type !== 'message' && kind !== 'MIME') return null;
  if (kind === 'TEXT') return slice(target.bodyStart, target.bodyEnd);
  if (kind === 'HEADER') return slice(target.headerStart, target.bodyStart);
  const want = new Set(fields.map((f) => f.toLowerCase()));
  const keep = target.headers.filter((h) => (kind === 'HEADER.FIELDS') === want.has(h.name.toLowerCase()));
  const parts = keep.map((h) => raw.subarray(h.start, h.end));
  const blank = new Uint8Array([13, 10]);
  const total = parts.reduce((n, x) => n + x.byteLength, 0) + 2;
  const out = new Uint8Array(total);
  let at = 0;
  for (const x of parts) (out.set(x, at), (at += x.byteLength));
  out.set(blank, at);
  return out;
}
