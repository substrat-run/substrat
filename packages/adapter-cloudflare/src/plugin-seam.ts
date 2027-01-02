/**
 * #3535: what crosses between a plugin's facet and the platform's object in front of it (`plugin-scope.ts`), both
 * ways: text, and nothing else. An RPC answer can carry functions and live stubs, and awaiting an object calls its
 * `then`, so an answer is never taken over RPC here. The facet is asked over `fetch`, whose answer can only be
 * bytes: they are read up to a limit and parsed into fresh plain values.
 *
 * JSON, with a tag for what a scope method takes or answers and JSON has no form for: bytes, a `bigint`, a number
 * that is not finite, a date and `undefined`. An object that has the tag's own key is written as its entries.
 * An `undefined` is read back as an absent key, or an empty place in a list.
 */
import { substratError } from '@substrat-run/contracts';

/** The most characters a `bigint` of an answer may have: SQLite's largest has 20. */
const BIGINT_CHARS = 64;

type Tagged = { $: string; v?: unknown };

const base64Of = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
const bytesOf = (text: unknown): Uint8Array => Uint8Array.from(atob(String(text)), (c) => c.charCodeAt(0));

/** Reading digits takes longer than their number grows, in the object and not in the facet, so how many is bounded first. */
const bigintOf = (text: string): bigint => {
  if (text.length > BIGINT_CHARS) throw new TypeError('plugin scope: a bigint too long');
  return BigInt(text);
};

/** `value` as the seam's text. Throws on anything that is not data. */
export function encodeSeam(value: unknown): string {
  return JSON.stringify({ value }, function (this: Record<string, unknown>, key): unknown {
    const v = this[key];
    if (v === undefined) return { $: 'undefined' } satisfies Tagged;
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : ({ $: 'number', v: String(v) } satisfies Tagged);
    if (typeof v === 'bigint') return { $: 'bigint', v: String(v) } satisfies Tagged;
    if (v instanceof ArrayBuffer) return { $: 'buffer', v: base64Of(new Uint8Array(v)) } satisfies Tagged;
    if (v instanceof Uint8Array) return { $: 'bytes', v: base64Of(v) } satisfies Tagged;
    if (v instanceof Date) return { $: 'date', v: v.toISOString() } satisfies Tagged;
    if (Array.isArray(v)) return v;
    const proto: unknown = typeof v === 'object' ? Object.getPrototypeOf(v) : undefined;
    if (proto !== null && proto !== Object.prototype) throw new TypeError(`plugin scope: not data, at ${JSON.stringify(key)}`);
    return Object.hasOwn(v, '$') ? ({ $: 'object', v: Object.entries(v) } satisfies Tagged) : v;
  });
}

/** The seam's text read back, in plain values of this isolate's own. Throws on a tag it does not know. */
export function decodeSeam(text: string): unknown {
  // A reviver sets what it answers as an own property, so no key of an answer reaches a prototype.
  const read = JSON.parse(text, (_key, v: unknown): unknown => {
    if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, '$')) return v;
    const tagged = v as Tagged;
    switch (tagged.$) {
      case 'undefined': return undefined;
      case 'number': return Number(tagged.v);
      case 'bigint': return bigintOf(String(tagged.v));
      case 'buffer': return bytesOf(tagged.v).buffer;
      case 'bytes': return bytesOf(tagged.v);
      case 'date': return new Date(String(tagged.v));
      case 'object': return Object.fromEntries(tagged.v as [string, unknown][]);
      default: throw new TypeError('plugin scope: an unknown tag');
    }
  }) as { value?: unknown } | null;
  return read?.value;
}

/**
 * The facet's half: the two functions above as source, since the facet's isolate imports nothing of ours and a
 * bundler rewrites a function's own text. Held to them by `scope-facets/plugin-scope.test.ts`, which sends one of
 * each kind of value through both.
 */
const FACET_HALF = `
const base64Of = (bytes) => { let b = ''; for (let i = 0; i < bytes.length; i += 0x8000) b += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(b); };
const bytesOf = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const encodeSeam = (value) => JSON.stringify({ value }, function (key) {
  const v = this[key];
  if (v === undefined) return { $: 'undefined' };
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : { $: 'number', v: String(v) };
  if (typeof v === 'bigint') return { $: 'bigint', v: String(v) };
  if (v instanceof ArrayBuffer) return { $: 'buffer', v: base64Of(new Uint8Array(v)) };
  if (v instanceof Uint8Array) return { $: 'bytes', v: base64Of(v) };
  if (v instanceof Date) return { $: 'date', v: v.toISOString() };
  if (Array.isArray(v)) return v;
  const proto = typeof v === 'object' ? Object.getPrototypeOf(v) : undefined;
  if (proto !== null && proto !== Object.prototype) throw new TypeError('plugin scope: not data, at ' + JSON.stringify(key));
  return Object.hasOwn(v, '$') ? { $: 'object', v: Object.entries(v) } : v;
});
const decodeSeam = (text) => JSON.parse(text, (key, v) => {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || !Object.hasOwn(v, '$')) return v;
  switch (v.$) {
    case 'undefined': return undefined;
    case 'number': return Number(v.v);
    case 'bigint': return BigInt(v.v);
    case 'buffer': return bytesOf(v.v).buffer;
    case 'bytes': return bytesOf(v.v);
    case 'date': return new Date(v.v);
    case 'object': return Object.fromEntries(v.v);
  }
}).value;`;

/** The module a plugin's facet is loaded through: the packaged class, its constants, and `fetch` as its one door. */
export function pluginEntrySource(mainModule: string, constants: Record<string, string>): string {
  return `import { ScopeFacet as Facet } from ${JSON.stringify(`./${mainModule}`)};
const constants = Object.freeze(${JSON.stringify(constants)});${FACET_HALF}
export class ScopeFacet extends Facet {
  constructor(ctx, env) { super(ctx, { ...constants }); }
  async fetch(request) {
    let answer;
    try {
      const { method, args } = decodeSeam(await request.text());
      answer = encodeSeam({ value: (await this.supervisedCall(method, args)).value });
    } catch (err) {
      answer = encodeSeam({ error: { name: String(err?.name ?? 'Error'), message: String(err?.message ?? err) } });
    }
    return new Response(answer);
  }
}
`;
}

/** What the facet answered to one call, as data: its value, or the error it threw, of which a name and a text cross. */
export async function readSeam(answer: Response, maxBytes: number): Promise<unknown> {
  const reader = (answer.body as ReadableStream<Uint8Array> | null)?.getReader();
  const decoder = new TextDecoder();
  let [text, size] = ['', 0];
  for (;;) {
    const part = await reader?.read();
    if (!part || part.done) break;
    size += part.value.byteLength;
    if (size > maxBytes) {
      await reader!.cancel().catch(() => undefined);
      throw substratError('unavailable', `plugin scope: the plugin answered more than ${maxBytes} bytes, and its answer was dropped`);
    }
    text += decoder.decode(part.value, { stream: true });
  }
  let read: { value?: unknown; error?: { name?: unknown; message?: unknown } } | undefined;
  try {
    read = decodeSeam(text + decoder.decode()) as typeof read;
  } catch {
    read = undefined;
  }
  if (typeof read !== 'object' || read === null) throw substratError('unavailable', 'plugin scope: the plugin answered something that is not data, and its answer was dropped');
  if (read.error !== undefined) {
    const error = new Error(String(read.error?.message));
    error.name = String(read.error?.name);
    throw error;
  }
  return read.value;
}
