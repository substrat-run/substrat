/**
 * A SIE4 reader — the Swedish standard accounting interchange format, which is how
 * this connector reads a whole year's bookkeeping in one request instead of walking
 * per-voucher REST endpoints.
 *
 * Deliberately a parser over a *text* input, with no I/O of its own: the decoding
 * from PC8/CP437 happens in {@link decodeSie} below, called at the seam that owns the
 * bytes ({@link FortnoxApi.sieFile}),
 * so this file is pure and testable against a fixture, and a caller reading SIE from
 * somewhere else (an upload, an archive) can use it unchanged.
 *
 * ## What it reads, and what it deliberately ignores
 *
 * Posts read: `#FNAMN`, `#ORGNR`, `#VALUTA`, `#RAR`, `#KONTO`, `#DIM`, `#OBJEKT`,
 * `#VER` and its `#TRANS` rows. Everything else — `#IB`/`#UB`/`#RES` balances,
 * `#KTYP`, `#SRU`, the file metadata — is skipped, and skipped ON PURPOSE rather
 * than by omission:
 *
 * - **`#IB`/`#UB` are derived, and including them double-counts.** They are the
 *   opening and closing balances the vouchers already sum to. A reader that adds
 *   them to the `#TRANS` rows reports every balance twice over.
 * - Everything else is metadata this connector has no use for. An unknown post is
 *   ignored rather than fatal: SIE files carry vendor extensions, and refusing a
 *   file over a post we do not read would break on a Fortnox release that adds one.
 */

/**
 * Bytes 0x80–0xFF of code page 437, in order — the half of PC8 that is not ASCII.
 *
 * Generated from the code page, not typed from memory. Only the Swedish letters are
 * load-bearing here (0x84 ä, 0x86 å, 0x8E Ä, 0x8F Å, 0x94 ö, 0x99 Ö), but a partial
 * table would silently mangle everything else, so the whole upper half is present.
 */
export const CP437_HIGH =
  '\u00c7\u00fc\u00e9\u00e2\u00e4\u00e0\u00e5\u00e7\u00ea\u00eb\u00e8\u00ef\u00ee\u00ec\u00c4\u00c5' +
  '\u00c9\u00e6\u00c6\u00f4\u00f6\u00f2\u00fb\u00f9\u00ff\u00d6\u00dc\u00a2\u00a3\u00a5\u20a7\u0192' +
  '\u00e1\u00ed\u00f3\u00fa\u00f1\u00d1\u00aa\u00ba\u00bf\u2310\u00ac\u00bd\u00bc\u00a1\u00ab\u00bb' +
  '\u2591\u2592\u2593\u2502\u2524\u2561\u2562\u2556\u2555\u2563\u2551\u2557\u255d\u255c\u255b\u2510' +
  '\u2514\u2534\u252c\u251c\u2500\u253c\u255e\u255f\u255a\u2554\u2569\u2566\u2560\u2550\u256c\u2567' +
  '\u2568\u2564\u2565\u2559\u2558\u2552\u2553\u256b\u256a\u2518\u250c\u2588\u2584\u258c\u2590\u2580' +
  '\u03b1\u00df\u0393\u03c0\u03a3\u03c3\u00b5\u03c4\u03a6\u0398\u03a9\u03b4\u221e\u03c6\u03b5\u2229' +
  '\u2261\u00b1\u2265\u2264\u2320\u2321\u00f7\u2248\u00b0\u2219\u00b7\u221a\u207f\u00b2\u25a0\u00a0';

/** How many bytes {@link decodeSie} turns into text at a time: few enough to be one call's arguments. */
export const DECODE_BLOCK_BYTES = 8192;

/**
 * Decode a SIE file's bytes, honouring the charset it declares in `#FORMAT`.
 *
 * ## Why this is not `TextDecoder`
 *
 * SIE4 files are **PC8, which is code page 437** — an MS-DOS charset that predates the
 * standard and is NOT in the WHATWG Encoding registry, so `new TextDecoder('cp437')`
 * throws `RangeError` in every runtime. There is no web-standard decoder to reach for,
 * which is why the table above exists rather than an import.
 *
 * ## Why the wrong decoder was invisible
 *
 * This previously decoded as `iso-8859-1`, and nothing complained — twice over. Every
 * byte 0x00–0xFF is a valid latin1 code point, so a mis-decode can never produce U+FFFD
 * and the "no replacement character" check that guarded this could not fail by
 * construction. And `TextDecoder('iso-8859-1')` is really **windows-1252**, so Fortnox's
 * `0x94` ö arrived as `”`. The result was correct-looking Swedish account names with the
 * wrong letters in them — wrong data on a screen, never a throw. Confirmed against
 * api.fortnox.se 2026-09-03, whose export declares `#FORMAT PC8`.
 *
 * A file declaring any other charset is REFUSED rather than decoded on a guess: PC8 is
 * what SIE4 mandates and what every Fortnox export observed so far sends, and a wrong
 * guess is invisible rather than loud.
 */
