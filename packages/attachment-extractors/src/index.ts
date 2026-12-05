/**
 * `@substrat-run/attachment-extractors` — the parsers behind the kernel's attachment
 * extractor seam (#1575, K-43).
 *
 * **The kernel indexes attachment text; it does not parse file formats** (K-43). It owns the
 * text table, its index, the job, the outcome states, the output cap and the gated search,
 * and defines one seam, `AttachmentExtractor`. Everything that reads a file FORMAT lives
 * here, and the kernel and the adapters never import this package (`lint:deps` refuses it):
 * whoever constructs the host passes `defaultAttachmentExtractors()` in, or a list of its
 * own. Untrusted-input parsing belongs at the edge, not beside the permission checker.
 *
 * Best-effort by content type, and explicit about what it does not do:
 *
 * - **text** (`text/*` other than HTML): decoded as the declared charset, UTF-8 otherwise.
 * - **html** (`text/html`, `application/xhtml+xml`): tags stripped, each construct ended where
 *   the HTML tokenizer ends it; comments, `script`, `style`, the other raw-text elements a
 *   browser does not render, and `template` content, dropped — an unclosed one through to the
 *   end; entities decoded. **Its contract: it never indexes text the HTML parser keeps out of
 *   the rendered document**, and it may under-index what it does not model — inline SVG and
 *   MathML, `select`, a honoured frameset — indexing nothing inside them, and nothing after one
 *   whose end it cannot be sure of (`htmlText` lists the rules). It does not evaluate the
 *   `hidden` attribute, CSS or interactive state, so text those hide is indexed.
 * - **docx / xlsx / pptx**: an OOXML file is a zip of XML parts, so this reads the zip's
 *   central directory, inflates only the parts that carry text, and keeps the text of
 *   their `t` elements. The inflate is the web-standard `DecompressionStream('deflate-raw')`,
 *   present in Node and workerd alike, so the whole format costs no dependency.
 * - **pdf**: the text layer its pages draw, read by `pdf.ts` — a parser written for hostile
 *   input, whose bounds that file lists. Encrypted files are refused with that reason.
 * - **No OCR.** A scanned page has no text layer, so it extracts to nothing, which the kernel
 *   records `empty`; a host given no extractor for a type records `unsupported` with that
 *   reason — legible outcomes both, never "indexed, no match".
 *
 * ## The bounds this package owns, and why
 *
 * The bounds that protect the PROCESS doing the parsing live here (K-43); the one that
 * protects the scope — the output cap — is the kernel's, enforced on whatever comes back.
 *
 * - `maxInputBytes` is declared on each extractor, so the kernel can refuse an oversized
 *   file on its RECORDED size before fetching a byte; each extractor checks it again.
 * - `maxInflatedBytes` is the decompression-bomb cap: a counter on the bytes the inflater
 *   actually produces, across every part (or every PDF stream) of one file. An entry's declared size is checked first as
 *   a cheap refusal, and never trusted, because a bomb is exactly a file that lies about it.
 *
 * A file that is not what it says, or breaks a bound, is answered `{ failed }` with a
 * content-free reason — never a throw, and never a quote of the file: the reason lands in
 * the scope, and the content it would quote is what the read gate protects.
 *
 * ## CPU, bounded by construction — and stoppable
 *
 * Every parser here is a LINEAR scan (no regular expression that can rescan from each
 * opener), over an input with a fixed cap, so the worst case is a property of the code rather
 * than of the file. Per format, at the default bounds:
 *
 * - **text**: a decode of at most 4 × the kernel's output cap (2 MiB).
 * - **html**: a decode of at most 16 × the output cap (8 MiB), one forward scan of it, one
 *   entity pass over what survives.
 * - **docx / xlsx / pptx**: the central directory (at most 20 000 entries), inflate and decode
 *   of at most `maxInflatedBytes` (16 MiB) in total, and one forward scan of each inflated
 *   part; parts stop being read once the text collected is twice the output cap.
 *
 * Each extractor honours the kernel's time budget cooperatively (`Pace`): it checks the
 * `signal`, and yields a turn of the event loop so the kernel's timer can fire, between zip
 * entries and at least every `EXTRACTION_STRIDE` (the kernel's, 256 Ki) units of work. That
 * holds for every pass over the content — decoding, inflating, the zip directory, the entity
 * pass, and each search for a construct's end, a native `indexOf` included, which is cut to
 * the window left before the next check. An aborted extraction answers
 * `{ failed: 'the extraction was aborted' }` within one stride. The steps between two checks
 * that are NOT cut to a stride are copies (joining the text collected) and the name tests
 * over the zip directory, at most 20 000 names of at most 255 bytes each.
 */
import type { AttachmentExtractor, AttachmentExtractorInput, AttachmentExtractorResult, ExtractionSignal } from '@substrat-run/kernel';
import {
  COLLECT_FACTOR,
  ExtractionAborted,
  ExtractionBoundExceeded,
  MalformedInput,
  Pace,
  TextDecoder,
  checkpoint,
  inflateChunks,
  type Decoder,
  type InflateBudget,
} from './shared.js';
import { pdfExtract } from './pdf.js';
import { delimitedSheet, workbook, type Spreadsheet } from './tabular.js';

export { SPREADSHEET_LIMITS, type Spreadsheet, type SpreadsheetSheet } from './tabular.js';
export { MalformedInput, ExtractionBoundExceeded, ExtractionAborted } from './shared.js';

export { PDF_OBJECTS_MAX, PDF_STREAM_MAX, PDF_XREF_SECTIONS, pdfTables } from './pdf.js';

/** The bounds that protect the parsing process (K-43). */
export interface ExtractorBounds {
  /** Largest file an extractor will read, declared to the kernel and checked again here. */
  readonly maxInputBytes: number;
  /** Bytes the inflater may produce across every part of one file (the zip-bomb cap). */
  readonly maxInflatedBytes: number;
}

/**
 * The defaults. 16 MiB of inflated XML is far more than the text of any ordinary office
 * document, and small enough that decoding it fits a Worker's memory.
 */
export const DEFAULT_EXTRACTOR_BOUNDS: ExtractorBounds = {
  maxInputBytes: 32 * 1024 * 1024,
  maxInflatedBytes: 16 * 1024 * 1024,
};

/**
 * Read an uploaded CSV/TSV/XLSX for a host's import or diff tool. Unlike the search
 * extractor this retains coordinates and numeric values. Limits REFUSE the file,
 * never silently truncate an import. Dates/numbers retain their stored spelling;
 * formulas are never evaluated and `formulaCells` warns about cached results.
 */
