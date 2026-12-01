/**
 * D-81's tripwire: the `fetch` a connector is handed refuses a request that carries a value of a
 * bound credential field to a host (or method, or path) that field's binding does not admit, and
 * follows a redirect by hand while such a value rides on the request, judging every hop again.
 *
 * It is a tripwire, not a boundary, and D-81 says so: code holding the plaintext can still send it
 * another way (encoded, split, through another client). What it catches is the mistake and the lazy
 * path — a token header left on a call to a second declared host, a form body re-sent on a 307 —
 * and the refusal is a failed use of the connection, recorded where its health already shows uses.
 *
 * What it reads, per request: the URL (as written and percent-decoded), every header value (and
 * the decoded pair of a `Basic` authorization), and a string or byte body. A streamed body
 * (`SizedByteStream`) is not read, since reading it would consume it. A value shorter than
 * {@link CREDENTIAL_WATCH_MIN_LENGTH} is not watched: a short value occurs in unrelated text, and a
 * refusal a provider call did not earn would break a working connector. A request that carries no
 * bound value is passed through untouched, its redirects followed by the runtime as before.
 */
import { credentialBindingAdmits, type CredentialBinding, type CredentialBindings } from '@substrat-run/contracts';
import { isSizedByteStream } from './byte-stream.js';
import { ConnectorRefusal } from './connection-context.js';
import type { ConnectorRequestInit, ConnectorResponse, FetchLike } from './connector-transport.js';

// Web-standard globals, declared as far as this file reads them (the kernel's lib carries no DOM).
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const TextDecoder: new (label?: string, options?: { fatal?: boolean }) => { decode(input?: Uint8Array): string };
declare const btoa: (input: string) => string;
declare const atob: (input: string) => string;
declare const URL: new (input: string, base?: string) => { readonly hostname: string; readonly pathname: string; readonly origin: string; toString(): string };

/** A value shorter than this is not watched. */
export const CREDENTIAL_WATCH_MIN_LENGTH = 8;

/** Redirects followed by hand while a bound value rides, as many as the fetch standard allows. */
const MAX_REDIRECTS = 20;

/** A request carrying a bound credential was on its way to somewhere its binding does not admit. */
export class CredentialBindingRefusal extends ConnectorRefusal {
  readonly field: string;
  readonly host: string;
  constructor(provider: string, field: string, binding: CredentialBinding, target: { hostname: string; method: string }) {
    const where = binding.hosts.length === 0 ? 'nowhere' : `only to ${binding.hosts.join(', ')}`;
    super(
      `${provider}: the credential field '${field}' may be sent ${where}` +
        `${binding.methods ? ` (${binding.methods.join(', ')})` : ''}${binding.paths ? ` under ${binding.paths.join(', ')}` : ''}; ` +
        `a ${target.method.toUpperCase()} request to ${target.hostname} carried it and was refused before it was sent (D-81)`,
    );
    this.name = 'CredentialBindingRefusal';
    this.field = field;
    this.host = target.hostname;
  }
}

/** A request carrying a bound value to somewhere its binding does not admit, refused or (observing) sent. */
export interface CredentialBindingViolation {
  provider: string;
  field: string;
  /** The host the request (or, observing, the redirect it was answered with) went to. Never the path: it may carry the value. */
  host: string;
  method: string;
  binding: CredentialBinding;
  /**
   * `request`: the request as the connector wrote it, or a hop followed by hand. `redirect`
   * (observing only): the runtime followed a redirect to `host`, and the value rode on the request
   * that started it. The runtime may have dropped it on the way (an `Authorization` header to
   * another origin, a body on a 303), so this is what enforcing would judge, not proof it was sent.
   */
  hop: 'request' | 'redirect';
  /** Whether the request was refused (enforcing) or sent as it was (observing). */
  refused: boolean;
}