export function decodeSie(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  requirePc8(view);
  // In blocks, never `out += character`: V8 links a node per append, all of them alive until the
  // string is flattened, so a 2 MB file held 40 MB of a Worker's 128 MB (#4189).
  return [...decodePc8(view)].join('');
}

/** How much of a file is read for the charset it declares. */
const HEADER_BYTES = 512;

/** Refuse a file that declares another charset than the one this reader implements. */
function requirePc8(head: Uint8Array): void {
  // `#FORMAT` is ASCII and sits in the header, so it can be read before the charset is
  // known — the one thing safe to decode without having decided first.
  const header = String.fromCharCode(...head.subarray(0, HEADER_BYTES));
  const declared = /^#FORMAT\s+"?([A-Za-z0-9-]+)"?/m.exec(header)?.[1]?.toUpperCase();
  if (declared !== undefined && declared !== 'PC8') {
    // Refusing beats guessing. Reading a charset wrong does not throw anywhere
    // downstream — it yields plausible Swedish account names with the wrong letters,
    // which is precisely the failure that survived a year of green tests here.
    throw new Error(
      `SIE #FORMAT ${declared} is not supported — this reader implements PC8 (CP437) only`,
    );
  }
}

/** PC8 bytes as text, a block at a time. One byte is one character, so any cut between bytes is safe. */
function* decodePc8(bytes: Uint8Array): Generator<string> {
  for (let at = 0; at < bytes.length; at += DECODE_BLOCK_BYTES) {
    const codes = Uint16Array.from(bytes.subarray(at, at + DECODE_BLOCK_BYTES), (byte) =>
      byte < 0x80 ? byte : CP437_HIGH.charCodeAt(byte - 0x80),
    );
    yield String.fromCharCode(...codes);
  }
}

/**
 * {@link decodeSie} for a file that arrives in pieces, so it is never held whole (#4189): the same
 * text, in order, and the same refusal, made before the first piece is handed on.
 */
export async function* decodeSieStream(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  // The pieces are the network's, so the header can be spread over several.
  let head: Uint8Array | null = new Uint8Array(0);
  for await (const chunk of chunks) {
    if (head === null) {
      yield* decodePc8(chunk);
      continue;
    }
    const joined: Uint8Array = new Uint8Array(head.length + chunk.length);
    joined.set(head);
    joined.set(chunk, head.length);
    head = joined;
    if (head.length < HEADER_BYTES) continue;
    requirePc8(head);
    yield* decodePc8(head);
    head = null;
  }
  if (head !== null) {
    requirePc8(head);
    yield* decodePc8(head);
  }
}

/** A line longer than this is not taken for one of the stamp records, so nothing longer can be left out. */
export const SIE_STAMP_MAX_CHARS = 256;

/** The records that move with the export alone: `#GEN` states its day, `#KSUMMA` is a checksum that covers `#GEN`. */
const STAMP_LABELS = ['#GEN', '#KSUMMA'];
const STAMP_LINE = /\n#(?:GEN|KSUMMA)[ \t\r\n]/;

/**
 * A SIE text without its `#GEN` and `#KSUMMA` records, for telling whether the books have changed:
 * with them in, unchanged books read as changed every new day. Only for hashing: what is landed or
 * parsed is the file as it came.
 *
 * Takes the text in pieces, cut anywhere; `push` and then `end` answer what is left of it, in order.
 * A record is a line that starts with the label, and its line break stays. Only the unfinished line
 * that may be one is ever held back, at most {@link SIE_STAMP_MAX_CHARS} of it.
 */