export async function readSpreadsheet(input: {
  body: Uint8Array;
  filename: string;
  contentType: string;
  signal?: ExtractionSignal;
  /** Defaults to comma (CSV) or tab (TSV); semicolon is explicit for regional CSV. */
  delimiter?: ',' | ';' | '\t';
}): Promise<Spreadsheet> {
  if (input.body.byteLength > 10 * 1024 * 1024) throw new ExtractionBoundExceeded('the spreadsheet exceeds 10 MiB');
  const pace = new Pace(input.signal ?? { aborted: false });
  if (acceptsBy((type) => type === XLSX, ['xlsx'])(input.contentType, input.filename)) {
    const entries = await zipEntries(input.body, pace);
    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    if (byName.size !== entries.length) throw new MalformedInput('duplicate workbook archive parts');
    const budget: InflateBudget = { remaining: DEFAULT_EXTRACTOR_BOUNDS.maxInflatedBytes };
    return workbook(async (name) => {
      const entry = byName.get(name);
      if (!entry) {
        if (name === 'xl/sharedStrings.xml') return '';
        throw new MalformedInput('missing workbook archive part');
      }
      return readEntryText(input.body, entry, budget, pace, true);
    }, pace, (text) => decodeXmlEntities(text, pace));
  }
  const { type, charset } = parseContentType(input.contentType);
  const tsv = acceptsBy((t) => t === 'text/tab-separated-values', ['tsv'])(type, input.filename);
  const csv = acceptsBy((t) => t === 'text/csv' || t === 'application/csv', ['csv'])(type, input.filename);
  if (!tsv && !csv) throw new MalformedInput('expected a CSV, TSV or XLSX spreadsheet');
  return delimitedSheet(await decodeText(input.body, charset, pace, true), input.delimiter ?? (tsv ? '\t' : ','), pace);
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

/** `text/plain; charset=UTF-8` → `{ type: 'text/plain', charset: 'utf-8' }`. */
function parseContentType(contentType: string): { type: string; charset: string | null } {
  const [head, ...params] = contentType.split(';');
  let charset: string | null = null;
  for (const p of params) {
    const [k, v] = p.split('=');
    if (k?.trim().toLowerCase() === 'charset' && v) charset = v.trim().replace(/^"|"$/g, '').toLowerCase();
  }
  return { type: (head ?? '').trim().toLowerCase(), charset };
}

/**
 * Whether a file is this format: the declared type decides. The file name is consulted only
 * when the type says nothing (`application/octet-stream`, or absent), because a client that
 * knew better would have said so — and a name contradicting a specific type is not evidence
 * worth more than the type.
 */
function acceptsBy(types: (type: string) => boolean, extensions: readonly string[]) {
  return (contentType: string, filename: string): boolean => {
    const { type } = parseContentType(contentType);
    if (types(type)) return true;
    if (type !== '' && type !== 'application/octet-stream') return false;
    const dot = filename.lastIndexOf('.');
    const ext = dot < 0 ? '' : filename.slice(dot + 1).toLowerCase();
    return ext !== '' && extensions.includes(ext);
  };
}

/** Strict import decoding turns invalid bytes (including a truncated flush) into an input refusal. */
function textDecoder(label: string, strict: boolean): Decoder {
  const decoder = new TextDecoder(label, { fatal: strict });
  if (!strict) return decoder;
  return {
    decode(input, options) {
      try {
        return decoder.decode(input, options);
      } catch (error) {
        if (error instanceof TypeError) throw new MalformedInput('spreadsheet text is not valid in its encoding');
        throw error;
      }
    },
  };
}

/** Decode bytes as text: a UTF-16 BOM wins, then a declared charset, then UTF-8. */
async function decodeText(bytes: Uint8Array, charset: string | null, pace: Pace, strict = false): Promise<string> {
  let label = charset ?? 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) label = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) label = 'utf-16be';
  let decoder: Decoder;
  try {
    decoder = textDecoder(label, strict);
  } catch {
    if (strict) throw new MalformedInput('unsupported spreadsheet text encoding');
    // An unknown label is the client's typo, not a reason to index nothing.
    decoder = new TextDecoder('utf-8');
  }
  const out: string[] = [];
  await pace.decode(decoder, bytes, out);
  out.push(decoder.decode());
  return out.join('');
}

// -- HTML ----------------------------------------------------------------------------

/** The five entities XML itself defines — all an OOXML part may use by name. */
const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** The Latin-1 named entities, plus the XML five. Enough for prose in western languages. */
const NAMED_ENTITIES: Record<string, string> = (() => {
  const latin1 =
    'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn ' +
    'sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave ' +
    'Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ' +
    'ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN ' +
    'szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute ' +
    'icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml ' +
    'yacute thorn yuml';
  const map: Record<string, string> = { ...XML_ENTITIES };
  latin1.split(' ').forEach((name, i) => {
    map[name] = String.fromCharCode(0xa0 + i);
  });
  // A few typographic ones that turn up in pasted prose.
  Object.assign(map, {
    ndash: '–',
    mdash: '—',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    hellip: '…',
    euro: '€',
    bull: '•',
  });
  return map;
})();

/**
 * How far before a window's edge the entity pass looks for an `&` to end the window at, so a
 * reference is not cut in two. Every named reference and `&#x10FFFF;` is shorter; a longer one
 * (only leading zeros make one) that straddles an edge is left as written.
 */
const ENTITY_SPAN = 32;

/** Import XML is strict; HTML/search decoding below deliberately remains tolerant. */
async function decodeXmlEntities(text: string, pace: Pace): Promise<string> {
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const amp = await pace.find(text, '&', at);
    if (amp < 0) { out.push(text.slice(at)); break; }
    out.push(text.slice(at, amp));
    if (text[amp + 1] !== '#') {
      // The five predefined XML names are at most four characters long.
      const match = /^(amp|lt|gt|quot|apos);/.exec(text.slice(amp + 1, amp + 7));
      if (!match) throw new MalformedInput('unknown or malformed XML entity reference');
      out.push(XML_ENTITIES[match[1]!]!);
      at = amp + 1 + match[0].length;
      continue;
    }
    const hex = text[amp + 2] === 'x';
    const start = amp + (hex ? 3 : 2);
    let code = 0;
    let digits = 0;
    const end = await pace.scan(text, start, (c) => {
      if (c === 59) return true;
      const digit = c >= 48 && c <= 57 ? c - 48
        : hex && c >= 65 && c <= 70 ? c - 55
        : hex && c >= 97 && c <= 102 ? c - 87 : -1;
      if (digit < 0) throw new MalformedInput('malformed XML character reference');
      code = code * (hex ? 16 : 10) + digit;
      if (code > 0x10ffff) throw new MalformedInput('invalid XML character reference');
      digits++;
      return false;
    });
    if (end < 0 || !digits || !(code === 9 || code === 10 || code === 13
      || code >= 0x20 && code <= 0xd7ff || code >= 0xe000 && code <= 0xfffd || code >= 0x10000)) {
      throw new MalformedInput('invalid XML character reference');
    }
    out.push(String.fromCodePoint(code));
    at = end + 1;
  }
  return out.join('');
}

/**
 * `&amp;` `&#228;` `&#xE4;` → characters, a window at a time. An unknown name is left as
 * written. The pattern is linear — each `&` is tried once against the run that follows it.
 */
async function decodeEntities(text: string, named: Record<string, string>, pace: Pace): Promise<string> {
  const out: string[] = [];
  for (let at = 0; at < text.length; ) {
    await pace.turn();
    // At least two spans, however little room is left: a window that began at an `&` and was
    // shorter than its reference would cut it with no `&` behind the cut to back off to.
    let end = Math.min(text.length, at + Math.max(pace.room, 2 * ENTITY_SPAN));
    if (end < text.length) {
      const edge = end - ENTITY_SPAN;
      const amp = text.slice(edge, end).lastIndexOf('&');
      if (amp >= 0) end = edge + amp;
    }
    out.push(
      text.slice(at, end).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g, (whole, ref: string) => {
        if (ref[0] === '#') {
          const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
          return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
        }
        return named[ref] ?? whole;
      }),
    );
    pace.charge(end - at);
    at = end;
  }
  return out.join('');
}

