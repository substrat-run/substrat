/**
 * The XML S3 answers in, read strictly (#4315, `docs/rfc/source-item-presign.md` §17's proposal, step 2).
 *
 * The platform reads three answers from a customer's storage server: CreateMultipartUpload's,
 * ListParts' and CompleteMultipartUpload's, and an `<Error>` in their place. The server is the
 * customer's, often self-hosted, so its answer is input from outside, and only the subset S3 itself
 * writes is admitted:
 *
 * - an optional `<?xml …?>` declaration at the very start, then one root element and nothing after it
 *   but white space;
 * - elements with attributes (S3 puts its namespace on the root), properly nested and closed;
 * - text holding only the five predefined entities and numeric references.
 *
 * Everything else is refused, not skipped: a `<!DOCTYPE>` (so no entity is ever declared, let alone
 * expanded), a comment, CDATA, a processing instruction after the start, an unknown entity, an
 * unclosed or mismatched tag, text beside child elements, more than 32 levels or 20 000 elements. A
 * refusal is `null`, never the server's text, which may echo a key.
 */

export interface XmlElement {
  readonly name: string;
  readonly children: readonly XmlElement[];
  /** The decoded text of an element without children; `''` for one with children. */
  readonly text: string;
}

const MAX_DEPTH = 32;
const MAX_ELEMENTS = 20_000;
const NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*/;
const ENTITY: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

class Refused extends Error {}
const refuse = (): never => {
  throw new Refused();
};

/** Decode text: the predefined entities and numeric references only. */
function decodeText(raw: string): string {
  if (raw.includes('<')) refuse();
  return raw.replace(/&([^;]{0,10});?/g, (whole, body: string) => {
    if (!whole.endsWith(';')) return refuse();
    if (ENTITY[body] !== undefined) return ENTITY[body]!;
    const m = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(body);
    if (!m) return refuse();
    const code = m[1] !== undefined ? parseInt(m[1], 16) : Number(m[2]);
    if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return refuse();
    return String.fromCodePoint(code);
  });
}

/** Parse `text` as S3's XML, or `null` when it is anything else. */
export function parseS3Xml(text: string): XmlElement | null {
  let i = 0;
  let elements = 0;
  const ws = () => {
    while (i < text.length && /\s/.test(text[i]!)) i += 1;
  };
  const element = (depth: number): XmlElement => {
    if (depth > MAX_DEPTH || ++elements > MAX_ELEMENTS) refuse();
    if (text[i] !== '<') refuse();
    i += 1;
    const name = NAME.exec(text.slice(i, i + 256))?.[0] ?? refuse();
    i += name.length;
    // Attributes: name="value" or name='value', separated by white space.
    for (;;) {
      const before = i;
      ws();
      if (text.startsWith('/>', i)) {
        i += 2;
        return { name, children: [], text: '' };
      }
      if (text[i] === '>') {
        i += 1;
        break;
      }
      if (i === before) refuse();
      const attr = NAME.exec(text.slice(i, i + 256))?.[0] ?? refuse();
      i += attr.length;
      if (text[i] !== '=') refuse();
      const quote = text[i + 1];
      if (quote !== '"' && quote !== "'") refuse();
      const end = text.indexOf(quote!, i + 2);
      if (end === -1) refuse();
      decodeText(text.slice(i + 2, end));
      i = end + 1;
    }
    const children: XmlElement[] = [];
    let raw = '';
    for (;;) {
      const lt = text.indexOf('<', i);
      if (lt === -1) refuse();
      raw += text.slice(i, lt);
      i = lt;
      if (text.startsWith('</', i)) {
        i += 2;
        if (!text.startsWith(name, i)) refuse();
        i += name.length;
        ws();
        if (text[i] !== '>') refuse();
        i += 1;
        if (children.length > 0 && raw.trim() !== '') refuse();
        return { name, children, text: children.length > 0 ? '' : decodeText(raw) };
      }
      if (text.startsWith('<!', i) || text.startsWith('<?', i)) refuse();
      children.push(element(depth + 1));
    }
  };
  try {
    if (text.startsWith('<?xml')) {
      const end = text.indexOf('?>');
      if (end === -1 || text.slice(0, end).includes('<', 1)) return null;
      i = end + 2;
    }
    ws();
    const root = element(1);
    ws();
    return i === text.length ? root : null;
  } catch (e) {
    if (e instanceof Refused) return null;
    throw e;
  }
}

/** The one child named `name`, or undefined when there is none or more than one. */
export function xmlChild(el: XmlElement, name: string): XmlElement | undefined {
  const found = el.children.filter((c) => c.name === name);
  return found.length === 1 ? found[0] : undefined;
}

/** Every child named `name`. */
export function xmlChildren(el: XmlElement, name: string): XmlElement[] {
  return el.children.filter((c) => c.name === name);
}