export function sieWithoutExportStamp(): { push(text: string): string; end(): string } {
  let held = '';
  let atLineStart = true;
  return {
    push(text) {
      let buf = held + text;
      held = '';
      let out = '';
      for (;;) {
        // A newline in front of a buffer that starts a line, so one pattern finds every line start.
        const lines = atLineStart ? `\n${buf}` : buf;
        const found = lines.search(STAMP_LINE);
        if (found === -1) {
          // Hold back a last line that so far only spells a label, or the start of one.
          const last = lines.lastIndexOf('\n');
          const tail = last === -1 ? null : lines.slice(last + 1);
          atLineStart = tail !== null && STAMP_LABELS.some((label) => label.startsWith(tail));
          if (atLineStart) held = tail!;
          return out + buf.slice(0, buf.length - held.length);
        }
        const start = found + 1 - (lines.length - buf.length);
        const length = buf.slice(start, start + SIE_STAMP_MAX_CHARS + 1).search(/[\r\n]/);
        if (length === -1 && buf.length - start <= SIE_STAMP_MAX_CHARS) {
          held = buf.slice(start);
          atLineStart = true;
          return out + buf.slice(0, start);
        }
        // Too long to be the record: its `#` is handed on, which leaves a line that matches nothing.
        out += buf.slice(0, length === -1 ? start + 1 : start);
        buf = buf.slice(length === -1 ? start + 1 : start + length);
        atLineStart = false;
      }
    },
    // The closing `#KSUMMA` is a file's last record, and may come without a line break.
    end: () => (/^#(?:GEN|KSUMMA)(?:[ \t]|$)/.test(held) ? '' : held),
  };
}

/** A parsed `#KONTO` — the chart of accounts. */
export interface SieAccount {
  number: string;
  name: string;
}

/** A parsed `#DIM` — a dimension. Dimension `1` is kostnadsställe (cost centre). */
export interface SieDimension {
  number: string;
  name: string;
}

/** A parsed `#OBJEKT` — one value within a dimension, e.g. a specific property. */
export interface SieObject {
  dimension: string;
  code: string;
  name: string;
}

/** One `#TRANS` row inside a voucher. */
export interface SieTransaction {
  account: string;
  /**
   * The object list, as `dimension → object code`.
   *
   * `{"1" "2001"}` becomes `{ '1': '2001' }`. Dimension 1 is the cost centre, which
   * is what lets a caller break a ledger down per property/unit with no extra API
   * call and no per-object filtering in the request.
   */
  objects: Record<string, string>;
  /** Debit-positive, as SIE defines it. See {@link SieLedger} on the sign convention. */
  amount: string;
  /** `YYYY-MM-DD` when the row carries its own date; otherwise the voucher's. */
  date: string;
  text: string;
  quantity: string | null;
}

/** One `#VER` — a voucher and its rows. */
export interface SieVoucher {
  series: string;
  number: string;
  /** `YYYY-MM-DD`, normalized from SIE's `YYYYMMDD`. */
  date: string;
  text: string;
  transactions: SieTransaction[];
}

/**
 * A whole SIE4 file, parsed.
 *
 * ## The sign convention, stated once
 *
 * SIE amounts are **debit-positive**. A cost account therefore carries a positive
 * amount for a cost, and a revenue account (a credit) carries a *negative* one. That
 * is correct double-entry and it is not what a report wants to show, so a consumer
 * normalizes with a per-account sign when it maps to its own vocabulary. This parser
 * does not normalize: inventing a sign here would put business meaning in a format
 * reader, and the mapping is the vertical's to own.
 */
export interface SieLedger {
  company: string;
  organizationNumber: string;
  /** From `#VALUTA`; `'SEK'` when the file names none, which is the Fortnox default. */
  currency: string;
  /** From `#RAR 0 …` — the year this file covers, when it says. */
  range: { from: string; to: string } | null;
  accounts: SieAccount[];
  dimensions: SieDimension[];
  objects: SieObject[];
  vouchers: SieVoucher[];
}

/**
 * Split one SIE line into fields, honouring quoting and object lists.
 *
 * Three things make this more than `line.split(' ')`, and all three appear in real
 * Fortnox output:
 *
 * 1. **Quoted fields** hold spaces — `"Hyra juni"` is one field, and an account name
 *    is almost always quoted.
 * 2. **Backslash escapes** inside quotes — `\"` and `\\` — so a name containing a
 *    quote does not end the field early.
 * 3. **Object lists** are brace-delimited and hold their own quoted fields, so
 *    `{"1" "2001"}` must survive as ONE field for the caller to unpack.
 */
export function splitSieLine(line: string): string[] {
  const fields: string[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }
    if (ch === '{') {
      // Brace-delimited object list, kept whole (quotes inside are not terminators).
      let depth = 0;
      let start = i;
      let inQuote = false;
      while (i < line.length) {
        const c = line[i]!;
        if (inQuote) {
          if (c === '\\') i += 1;
          else if (c === '"') inQuote = false;
        } else if (c === '"') inQuote = true;
        else if (c === '{') depth += 1;
        else if (c === '}') {
          depth -= 1;
          if (depth === 0) {
            i += 1;
            break;
          }
        }
        i += 1;
      }
      fields.push(line.slice(start, i));
      continue;
    }
    if (ch === '"') {
      // Cut whole, never `out += character`: as in `decodeSie`, that held about 20 bytes a character
      // for every text of the year (#4189). Only an escape starts a new piece.
      let out = '';
      i += 1;
      let from = i;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === '\\' && i + 1 < line.length) {
          out += line.slice(from, i);
          from = i + 1;
          i += 2;
        } else i += 1;
      }
      fields.push(out + line.slice(from, i));
      i += 1;
      continue;
    }
    let start = i;
    while (i < line.length && line[i] !== ' ' && line[i] !== '\t') i += 1;
    fields.push(line.slice(start, i));
  }
  return fields;
}