/** Elements whose start or end reads as a line break when the tags are stripped. */
const HTML_BLOCK = new Set([
  'p', 'div', 'br', 'li', 'ul', 'ol', 'tr', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'section', 'article', 'header', 'footer', 'blockquote', 'pre', 'hr', 'title', 'dt', 'dd',
]);
/** Table cells: their boundary reads as a space, so neighbouring cells do not run together. */
const HTML_CELL = new Set(['td', 'th']);
/**
 * Raw-text elements a reader never sees: the tokenizer reads their content as text up to
 * their own end tag, and a browser does not render it. (`noscript` is raw text when scripting
 * is on, as it is in every browser a page is opened in.) `script` is raw text too, with
 * escape rules of its own — `scriptEnd`.
 */
const HTML_HIDDEN_RAW = new Set(['style', 'noscript', 'iframe', 'noembed', 'noframes']);
/**
 * Elements whose content the tokenizer also reads as TEXT up to their own end tag, but a
 * browser SHOWS: `title` and `textarea` are RCDATA (entities decoded), `xmp` is RAWTEXT (shown
 * as written). Markup inside them is text, so a `</template>` there closes nothing — and
 * inside a template, their content is as hidden as the rest of it. (`plaintext` is the last
 * of the kind: everything after it is text, to the end of the file.)
 */
const HTML_SHOWN_RCDATA = new Set(['title', 'textarea']);
const HTML_SHOWN_RAWTEXT = new Set(['xmp']);

/** The longest element name this scanner acts on (`blockquote`); a longer one is just a tag. */
const HTML_NAME_MAX = 10;

const isAsciiAlpha = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
/** The tokenizer's whitespace (tab, LF, FF, CR, space). */
const isHtmlSpace = (c: number): boolean => c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
/** What ends a tag name, for the tokenizer: whitespace, `/` or `>` — nothing else. */
const endsTagName = (c: number): boolean => isHtmlSpace(c) || c === 47 || c === 62;

/**
 * Whether the tag name `name` (lower case) is spelled at `at` and ENDS there — ASCII case
 * folded, then whitespace, `/` or `>` — which is the tokenizer's test for an end tag that
 * closes a raw-text element. `</scripture>` and `</script-x>` spell `script` and close
 * nothing; `</SCRIPT >` closes it. A name running into the end of the file closes nothing.
 */
function namedAt(s: string, at: number, name: string): boolean {
  if (at + name.length >= s.length) return false;
  for (let j = 0; j < name.length; j += 1) {
    // `| 0x20` folds A–Z onto a–z, and maps nothing else onto a lower-case letter.
    if ((s.charCodeAt(at + j) | 0x20) !== name.charCodeAt(j)) return false;
  }
  return endsTagName(s.charCodeAt(at + name.length));
}