export interface CredentialBoundFetchOptions {
  /** Named in a refusal. */
  provider: string;
  /** The opened credential: every field's value, by key. */
  secret: Readonly<Record<string, string>>;
  /** Where each bound field may go. A field with no binding is not watched. */
  bindings: CredentialBindings;
  /**
   * Default `true`: a violation is refused before it is sent, and a redirect is followed by hand
   * while a bound value rides. `false` OBSERVES instead, for a connector whose live calls have not
   * been watched against its binding yet: every request is sent exactly as it would be without
   * this fetch (the runtime follows its redirects), and each violation is only reported. Nothing
   * an observing fetch does can fail a call.
   */
  enforce?: boolean;
  /** Told of every violation, refused or observed, before the refusal is thrown. Never the value. */
  onViolation?(violation: CredentialBindingViolation): void;
}

interface Watched {
  key: string;
  binding: CredentialBinding;
  /** The value, and the spellings a request commonly carries it in. */
  needles: string[];
  needleBytes: Uint8Array[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

function base64Of(value: string): string {
  let binary = '';
  for (const byte of encoder.encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function spellings(value: string): string[] {
  const out = new Set([value, encodeURIComponent(value), encodeURIComponent(value).replace(/%20/g, '+'), JSON.stringify(value).slice(1, -1), base64Of(value)]);
  return [...out];
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  const first = needle[0];
  const last = haystack.length - needle.length;
  outer: for (let i = 0; i <= last; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

function decodedOrNull(text: string): string | null {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

/** Every text a request exposes, except a byte body, which is searched as bytes. */
function textsOf(url: string, init: ConnectorRequestInit | undefined): string[] {
  const texts = [url];
  const decodedUrl = decodedOrNull(url);
  if (decodedUrl !== null) texts.push(decodedUrl);
  for (const [name, value] of Object.entries(init?.headers ?? {})) {
    if (typeof value !== 'string') continue;
    texts.push(value);
    if (name.toLowerCase() === 'authorization') {
      const basic = /^basic\s+(.+)$/i.exec(value.trim());
      if (basic) {
        try {
          texts.push(decoder.decode(Uint8Array.from(atob(basic[1]!), (c: string) => c.charCodeAt(0))));
        } catch {
          // Not base64: the header value itself was already read.
        }
      }
    }
  }
  if (typeof init?.body === 'string') {
    texts.push(init.body);
    const decodedBody = decodedOrNull(init.body);
    if (decodedBody !== null) texts.push(decodedBody);
  }
  return texts;
}

function carried(watched: readonly Watched[], url: string, init: ConnectorRequestInit | undefined): Watched[] {
  const texts = textsOf(url, init);
  const bytes = init?.body instanceof Uint8Array && !isSizedByteStream(init.body) ? init.body : null;
  return watched.filter(
    (w) => w.needles.some((n) => texts.some((t) => t.includes(n))) || (bytes !== null && w.needleBytes.some((n) => indexOfBytes(bytes, n))),
  );
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const BODY_HEADERS = new Set(['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location']);

function withoutHeaders(headers: Record<string, string> | undefined, drop: (name: string) => boolean): Record<string, string> | undefined {
  if (!headers) return headers;
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !drop(name.toLowerCase())));
}

async function discard(response: ConnectorResponse): Promise<void> {
  try {
    await response.body?.getReader().cancel();
  } catch {
    // A body already gone, or none: nothing to release.
  }
}

/**
 * The next request of a redirect, as the fetch standard builds it: 303 (and 301/302 from a POST)
 * becomes a bodiless GET; a hop to another origin drops `Authorization`. Every other header and a
 * 307/308 body ride on, which is where a credential would leave for a host it was never bound to.
 */
function redirected(from: string, location: string, status: number, init: ConnectorRequestInit | undefined): { url: string; init: ConnectorRequestInit } {
  const url = new URL(location, from).toString();
  const method = (init?.method ?? 'GET').toUpperCase();
  let next: ConnectorRequestInit = { ...init };
  if ((status === 303 && method !== 'GET' && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST')) {
    const { body: _dropped, ...rest } = next;
    next = { ...rest, method: 'GET', headers: withoutHeaders(next.headers, (n) => BODY_HEADERS.has(n)) ?? {} };
  }
  if (new URL(url).origin !== new URL(from).origin) next = { ...next, headers: withoutHeaders(next.headers, (n) => n === 'authorization') ?? {} };
  return { url, init: next };
}

/**
 * `fetch`, holding each bound credential field to its binding. With no bound field whose value is
 * long enough to watch, it is `fetch` itself.
 */
export function credentialBoundFetch(fetch: FetchLike, options: CredentialBoundFetchOptions): FetchLike {
  const watched: Watched[] = [];
  for (const [key, binding] of Object.entries(options.bindings)) {
    const value = options.secret[key];
    if (typeof value !== 'string' || value.length < CREDENTIAL_WATCH_MIN_LENGTH) continue;
    const needles = spellings(value);
    watched.push({ key, binding, needles, needleBytes: needles.map((n) => encoder.encode(n)) });
  }
  if (watched.length === 0) return fetch;
  const tell = (violation: CredentialBindingViolation): void => {
    try {
      options.onViolation?.(violation);
    } catch {
      // A report that fails must not decide the call.
    }
  };
  const violations = (riding: readonly Watched[], url: string, method: string, hop: CredentialBindingViolation['hop'], refused: boolean): CredentialBindingViolation[] => {
    const parsed = new URL(url);
    const target = { hostname: parsed.hostname.toLowerCase(), method: method.toUpperCase(), pathname: parsed.pathname };
    return riding
      .filter((w) => !credentialBindingAdmits(w.binding, target))
      .map((w) => ({ provider: options.provider, field: w.key, host: target.hostname, method: target.method, binding: w.binding, hop, refused }));
  };

  if (options.enforce === false) {
    return async (input, init) => {
      let riding: Watched[] = [];
      try {
        riding = carried(watched, input, init);
        for (const v of violations(riding, input, init?.method ?? 'GET', 'request', false)) tell(v);
      } catch {
        // A URL that does not parse is the runtime's to refuse, as it would without this fetch.
      }
      const response = await fetch(input, init);
      if (riding.length > 0) {
        try {
          const followed = response as { redirected?: unknown; url?: unknown };
          if (followed.redirected === true && typeof followed.url === 'string' && followed.url !== '') {
            for (const v of violations(riding, followed.url, init?.method ?? 'GET', 'redirect', false)) tell(v);
          }
        } catch {
          // Nothing to observe.
        }
      }
      return response;
    };
  }

  const judge = (url: string, init: ConnectorRequestInit | undefined): boolean => {
    const riding = carried(watched, url, init);
    if (riding.length === 0) return false;
    // A URL that does not parse cannot be sent: the runtime's fetch throws, and so does this.
    const parsed = new URL(url);
    const target = { hostname: parsed.hostname.toLowerCase(), method: (init?.method ?? 'GET').toUpperCase(), pathname: parsed.pathname };
    for (const w of riding) {
      if (!credentialBindingAdmits(w.binding, target)) {
        tell({ provider: options.provider, field: w.key, host: target.hostname, method: target.method, binding: w.binding, hop: 'request', refused: true });
        throw new CredentialBindingRefusal(options.provider, w.key, w.binding, target);
      }
    }
    return true;
  };

  return async (input, init) => {
    const mode = (init as { redirect?: unknown } | undefined)?.redirect;
    if (!judge(input, init)) return fetch(input, init);
    // A caller that asked for the redirect itself is handed it, as the runtime would.
    if (mode !== undefined && mode !== 'follow') return fetch(input, init);
    let url = input;
    let current: ConnectorRequestInit | undefined = init;
    for (let hops = 0; ; hops++) {
      const response = await fetch(url, { ...current, redirect: 'manual' } as ConnectorRequestInit);
      const location = REDIRECT_STATUSES.has(response.status) ? response.headers?.get('location') : null;
      if (!location) return response;
      if (hops >= MAX_REDIRECTS) {
        await discard(response);
        throw new TypeError(`${options.provider}: more than ${MAX_REDIRECTS} redirects`);
      }
      await discard(response);
      const next = redirected(url, location, response.status, current);
      url = next.url;
      current = next.init;
      // The hop carries nothing bound any more: the runtime follows the rest, as it always did.
      if (!judge(url, current)) return fetch(url, current);
    }
  };
}