/** Unpack `{"1" "2001" "6" "A"}` into `{ '1': '2001', '6': 'A' }`. Empty `{}` → `{}`. */
function parseObjectList(field: string | undefined): Record<string, string> {
  if (field === undefined || !field.startsWith('{')) return {};
  const inner = field.slice(1, field.endsWith('}') ? -1 : undefined);
  const parts = splitSieLine(inner);
  const objects: Record<string, string> = {};
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const dim = parts[i]!;
    const code = parts[i + 1]!;
    if (dim !== '' && code !== '') objects[dim] = code;
  }
  return objects;
}

/** `YYYYMMDD` → `YYYY-MM-DD`. Anything else is passed through unchanged. */
export function sieDate(raw: string | undefined): string {
  if (raw === undefined) return '';
  const digits = raw.trim();
  if (!/^\d{8}$/.test(digits)) return digits;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

/**
 * Normalize a SIE amount to the exact decimal string the platform's money helpers
 * take.
 *
 * SIE writes amounts with a `.` decimal separator and no thousands grouping, but
 * real files carry `-50000`, `-50000.00` and `1 234.50` alike, and a stray
 * non-breaking space has been seen in exported names. Everything is normalized to a
 * plain signed decimal string — never a float, per the platform's money rule, because
 * `parseFloat` on a ledger is how a rounding error becomes an accounting discrepancy.
 */
export function sieAmount(raw: string | undefined): string {
  if (raw === undefined) return '0';
  const cleaned = raw.replace(/[\s\u00a0]/g, '').replace(',', '.');
  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(cleaned);
  // At least one digit SOMEWHERE, or this is not a number. `.`, `+.` and `-` all
  // matched the old pattern and were returned verbatim; `.` then reached `moneyOf`
  // downstream, whose `moneyAmount` regex rejects it \u2014 so one malformed field killed
  // the whole year's sync rather than costing a single row.
  if (!m || `${m[2] ?? ''}${m[3] ?? ''}` === '') return '0';
  const sign = m[1] === '-' ? '-' : '';
  // A LEADING DIGIT, always. `moneyAmount` is `/^-?\d+(\.\d{1,6})?$/`, so `.5` is
  // invalid there however reasonable it looks here.
  const int = m[2] === '' || m[2] === undefined ? '0' : m[2];
  const frac = m[3] ?? '';
  // A trailing `.` (`12.`) is dropped rather than kept: it is also invalid downstream,
  // and it carries no information.
  return frac === '' ? `${sign}${int}` : `${sign}${int}.${frac}`;
}

/** What a SIE4 document says beside its vouchers. */
export type SieHeader = Omit<SieLedger, 'vouchers'>;

/**
 * Parse a SIE4 document whole. A year of vouchers is many times its file once parsed, so a caller
 * with a memory limit reads with {@link readSie4} instead.
 */
export function parseSie4(text: string): SieLedger {
  const vouchers: SieVoucher[] = [];
  return { ...readSie4(text, (voucher) => vouchers.push(voucher)), vouchers };
}

/**
 * Read a SIE4 document line by line, handing each voucher to `onVoucher` as it ends and keeping none
 * (#4189). Without `onVoucher` the vouchers are stepped over unread.
 *
 * Tolerant by design: an unknown post is skipped, a malformed `#TRANS` outside a
 * voucher is ignored rather than fatal, and a voucher block that never closes still
 * yields the rows it had. A ledger reader that refuses a whole year over one odd line
 * is worse than one that reports what it could read — the caller can see the totals
 * and the account coverage, which is where a real problem shows up anyway.
 */
export function readSie4(text: string, onVoucher?: (voucher: SieVoucher) => void): SieHeader {
  const reader = sieReader(onVoucher);
  reader.push(text);
  return reader.end();
}

/** {@link readSie4} for a document that arrives in pieces, cut anywhere: push them in order, then end. */
export function sieReader(onVoucher?: (voucher: SieVoucher) => void): { push(text: string): void; end(): SieHeader } {
  const ledger: SieHeader = {
    company: '',
    organizationNumber: '',
    currency: 'SEK',
    range: null,
    accounts: [],
    dimensions: [],
    objects: [],
  };

  let current: SieVoucher | null = null;
  const endVoucher = () => {
    if (current !== null) onVoucher?.(current);
    current = null;
  };

  const readLine = (raw: string): void => {
    const line = raw.trim();

    if (line === '}') {
      endVoucher();
      return;
    }
    if (!line.startsWith('#')) return;
    if (onVoucher === undefined && (line.startsWith('#VER') || line.startsWith('#TRANS'))) return;

    const fields = splitSieLine(line);
    const post = fields[0];

    switch (post) {
      case '#FNAMN':
        ledger.company = fields[1] ?? '';
        break;
      case '#ORGNR':
        ledger.organizationNumber = fields[1] ?? '';
        break;
      case '#VALUTA':
        if (fields[1]) ledger.currency = fields[1];
        break;
      case '#RAR':
        // `#RAR 0 <from> <to>` — year 0 is the file's own year; -1 is the previous
        // one, which Fortnox includes for comparison and which we do not want.
        if (fields[1] === '0') {
          ledger.range = { from: sieDate(fields[2]), to: sieDate(fields[3]) };
        }
        break;
      case '#KONTO':
        if (fields[1]) ledger.accounts.push({ number: fields[1], name: fields[2] ?? '' });
        break;
      case '#DIM':
        if (fields[1]) ledger.dimensions.push({ number: fields[1], name: fields[2] ?? '' });
        break;
      case '#OBJEKT':
        if (fields[1] && fields[2]) {
          ledger.objects.push({ dimension: fields[1], code: fields[2], name: fields[3] ?? '' });
        }
        break;
      case '#VER': {
        // `#VER <serie> <nr> <datum> [text] [regdatum] [sign]`
        endVoucher();
        current = {
          series: fields[1] ?? '',
          number: fields[2] ?? '',
          date: sieDate(fields[3]),
          text: fields[4] ?? '',
          transactions: [],
        };
        break;
      }
      case '#TRANS': {
        // `#TRANS <konto> <objektlista> <belopp> [transdat] [transtext] [kvantitet] [sign]`
        // Only inside a voucher block: a `#TRANS` with no `#VER` above it has nothing
        // to attach to, and silently inventing a voucher for it would fabricate data.
        if (current === null) break;
        current.transactions.push({
          account: fields[1] ?? '',
          objects: parseObjectList(fields[2]),
          amount: sieAmount(fields[3]),
          date: fields[4] ? sieDate(fields[4]) : current.date,
          text: fields[5] ?? '',
          quantity: fields[6] ? sieAmount(fields[6]) : null,
        });
        break;
      }
      // `#BTRANS` (removed) and `#RTRANS` (corrected) describe edits to a row that
      // `#TRANS` already states in its final form. Counting them double-counts the
      // correction, so both are skipped exactly like the balance posts.
      default:
        break;
    }
  };

  /** The line the last piece stopped in the middle of. */
  let rest = '';
  return {
    push(text) {
      let at = 0;
      for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', at)) {
        readLine(rest + text.slice(at, end));
        rest = '';
        at = end + 1;
      }
      rest += text.slice(at);
    },
    end() {
      readLine(rest);
      rest = '';
      endVoucher();
      return ledger;
    },
  };
}