/** The tag name at `at`, ASCII lower-cased — or '' when it is longer than any name acted on. */
function shortTagName(s: string, at: number): string {
  let k = at;
  while (k < s.length && k - at <= HTML_NAME_MAX && !endsTagName(s.charCodeAt(k))) k += 1;
  if (k - at > HTML_NAME_MAX) return '';
  return s.slice(at, k).replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

// The tokenizer's states inside a tag, as far as finding its end needs them: its self-closing
// and after-quoted-value states end a tag and begin an attribute exactly as "before attribute
// name" does, so they share its number.
const TAG_NAME = 0;
const BEFORE_ATTR = 1;
const ATTR_NAME = 2;
const AFTER_ATTR = 3;
const BEFORE_VALUE = 4;
const UNQUOTED = 5;
const QUOTED = 6;

/**
 * The `>` that ends the tag whose name starts at `from`, or -1 — by the HTML tokenizer's own
 * states, so a `>` inside a quoted attribute value ends nothing (`<a title="x > y">`), while
 * a quote that opens no value (`<a "x>`) is just a character.
 *
 * `flags.selfClosing` says whether the tokenizer set the tag's self-closing flag: a `/` met
 * outside a value, right before the `>`. `<svg/>` sets it; `<svg a=b/>` does not, because that
 * `/` is part of the unquoted value — a difference that decides whether foreign content opened.
 */
function htmlTagEnd(s: string, from: number, pace: Pace, flags?: { selfClosing: boolean }): Promise<number> {
  let state = TAG_NAME;
  let quote = 0;
  let slash = false;
  return pace.scan(s, from, (c) => {
    if (state === QUOTED) {
      slash = false;
      if (c === quote) state = BEFORE_ATTR;
      return false;
    }
    if (c === 62) {
      if (flags) flags.selfClosing = slash;
      return true;
    }
    const space = isHtmlSpace(c);
    // The tokenizer's self-closing start tag state is entered by a `/` outside a value.
    slash = c === 47 && state !== BEFORE_VALUE && state !== UNQUOTED;
    switch (state) {
      case TAG_NAME:
        if (space || c === 47) state = BEFORE_ATTR;
        break;
      case BEFORE_ATTR:
        if (!space && c !== 47) state = ATTR_NAME; // an `=` here starts a NAME, not a value
        break;
      case ATTR_NAME:
        if (space) state = AFTER_ATTR;
        else if (c === 47) state = BEFORE_ATTR;
        else if (c === 61) state = BEFORE_VALUE;
        break;
      case AFTER_ATTR:
        if (c === 47) state = BEFORE_ATTR;
        else if (c === 61) state = BEFORE_VALUE;
        else if (!space) state = ATTR_NAME;
        break;
      case BEFORE_VALUE:
        if (c === 34 || c === 39) {
          state = QUOTED;
          quote = c;
        } else if (!space) state = UNQUOTED;
        break;
      case UNQUOTED:
        if (space) state = BEFORE_ATTR;
        break;
    }
    return false;
  });
}

/**
 * The `>` that ends the comment opened at `lt`, or -1. As the tokenizer reads one: `-->` ends
 * it, so does `--!>`, and so do the abrupt `<!-->` and `<!--->` — which is why the search for
 * `-->` may overlap the opener's own dashes, and the one for `--!>` may not.
 *
 * A run of three or more dashes is crossed in one scan: every pair in it but the last is
 * followed by a dash, so only the last can end the comment. A search per dash cost a call, a
 * slice and an await per byte — ~3 s of CPU on a 16 MiB run.
 */
async function commentEnd(s: string, lt: number, pace: Pace): Promise<number> {
  for (let p = lt + 2; ; ) {
    let k = await pace.find(s, '--', p);
    if (k < 0) return -1;
    if (s.charCodeAt(k + 2) === 45) {
      const after = await pace.scan(s, k + 2, (c) => c !== 45);
      if (after < 0) return -1;
      k = after - 2;
    }
    if (s.charCodeAt(k + 2) === 62) return k + 2;
    if (k >= lt + 4 && s.charCodeAt(k + 2) === 33 && s.charCodeAt(k + 3) === 62) return k + 3;
    p = k + 1;
  }
}

/** Where the end tag closing a raw-text element's content starts (`</style …`), or -1. */
async function rawTextEnd(s: string, from: number, name: string, pace: Pace): Promise<number> {
  for (let k = from; ; ) {
    const lt = await pace.find(s, '</', k);
    if (lt < 0 || namedAt(s, lt + 2, name)) return lt;
    k = lt + 2;
  }
}

const closesScript = (s: string, lt: number): boolean => s.charCodeAt(lt + 1) === 47 && namedAt(s, lt + 2, 'script');

/**
 * Where the `</script` closing a script's content starts, or -1 — by the tokenizer's script
 * data states. Only a complete `</script` closes it; and after a `<!--` inside the script, a
 * `<script` there makes the next `</script` close only that, until `-->` (the "double escaped"
 * state, which a browser honours: `<script><!--<script></script>still script</script>`).
 */
async function scriptEnd(s: string, from: number, pace: Pace): Promise<number> {
  for (let k = from; ; ) {
    const lt = await pace.find(s, '<', k);
    if (lt < 0 || closesScript(s, lt)) return lt;
    if (!s.startsWith('<!--', lt)) {
      k = lt + 1;
      continue;
    }
    // Escaped (after `<!--`), and double escaped (after a `<script` in that) — back to plain
    // script data at the next `-->`.
    let double = false;
    let dashes = 2;
    let closer = -1;
    const back = await pace.scan(s, lt + 4, (c, j) => {
      if (c === 45) {
        dashes += 1;
        return false;
      }
      if (c === 62 && dashes >= 2) return true;
      dashes = 0;
      if (c !== 60) return false;
      if (double) {
        if (closesScript(s, j)) double = false;
      } else if (closesScript(s, j)) {
        closer = j;
        return true;
      } else if (namedAt(s, j + 1, 'script')) {
        double = true;
      }
      return false;
    });
    if (back < 0 || closer >= 0) return closer;
    k = back + 1;
  }
}

/**
 * Start tags at which a browser leaves foreign content wherever it is (`font` only with certain
 * attributes — here, conservatively, always). `</br>` and `</p>` do the same as end tags.
 */
const FOREIGN_BREAKOUT = new Set([
  'b', 'big', 'blockquote', 'body', 'br', 'center', 'code', 'dd', 'div', 'dl', 'dt', 'em', 'embed',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'hr', 'i', 'img', 'li', 'listing', 'menu', 'meta',
  'nobr', 'ol', 'p', 'pre', 'ruby', 's', 'small', 'span', 'strong', 'strike', 'sub', 'sup', 'table',
  'tt', 'u', 'ul', 'var', 'font',
]);
/**
 * Foreign elements inside which a start tag is parsed as HTML — SVG's HTML integration points
 * and MathML's text integration points, with `annotation-xml` counted whatever its encoding.
 */
const INTEGRATION_POINTS = new Set(['foreignobject', 'desc', 'title', 'mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml']);
/**
 * In a select, the start tags at which a browser leaves it early. After one, the scanner can no
 * longer be sure what a browser shows, so nothing more of the file is indexed. (Every other
 * start tag in a select — `svg`, `frameset`, `plaintext` included — a browser ignores.)
 */
const SELECT_LEAVES = new Set([
  'select', 'input', 'keygen', 'textarea', 'caption', 'table', 'tbody', 'tfoot', 'thead', 'tr', 'td', 'th',
]);
/**
 * Start tags a browser always clears the frameset-ok flag on: these by the "in body" rules, and
 * `template` by the "in head" rules, wherever it appears. (`input` clears it too unless its
 * `type` is `hidden` — `FramesetProof.tag` has the proof it accepts for that.)
 */
const CLEARS_FRAMESET_OK = new Set([
  'select', 'textarea', 'xmp', 'iframe', 'table', 'img', 'image', 'hr', 'li', 'dd', 'dt', 'pre',
  'listing', 'button', 'br', 'embed', 'wbr', 'area', 'keygen', 'applet', 'marquee', 'object',
  'template',
]);
/**
 * Start tags that, outside template content, leave a browser in the head: the head's own
 * elements, and `html`, `head` and `frameset`. Every other start tag starts the body.
 */
const HEAD_START_TAGS = new Set([
  'html', 'head', 'base', 'basefont', 'bgsound', 'link', 'meta', 'title', 'noscript', 'noframes',
  'style', 'script', 'template', 'frameset',
]);
/** How far into a run of text the scanner looks for a character that is surely not whitespace. */
const FRAMESET_PROOF_SPAN = 256;

/**
 * Whether a browser would ignore a `<frameset>` at this point. Two facts decide it, and each is
 * recorded only on PROOF, so that without both the frameset is taken to be honoured (and
 * nothing after it is indexed):
 *
 * - **the body has started.** Before it, the "after head" rules honour a frameset whatever came
 *   first — even text inside a template. Text that is surely not whitespace, a start tag other
 *   than the head's own, or `</body>`, `</html>`, `</br>` starts it — outside template content
 *   only, since inside one the "in template" rules hold and nothing starts the body.
 * - **the frameset-ok flag is cleared.** Only what the "in body" rules process clears it — and
 *   template content IS processed by them — plus a `<template>` start tag, which the "in head"
 *   rules clear it on: such text, a start tag in `CLEARS_FRAMESET_OK`, a type-less `<input>`,
 *   `</br>`, or `<body>` outside a template.
 *
 * What those rules never see proves neither: raw text, comments, a foreign region. (A select's
 * own content is fed in all the same: its start tag has proved both facts already.) Inside a
 * template a frameset is ignored outright.
 *
 * A third fact runs the other way. An honoured frameset DISCARDS the body — a `title` read in
 * the body, whose text clears nothing, goes with it — so the scanner must drop what it emitted
 * from the point the body MAY have started: `mayHaveBody`, set on anything that might start
 * it (any character not whitespace, `&` and NUL included, or a run too long to look through),
 * where `body` waits for proof.
 */
class FramesetProof {
  private body = false;
  private cleared = false;
  /** Whether the body may have started — over-approximated, for what an honoured frameset discards. */
  mayHaveBody = false;

  /** Whether a frameset met here — inside template content or not — is ignored. */
  ignores(inTemplate: boolean): boolean {
    return inTemplate || (this.body && this.cleared);
  }

  /** A run of text the HTML rules process as characters. */
  text(s: string, from: number, to: number, inTemplate: boolean): void {
    const end = Math.min(to, from + FRAMESET_PROOF_SPAN);
    if (!inTemplate && !this.mayHaveBody) {
      if (to > end) this.mayHaveBody = true;
      for (let k = from; k < end && !this.mayHaveBody; k += 1) {
        if (!isHtmlSpace(s.charCodeAt(k))) this.mayHaveBody = true;
      }
    }
    if (this.body && this.cleared) return;
    for (let k = from; k < end; k += 1) {
      const c = s.charCodeAt(k);
      if (isHtmlSpace(c)) continue;
      if (c === 0) {
        if (!inTemplate) this.body = true; // a NUL starts the body, and clears nothing
        continue;
      }
      // An `&` proves nothing: a character reference may decode to whitespace.
      if (c !== 38) this.character(inTemplate);
      return;
    }
  }

  /** A character surely not whitespace, processed by the HTML rules. */
  character(inTemplate: boolean): void {
    this.cleared = true;
    if (!inTemplate) this.startBody();
  }

  private startBody(): void {
    this.body = true;
    this.mayHaveBody = true;
  }

  /**
   * A start or end tag the HTML rules process (`name` lower-cased; '' for a long one), with
   * the text of its attributes when that is short.
   */
  tag(name: string, closing: boolean, inTemplate: boolean, attributes: string | null): void {
    if (closing) {
      // In template content every end tag but `</template>` is ignored.
      if (inTemplate) return;
      if (name === 'br') this.cleared = true; // read as a `<br>`
      if (name === 'br' || name === 'body' || name === 'html') this.startBody();
      return;
    }
    if (CLEARS_FRAMESET_OK.has(name) || (name === 'body' && !inTemplate)) this.cleared = true;
    // An `input` clears it unless `type` is `hidden`: proof is one that names no `type` at all.
    if (name === 'input' && attributes !== null && !/type/i.test(attributes)) this.cleared = true;
    if (!inTemplate && !HEAD_START_TAGS.has(name)) this.startBody();
  }
}
/** In a select inside a table, the end tags that close the select early. */
const SELECT_TABLE_ENDS = new Set(['caption', 'table', 'tbody', 'tfoot', 'thead', 'tr', 'td', 'th']);

/** The longest foreign element name followed; a longer one makes the region uncertain. */
const FOREIGN_NAME_MAX = 64;

/** A tag name in foreign content, ASCII lower-cased — '' when longer than any followed. */
function foreignName(s: string, at: number): string {
  let k = at;
  while (k < s.length && k - at <= FOREIGN_NAME_MAX && !endsTagName(s.charCodeAt(k))) k += 1;
  if (k - at > FOREIGN_NAME_MAX) return '';
  return s.slice(at, k).replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/**
 * Where a foreign-content region — an `<svg>` or `<math>` and everything in it — ends: the index
 * just past the `>` of the end tag that closes its root, or -1 when the scanner cannot be SURE
 * that is where a browser ends it. The caller indexes nothing in the region, and after a -1,
 * nothing more of the file.
 *
 * Inside foreign content a browser tokenizes differently — no raw text, real CDATA sections, no
 * template contents — and its tree builder can leave the region early (a breakout tag, an end
 * tag only HTML rules match) or late (an end tag ignored inside HTML content an integration point
 * holds). So the region is followed only while every token in it is one whose effect is certain:
 * text, comments, CDATA, foreign start tags (self-closing honoured), and end tags that close an
 * element open in the region. A breakout tag, a start tag inside an integration point, or an
 * end tag matching nothing open is the browser leaving the rules followed here — and -1.
 */
async function foreignEnd(s: string, from: number, root: string, pace: Pace): Promise<number> {
  const open = [root];
  const flags = { selfClosing: false };
  for (let i = from; ; ) {
    const lt = await pace.find(s, '<', i);
    if (lt < 0) return -1;
    const next = s.charCodeAt(lt + 1);
    if (next === 33 && s.startsWith('--', lt + 2)) {
      const end = await commentEnd(s, lt, pace);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (s.startsWith('<![CDATA[', lt)) {
      const end = await pace.find(s, ']]>', lt + 9); // a real CDATA section, in foreign content
      if (end < 0) return -1;
      i = end + 3;
      continue;
    }
    if (next === 33 || next === 63 || (next === 47 && !isAsciiAlpha(s.charCodeAt(lt + 2)))) {
      const end = await pace.find(s, '>', lt + 2);
      if (end < 0) return -1;
      i = end + 1;
      continue;
    }
    if (!isAsciiAlpha(next) && next !== 47) {
      i = lt + 1;
      continue;
    }
    const closing = next === 47;
    const nameAt = closing ? lt + 2 : lt + 1;
    const name = foreignName(s, nameAt);
    if (name === '') return -1;
    if (closing ? name === 'br' || name === 'p' : FOREIGN_BREAKOUT.has(name) || INTEGRATION_POINTS.has(open[open.length - 1]!)) {
      return -1;
    }
    flags.selfClosing = false;
    const gt = await htmlTagEnd(s, nameAt, pace, flags);
    if (gt < 0) return -1;
    i = gt + 1;
    if (!closing) {
      if (!flags.selfClosing) open.push(name);
      continue;
    }
    // An end tag pops to the nearest open element of its name; one that matches nothing open
    // falls through to the HTML rules, which this scanner does not follow from here.
    const at = open.lastIndexOf(name);
    if (at < 0) return -1;
    open.length = at;
    if (at === 0) return i;
  }
}

/**
 * Raw text (`xmp`, `plaintext`) is shown as written, so its `&` must survive the entity pass:
 * escaped here, a window at a time, and turned back into itself there.
 */
async function asWritten(text: string, pace: Pace): Promise<string> {
  const out: string[] = [];
  for (let at = 0; at < text.length; ) {
    await pace.turn();
    const end = Math.min(text.length, at + pace.room);
    out.push(text.slice(at, end).replaceAll('&', '&amp;'));
    pace.charge(end - at);
    at = end;
  }
  return out.join('');
}

/**
 * The text a reader of the page would see — in ONE linear pass.
 *
 * A scanner rather than regular expressions, deliberately. `<[^>]*>` and `<!--[\s\S]*?-->` look
 * linear and are not: on a file of `<` with no `>` after it, or of `<!--` with no `-->`, every
 * opener rescans to the end, and an 8 MiB page of them is quadratic work no time budget can
 * cut short in time. Here every index moves forward only, so the work is bounded by the
 * input — and every search in it is paced (`Pace`), so a pass this long checks the kernel's
 * signal as it goes, inside one long comment or tag as much as between short ones.
 *
 * Every construct ends where the HTML tokenizer ends it: a tag at a `>` outside a quoted
 * value, a comment at `-->` / `--!>` (or the abrupt `<!-->`), `script` by its escape rules,
 * and every element whose content the tokenizer reads as text — RAWTEXT, RCDATA, `plaintext` —
 * only at a COMPLETE end tag of its own name, nothing inside it acting as markup. Comments,
 * `script`, the hidden raw-text elements and everything inside `template` are dropped;
 * `title`, `textarea`, `xmp` and `plaintext` content is text, shown unless a template holds
 * it. Anything left UNCLOSED runs to the end of the file: a browser treats everything after
 * an unclosed `<script>` as script, and a page cut off mid-script (the prefix decode makes
 * that ordinary) must not have its source indexed as prose. So does a tag cut off before its
 * `>`. `test/html-oracle.test.ts` holds this against parse5, a browser-grade parser.
 *
 * **The contract: never index text the HTML parser keeps out of the rendered document's text
 * nodes; index less where unsure.** Some contexts change how a browser parses in ways this
 * scanner does not follow, and there it indexes NOTHING rather than guess:
 *
 * - **`select`** — the tree builder ignores almost every start tag inside one, so a `title` or
 *   `style` there switches nothing: only `script` and `template` change how it tokenizes. The
 *   scanner follows exactly that, indexes nothing, and stops at the `</select>` a browser
 *   would; a tag at which a browser leaves the select early (`input`, `textarea`, a table
 *   tag, a nested `select`, …) ends indexing for the rest of the file.
 * - **inline `svg` and `math`** — foreign content: no raw text, real CDATA, its own way out
 *   (`foreignEnd`). Nothing in the region is indexed, and if the scanner cannot be sure where a
 *   browser ends the region, nothing after it either.
 * - **`frameset`** — a honoured one leaves no body to show, so nothing after it is indexed. A
 *   browser ignores one only inside a template, or once the body has started AND its
 *   frameset-ok flag is cleared; the scanner reads on past one only with proof of that
 *   (`FramesetProof`).
 * - any of these opened inside a `select` — nothing more of the file.
 *
 * So those contexts may be under-indexed, and their text after them too; text the parser keeps
 * out of the rendered document is never indexed. The oracle holds both halves: over-indexing
 * fails anywhere, and under-indexing is allowed only from where parse5 opens such a context.
 *
 * The scanner follows the PARSER, not the renderer: it does not evaluate the `hidden`
 * attribute, CSS (inline or from a stylesheet it cannot see) or interactive state such as a
 * closed `<details>`, so text those hide is in the document's text nodes and is indexed. That
 * is never more than a searcher can read: attachment search is gated by the same read
 * permission as opening the file, which holds that text anyway.
 */
async function htmlText(html: string, pace: Pace): Promise<string> {
  const out: string[] = [];
  const n = html.length;
  // Open `template` elements: their content is parsed as usual and shown nowhere.
  let hidden = 0;
  // The template depth a `select` was opened at, or -1: nothing is indexed inside one.
  let selectAt = -1;
  const shown = () => hidden === 0 && selectAt < 0;
  const text = (from: number, to: number) => {
    if (shown() && to > from) out.push(html.slice(from, to));
  };
  const flags = { selfClosing: false };
  const frameset = new FramesetProof();
  // Where in `out` the body may have started: an honoured frameset discards everything from here.
  let bodyFrom = -1;
  const markBody = () => {
    if (bodyFrom < 0 && frameset.mayHaveBody) bodyFrom = out.length;
  };
  let i = 0;
  while (i < n) {
    const lt = await pace.find(html, '<', i);
    if (lt < 0) {
      text(i, n);
      break;
    }
    frameset.text(html, i, lt, hidden > 0);
    markBody();
    text(i, lt);
    const next = html.charCodeAt(lt + 1);
    if (next === 33 && html.startsWith('--', lt + 2)) {
      const end = await commentEnd(html, lt, pace);
      if (end < 0) break;
      out.push(' ');
      i = end + 1;
      continue;
    }
    if (next === 33 || next === 63 || (next === 47 && !isAsciiAlpha(html.charCodeAt(lt + 2)))) {
      // `<!DOCTYPE …>`, `<?…>`, `</ …>`: a bogus comment, to the first `>`.
      const end = await pace.find(html, '>', lt + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (!isAsciiAlpha(next) && next !== 47) {
      frameset.character(hidden > 0);
      markBody();
      text(lt, lt + 1); // `<` before anything else is text, as a browser reads it
      i = lt + 1;
      continue;
    }
    const closing = next === 47;
    const nameAt = closing ? lt + 2 : lt + 1;
    const name = shortTagName(html, nameAt);
    flags.selfClosing = false;
    const gt = await htmlTagEnd(html, nameAt, pace, flags);
    if (gt < 0) break;
    i = gt + 1;
    frameset.tag(name, closing, hidden > 0, gt - nameAt <= FRAMESET_PROOF_SPAN ? html.slice(nameAt, gt) : null);
    markBody();
    if (selectAt >= 0 && hidden === selectAt) {
      // In the select itself: every tag but these is ignored by a browser and switches nothing.
      if (closing && name === 'select') {
        selectAt = -1;
        continue;
      }
      if (closing && name === 'template') {
        // Closing the template the select sits in closes the select with it; with no template
        // open, a browser ignores it.
        if (hidden > 0) {
          hidden -= 1;
          selectAt = -1;
        }
        continue;
      }
      if (closing ? SELECT_TABLE_ENDS.has(name) : SELECT_LEAVES.has(name)) break;
      if (!closing && name === 'template') {
        hidden += 1; // a template's content is parsed by the HTML rules again
      } else if (!closing && name === 'script') {
        const close = await scriptEnd(html, i, pace);
        const end = close < 0 ? -1 : await htmlTagEnd(html, close + 2, pace);
        if (end < 0) break;
        i = end + 1;
      }
      continue;
    }
    if (name === 'select') {
      // One opened inside a select's template is a select within a select: unsure from here.
      if (!closing && selectAt >= 0) break;
      if (!closing) selectAt = hidden;
      continue;
    }
    if (name === 'template') {
      hidden = closing ? Math.max(0, hidden - 1) : hidden + 1;
      continue;
    }
    if (!closing && (name === 'svg' || name === 'math' || name === 'frameset')) {
      // Contexts the scanner does not model (see above): nothing inside is indexed — and where
      // it cannot be sure a browser has left one, nothing more of the file.
      if (selectAt >= 0) break;
      if (name === 'frameset') {
        if (frameset.ignores(hidden > 0)) continue; // a browser ignores it
        if (bodyFrom >= 0) out.length = bodyFrom; // honoured: the body goes, and what was read in it
        break;
      }
      if (flags.selfClosing) continue; // `<svg/>` opens and closes at once
      const end = await foreignEnd(html, i, name, pace);
      if (end < 0) break;
      i = end;
      continue;
    }
    if (!closing && name === 'plaintext') {
      // Everything after it is text, shown as written: there is no end tag to look for.
      if (shown()) out.push('\n', await asWritten(html.slice(i), pace));
      break;
    }
    const shownRcdata = HTML_SHOWN_RCDATA.has(name);
    const shownRaw = HTML_SHOWN_RAWTEXT.has(name);
    if (!closing && (name === 'script' || HTML_HIDDEN_RAW.has(name) || shownRcdata || shownRaw)) {
      // Read to the end tag as ONE unit: nothing inside — a `</template>`, a `<!--` — is markup.
      const close = name === 'script' ? await scriptEnd(html, i, pace) : await rawTextEnd(html, i, name, pace);
      const to = close < 0 ? n : close;
      if (shown()) {
        const edge = HTML_BLOCK.has(name) ? '\n' : ' ';
        out.push(edge);
        if (shownRcdata) out.push(html.slice(i, to)); // RCDATA: decoded with the rest
        else if (shownRaw) out.push(await asWritten(html.slice(i, to), pace));
        out.push(edge);
      }
      const end = close < 0 ? -1 : await htmlTagEnd(html, close + 2, pace);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (!shown()) continue;
    if (HTML_BLOCK.has(name)) out.push('\n');
    else if (HTML_CELL.has(name)) out.push(' ');
  }
  return decodeEntities(out.join(''), NAMED_ENTITIES, pace);
}

// -- ZIP -----------------------------------------------------------------------------

interface ZipEntry {
  readonly name: string;
  readonly nameBytes: Uint8Array;
  readonly method: number;
  readonly flags: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

/** More than any office file carries; past it the archive is something else. */
const MAX_ZIP_ENTRIES = 20_000;

/**
 * The longest entry name kept. Every part this package reads has a short fixed name, so a
 * longer one is never one of them — and capping it bounds the name tests over the directory.
 */
const MAX_ENTRY_NAME = 255;

/**
 * The central directory, read from the End Of Central Directory record backwards.
 *
 * ZIP64 is refused rather than half-read: an OOXML file needs it only past 4 GiB, which
 * is far beyond `maxInputBytes`, so meeting one means the file is not what it says.
 */
async function zipEntries(zip: Uint8Array, pace: Pace): Promise<ZipEntry[]> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const minEocd = 22;
  if (zip.length < minEocd) throw new MalformedInput('not a zip archive');
  // The EOCD sits in the last 22 bytes plus at most a 65 535-byte comment.
  let eocd = -1;
  for (let i = zip.length - minEocd; i >= Math.max(0, zip.length - minEocd - 0xffff); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new MalformedInput('not a zip archive');
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new MalformedInput('zip64 archives are not read');
  }
  if (count > MAX_ZIP_ENTRIES) throw new ExtractionBoundExceeded(`the archive lists more than ${MAX_ZIP_ENTRIES} entries`);
  const cdEnd = cdOffset + cdSize;
  if (cdEnd > eocd) throw new MalformedInput('the zip central directory is out of range');
  const names = new TextDecoder('utf-8');
  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let n = 0; n < count; n += 1) {
    await pace.turn();
    if (p + 46 > cdEnd || view.getUint32(p, true) !== 0x02014b50) {
      throw new MalformedInput('the zip central directory is damaged');
    }
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const span = 46 + nameLength + extraLength + commentLength;
    if (p + span > cdEnd) throw new MalformedInput('the zip central directory is damaged');
    const nameBytes = zip.subarray(p + 46, p + 46 + nameLength);
    entries.push({
      name: nameLength > MAX_ENTRY_NAME ? '' : names.decode(nameBytes),
      nameBytes,
      flags: view.getUint16(p + 8, true),
      method: view.getUint16(p + 10, true),
      compressedSize: view.getUint32(p + 20, true),
      uncompressedSize: view.getUint32(p + 24, true),
      localHeaderOffset: view.getUint32(p + 42, true),
    });
    pace.charge(span);
    p += span;
  }
  return entries;
}

/**
 * One entry's text: inflated under the budget, and decoded as UTF-8 as the inflater produces
 * it — a window at a time, so neither step holds the thread for more than a stride.
 * The count is of what the inflater actually produces (`inflateChunks`), and a throw past the
 * budget cancels the stream.
 */
async function readEntryText(zip: Uint8Array, entry: ZipEntry, budget: InflateBudget, pace: Pace, strict = false): Promise<string> {
  if (entry.flags & 0x1) throw new MalformedInput('the archive is encrypted');
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const at = entry.localHeaderOffset;
  if (at + 30 > zip.length || view.getUint32(at, true) !== 0x04034b50) {
    throw new MalformedInput('a zip entry header is damaged');
  }
  const localNameLength = view.getUint16(at + 26, true);
  const start = at + 30 + localNameLength + view.getUint16(at + 28, true);
  const end = start + entry.compressedSize;
  if (end > zip.length) throw new MalformedInput('a zip entry is out of range');
  if (localNameLength !== entry.nameBytes.length
    || view.getUint16(at + 6, true) !== entry.flags
    || view.getUint16(at + 8, true) !== entry.method
    || entry.nameBytes.some((byte, i) => byte !== zip[at + 30 + i])) {
    throw new MalformedInput('the local and central zip headers disagree');
  }
  const raw = zip.subarray(start, end);
  // The declared size is a cheap early refusal and nothing more — the counter below is the
  // guard, because a bomb is precisely an entry whose header lies.
  if (entry.uncompressedSize > budget.remaining) {
    throw new ExtractionBoundExceeded('the archive inflates past the extraction bound');
  }
  const decoder = textDecoder('utf-8', strict);
  const text: string[] = [];
  if (entry.method === 0) {
    budget.remaining -= raw.length;
    if (budget.remaining < 0) throw new ExtractionBoundExceeded('the archive inflates past the extraction bound');
    await pace.decode(decoder, raw, text);
    text.push(decoder.decode());
    return text.join('');
  }
  if (entry.method !== 8) throw new MalformedInput('a zip entry uses an unsupported compression method');
  let total = 0;
  const outcome = await inflateChunks(raw, 'deflate-raw', pace, async (chunk) => {
    total += chunk.length;
    if (total > budget.remaining) throw new ExtractionBoundExceeded('the archive inflates past the extraction bound');
    await pace.decode(decoder, chunk, text);
    return true;
  });
  if (outcome === 'damaged') throw new MalformedInput('a zip entry is not valid deflate data');
  budget.remaining -= total;
  text.push(decoder.decode());
  return text.join('');
}

// -- OOXML ---------------------------------------------------------------------------

/** The index of the first `>` at or after `from` that is outside a quoted value, or -1. */
function xmlTagEnd(s: string, from: number, pace: Pace): Promise<number> {
  let quote = 0;
  return pace.scan(s, from, (c) => {
    if (quote !== 0) {
      if (c === quote) quote = 0;
      return false;
    }
    if (c === 34 || c === 39) {
      quote = c;
      return false;
    }
    return c === 62;
  });
}

/** Whitespace, `/` or `>` ends an XML name. */
const endsName = (c: number): boolean => c === 32 || c === 9 || c === 10 || c === 13 || c === 47 || c === 62;

/** Longer than any qualified name the OOXML scan acts on (`w:t`, `a:rPh`); a longer one is just a tag. */
const XML_NAME_MAX = 64;

/**
 * Text out of an OOXML part: the content of every element whose LOCAL name is `t`.
 *
 * Matched by local name rather than prefix, because the prefix is the document's choice:
 * Word writes `w:t`, its text boxes `a:t`, its equations `m:t`, a spreadsheet's shared
 * strings a bare `t` — all of them text a person typed. `rPh` (phonetic guides in a
 * spreadsheet) is skipped whole, since its `t` repeats the cell it annotates. Paragraph-
 * like ends become newlines, so phrases do not run together across paragraphs.
 *
 * ONE linear pass, for the reason `htmlText` gives: a tokenizer regex with lazy `[\s\S]*?`
 * or an alternation over quoted values rescans to the end from every unclosed `<![CDATA[`,
 * `<!--` or quote, which a hostile part can repeat until the work is quadratic. Here every
 * index moves forward only, every search is paced (`Pace`), and content after a construct
 * that never closes is not text.
 */
async function ooxmlText(xml: string, pace: Pace): Promise<string> {
  const out: string[] = [];
  const BREAK_AFTER = new Set(['p', 'si', 'row', 'tr']);
  const BREAK = new Set(['br', 'cr']);
  let inText = 0;
  let skip = 0;
  const inside = () => inText > 0 && skip === 0;
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = await pace.find(xml, '<', i);
    if (lt < 0) {
      if (inside()) out.push(await decodeEntities(xml.slice(i), XML_ENTITIES, pace));
      break;
    }
    if (lt > i && inside()) out.push(await decodeEntities(xml.slice(i, lt), XML_ENTITIES, pace));
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = await pace.find(xml, ']]>', lt + 9);
      if (end < 0) break;
      if (inside()) out.push(xml.slice(lt + 9, end));
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<!--', lt)) {
      const end = await pace.find(xml, '-->', lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = await pace.find(xml, '?>', lt + 2);
      if (end < 0) break;
      i = end + 2;
      continue;
    }
    const gt = await xmlTagEnd(xml, lt + 1, pace);
    if (gt < 0) break;
    i = gt + 1;
    if (xml[lt + 1] === '!') continue; // a declaration
    const closing = xml[lt + 1] === '/';
    const selfClosing = xml[gt - 1] === '/';
    const nameStart = closing ? lt + 2 : lt + 1;
    const nameLimit = Math.min(gt, nameStart + XML_NAME_MAX + 1);
    let nameEnd = nameStart;
    while (nameEnd < nameLimit && !endsName(xml.charCodeAt(nameEnd))) nameEnd += 1;
    if (nameEnd - nameStart > XML_NAME_MAX) continue;
    const qname = xml.slice(nameStart, nameEnd);
    const local = qname.slice(qname.indexOf(':') + 1);
    if (local === 'rPh') {
      if (!selfClosing) skip += closing ? -1 : 1;
      continue;
    }
    if (local === 't') {
      if (!selfClosing) inText += closing ? -1 : 1;
      continue;
    }
    if (local === 'tab' && selfClosing) out.push(' ');
    else if (BREAK.has(local) && (selfClosing || !closing)) out.push('\n');
    else if (BREAK_AFTER.has(local) && (closing || selfClosing)) out.push('\n');
  }
  return out.join('');
}

/** The parts of each format that carry text, in reading order — body first, so a cut keeps it. */
function ooxmlParts(extractor: 'docx' | 'xlsx' | 'pptx', entries: readonly ZipEntry[]): ZipEntry[] {
  const numbered = (re: RegExp) =>
    entries
      .map((e) => ({ e, n: re.exec(e.name) }))
      .filter((x): x is { e: ZipEntry; n: RegExpExecArray } => x.n !== null)
      .sort((a, b) => Number(a.n[1]) - Number(b.n[1]))
      .map((x) => x.e);
  const named = (name: string) => entries.filter((e) => e.name === name);
  switch (extractor) {
    case 'docx':
      return [
        ...named('word/document.xml'),
        ...named('word/footnotes.xml'),
        ...named('word/endnotes.xml'),
        ...numbered(/^word\/header(\d+)\.xml$/),
        ...numbered(/^word\/footer(\d+)\.xml$/),
      ];
    case 'xlsx':
      return [...named('xl/sharedStrings.xml'), ...numbered(/^xl\/worksheets\/sheet(\d+)\.xml$/)];
    case 'pptx':
      return [...numbered(/^ppt\/slides\/slide(\d+)\.xml$/), ...numbered(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/)];
  }
}

/** The part every file of the format has — its absence means the file is not that format. */
const REQUIRED_PART: Record<'docx' | 'xlsx' | 'pptx', RegExp> = {
  docx: /^word\/document\.xml$/,
  xlsx: /^xl\/workbook\.xml$/,
  pptx: /^ppt\/presentation\.xml$/,
};

async function ooxmlExtract(
  format: 'docx' | 'xlsx' | 'pptx',
  zip: Uint8Array,
  bounds: ExtractorBounds,
  maxTextBytes: number,
  signal: ExtractionSignal,
): Promise<{ text: string; truncated: boolean }> {
  const pace = new Pace(signal);
  const entries = await zipEntries(zip, pace);
  if (!entries.some((e) => REQUIRED_PART[format].test(e.name))) {
    throw new MalformedInput(`the archive is not a ${format} file`);
  }
  const budget: InflateBudget = { remaining: bounds.maxInflatedBytes };
  const pieces: string[] = [];
  // Stop reading parts once the collected text is safely past the kernel's output cap: the
  // rest could only be cut off again, and inflating it would spend the budget for nothing.
  let collected = 0;
  let stoppedEarly = false;
  for (const entry of ooxmlParts(format, entries)) {
    if (collected > maxTextBytes * COLLECT_FACTOR) {
      stoppedEarly = true;
      break;
    }
    await checkpoint(signal);
    const text = await ooxmlText(await readEntryText(zip, entry, budget, pace), pace);
    pieces.push(text, '\n');
    collected += text.length;
  }
  return { text: pieces.join(''), truncated: stoppedEarly };
}

/**
 * One extractor's `extract`: the input bound checked again (the kernel judged the recorded
 * size; this judges the bytes it was actually handed), and everything the FILE did turned
 * into a `failed` answer. A throw from anywhere else — an inflater the runtime lacks — is
 * left to the kernel, which records it as a failed extraction.
 */
function extractWith(
  bounds: ExtractorBounds,
  read: (input: AttachmentExtractorInput) => Promise<{ text: string; truncated: boolean }>,
): (input: AttachmentExtractorInput) => Promise<AttachmentExtractorResult> {
  return async (input) => {
    if (input.body.length > bounds.maxInputBytes) {
      return { failed: `the file is ${input.body.length} bytes, over the ${bounds.maxInputBytes}-byte input bound` };
    }
    try {
      return await read(input);
    } catch (err) {
      if (err instanceof MalformedInput || err instanceof ExtractionBoundExceeded || err instanceof ExtractionAborted) {
        return { failed: err.message };
      }
      throw err;
    }
  };
}

/**
 * Text and HTML decode only a PREFIX: the kernel keeps at most `maxTextBytes`, and markup or
 * padding shrinks by a few times. Decoding a 30 MB log to keep its first half-megabyte would
 * hold the whole file as a string for nothing.
 */
async function decodedPrefix(
  input: AttachmentExtractorInput,
  scanFactor: number,
  toText: (decoded: string, pace: Pace) => string | Promise<string>,
): Promise<{ text: string; truncated: boolean }> {
  const scan = input.maxTextBytes * scanFactor;
  const pace = new Pace(input.signal);
  const decoded = await decodeText(input.body.subarray(0, scan), parseContentType(input.contentType).charset, pace);
  return { text: await toText(decoded, pace), truncated: input.body.length > scan };
}

/** `text/*` other than HTML — and `.txt`, `.md`, `.csv`, `.tsv` when the type says nothing. */
export function textExtractor(bounds: ExtractorBounds = DEFAULT_EXTRACTOR_BOUNDS): AttachmentExtractor {
  return {
    name: 'text',
    maxInputBytes: bounds.maxInputBytes,
    accepts: acceptsBy(
      (type) => type.startsWith('text/') && type !== 'text/html',
      ['txt', 'md', 'markdown', 'csv', 'tsv'],
    ),
    extract: extractWith(bounds, (input) => decodedPrefix(input, 4, (decoded) => decoded)),
  };
}

/** HTML and XHTML — the text a reader of the page would see. */
export function htmlExtractor(bounds: ExtractorBounds = DEFAULT_EXTRACTOR_BOUNDS): AttachmentExtractor {
  return {
    name: 'html',
    maxInputBytes: bounds.maxInputBytes,
    accepts: acceptsBy((type) => type === 'text/html' || type === 'application/xhtml+xml', ['html', 'htm']),
    extract: extractWith(bounds, (input) => decodedPrefix(input, 16, htmlText)),
  };
}

function ooxmlExtractor(format: 'docx' | 'xlsx' | 'pptx', mediaType: string, bounds: ExtractorBounds): AttachmentExtractor {
  return {
    name: format,
    maxInputBytes: bounds.maxInputBytes,
    accepts: acceptsBy((type) => type === mediaType, [format]),
    extract: extractWith(bounds, (input) => ooxmlExtract(format, input.body, bounds, input.maxTextBytes, input.signal)),
  };
}

/** Word documents: the body, then footnotes, endnotes, headers and footers. */
export const docxExtractor = (bounds: ExtractorBounds = DEFAULT_EXTRACTOR_BOUNDS) => ooxmlExtractor('docx', DOCX, bounds);
/** Spreadsheets: shared strings and inline strings — never a cell's number. */
export const xlsxExtractor = (bounds: ExtractorBounds = DEFAULT_EXTRACTOR_BOUNDS) => ooxmlExtractor('xlsx', XLSX, bounds);
/** Presentations: slides in order, then their speaker notes. */
export const pptxExtractor = (bounds: ExtractorBounds = DEFAULT_EXTRACTOR_BOUNDS) => ooxmlExtractor('pptx', PPTX, bounds);

/** PDF: the text each page draws, in page order (`pdf.ts`). */
export function pdfExtractor(bounds: ExtractorBounds = DEFAULT_EXTRACTOR_BOUNDS): AttachmentExtractor {
  return {
    name: 'pdf',
    maxInputBytes: bounds.maxInputBytes,
    accepts: acceptsBy((type) => type === 'application/pdf' || type === 'application/x-pdf', ['pdf']),
    extract: extractWith(bounds, (input) => pdfExtract(input.body, bounds.maxInflatedBytes, input.maxTextBytes, input.signal)),
  };
}

/**
 * Every extractor this package has, in the order a host should try them — what a host is
 * constructed with when it has no list of its own:
 *
 *     new SqliteScopeHost({ dir, attachmentExtractors: defaultAttachmentExtractors() })
 */
export function defaultAttachmentExtractors(bounds: ExtractorBounds = DEFAULT_EXTRACTOR_BOUNDS): AttachmentExtractor[] {
  return [
    textExtractor(bounds),
    htmlExtractor(bounds),
    docxExtractor(bounds),
    xlsxExtractor(bounds),
    pptxExtractor(bounds),
    pdfExtractor(bounds),
  ];
}
