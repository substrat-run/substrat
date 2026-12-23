/**
 * The control plane's wire signer (RFC wire-signing §5, §9 step 2): a `call` envelope, issuer
 * `platform`, on every call the control plane makes to a deployment, beside the legacy header,
 * which stays. Off by default: while the control plane's `sign` flag is off, the `fetch` a client is
 * given is the very one it would have had, and every call goes out exactly as it did before signing
 * existed.
 *
 * **Always version 2 (K-66).** It signs `substrat-wire/2`, naming no caller and the actor `platform`,
 * the closed table's `(platform, call)` row; version 1 and its setting (`WIRE_SIGN_VERSION`) are gone
 * (W9). Like the router's, once the flag is on it never falls back: a call that cannot be signed (no
 * key, a key that will not import, claims the encoder refuses, a streamed call to a route not listed
 * as unsigned) is refused with {@link PlatformWireVersionRefused} and a `wire-sign-refused` line, never
 * sent with the legacy header alone.
 *
 * **A streamed call (RFC §3.6, Q5).** The streamed attachment upload's body is the file, sent as it is
 * read, so its envelope binds a stream marker instead (contracts' `WIRE_STREAM_CALLS`): the size and
 * the metadata header, which also names the scope the call's nonce is spent in. The body is never read
 * here and its object is sent untouched. Whether the bytes that arrived are the ones sent is the
 * client's to check against the record the deployment answers with (`connectorUploadAttachment`).
 */
import { PLATFORM_SECRET_HEADER, ULID_PATTERN, type Scope } from '@substrat-run/contracts';
import { ulidTime } from '@substrat-run/kernel';
import {
  wireSignerOf,
  wireStreamCallOf,
  wireStreamSignerOf,
  wireUnsignedRouteOf,
  type WireRequestClaims,
  type WireSignResult,
  type WireStreamCall,
} from '@substrat-run/contracts/wire-signing';

/** The control plane's own signing settings, as its env holds them. */
export interface PlatformWireSettings {
  /** The `sign` flag: `on`, or off. */
  readonly sign?: string;
  /** The issuer `platform` private key, PKCS8 Ed25519, base64url. */
  readonly key?: string;
  /** Where the signer's count goes, one line per call. `console.log` unless a test injects one. */
  readonly log?: (line: string) => void;
  /** How a resend after the entry's own fault waits ({@link faultResendWait}); a test injects its own clock. */
  readonly resend?: {
    readonly delaysMs?: readonly number[];
    readonly now?: () => number;
    readonly sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
  };
  /**
   * K-58 step 7, the signer's `legacy` flag for this one deployment: asked once per call, and when it
   * answers true the call goes on the envelope alone, without the shared platform credential. A call
   * that cannot then be signed (the `sign` flag off, a streamed call to an unsigned route) is refused and
   * never sent with neither. Absent, every call keeps the credential its caller gave it.
   */
  readonly withhold?: () => Promise<boolean>;
}

/**
 * A call the control plane could not sign. Its `reason` is the signer's
 * (`stream-unlisted` for a streamed call no route list names, or why the signer failed),
 * never a key or a claim's value. The call was not sent.
 */
export class PlatformWireVersionRefused extends Error {
  constructor(readonly reason: string) {
    super(`this control plane signs version 2 and could not sign this call (${reason}); it was not sent`);
    this.name = 'PlatformWireVersionRefused';
  }
}

/**
 * The scope a client is resolved for, by a caller that holds it: who a call the client makes is signed
 * for when the call itself names no tenant, or no scope ({@link platformCallScope}). A `Scope` is one.
 */
export type ClientScope = Pick<Scope, 'tenantId' | 'id'>;

/** Bodies that are bytes rather than JSON (a multipart attachment, an octet stream) name no scope. */
const BYTES = /^(multipart\/|application\/octet-stream)/i;

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_OBJECT = 0x7b;
const OPENS = new Set([OPEN_OBJECT, 0x5b]);
const CLOSES = new Set([0x7d, 0x5d]);
const SPACE = new Set([0x20, 0x09, 0x0a, 0x0d]);
/** A ULID's length in bytes: a string value of any other length is not one, and is never decoded. */
const ULID_BYTES = 26;
const NAMED = [
  ['tenantId', new TextEncoder().encode('tenantId')],
  ['scopeId', new TextEncoder().encode('scopeId')],
] as const;

/**
 * The top-level `tenantId` and `scopeId` of a JSON object, read from its UTF-8 bytes in one walk
 * that decodes and parses nothing: it tracks depth, strings and their escapes, compares a top-level
 * key's bytes with the two names, decodes a value only when it is a string of a ULID's length, and
 * stops once both keys are seen. So a call's body, a copy or restore page of several MiB included,
 * is never held a second time as a string or an object graph to name its scope. A key with a value
 * that is not a string reads as `null`.
 *
 * It reads what `JSON.parse` would for every body the control plane sends, which `JSON.stringify`
 * writes: no key twice, and no key's letters escaped. It does not validate the rest of the body, so a
 * malformed one can name a pair a parse would refuse; the control plane writes none.
 *
 * So it assumes a body `JSON.stringify` wrote from an object the platform built: on a key repeated
 * after both are seen the first wins, and a BOM or an escaped key is not read as a parse reads it. A
 * caller that forwards raw bytes from outside the platform must not use it unchanged.
 */
export function topLevelIds(bytes: Uint8Array): { tenantId?: unknown; scopeId?: unknown } {
  const found: { tenantId?: unknown; scopeId?: unknown } = {};
  let i = 0;
  while (i < bytes.length && SPACE.has(bytes[i]!)) i++;
  if (bytes[i] !== OPEN_OBJECT) return found;
  let depth = 0;
  let expectKey = false;
  // The name whose value comes next, at depth 1: one of the two, or '' for any other key.
  let pending: 'tenantId' | 'scopeId' | '' | null = null;
  const settle = (value: unknown) => {
    if (pending) found[pending] = value;
    pending = null;
    return 'tenantId' in found && 'scopeId' in found;
  };
  for (; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b === QUOTE) {
      const start = i + 1;
      i = start;
      while (i < bytes.length && bytes[i] !== QUOTE) i += bytes[i] === BACKSLASH ? 2 : 1;
      if (i >= bytes.length) return found;
      // A string below the top level meets neither branch: a key is expected, and a value pending,
      // only at depth 1, and a nested value settles what was pending as it opens.
      if (expectKey) {
        expectKey = false;
        pending = NAMED.find(([, name]) => name.length === i - start && name.every((c, k) => bytes[start + k] === c))?.[0] ?? '';
      } else if (pending !== null) {
        const text = i - start === ULID_BYTES ? new TextDecoder().decode(bytes.subarray(start, i)) : null;
        if (settle(text)) return found;
      }
    } else if (OPENS.has(b)) {
      // Only ever pending at depth 1, so a nested value settles the top-level key it is the value of.
      if (pending !== null && settle(null)) return found;
      depth++;
      if (depth === 1) expectKey = true;
    } else if (CLOSES.has(b)) {
      depth--;
      if (depth === 0) return found;
    } else if (depth === 1) {
      if (b === COMMA) expectKey = true;
      // A number, `true`, `false` or `null`: a value that is not a string.
      else if (b !== COLON && !SPACE.has(b) && pending !== null && settle(null)) return found;
    }
  }
  return found;
}

/**
 * The tenant and scope a call names itself: its JSON body's top-level `tenantId` and `scopeId`
 * ({@link topLevelIds}), else its query's, both or neither, each one ULID. The envelope names the pair
 * (RFC §3.1: with the scope, or neither), and a call that changes state spends its nonce in that
 * scope (§4).
 *
 * `on`, the scope the client was resolved for, completes a call that names only a scope (its tenant),
 * only a tenant (the app's delivery broker) or neither, so no call that changes state is left without a
 * store for its nonce. What the call names wins; a call that names another tenant than `on`'s is not
 * completed. Without `on`, a call that names half a pair is signed naming neither.
 */
export function platformCallScope(
  request: Request,
  body: ArrayBuffer | undefined,
  on?: ClientScope | null,
): { tenantId: string; scopeId: string } | null {
  const pair = (tenantId: unknown, scopeId: unknown) =>
    typeof tenantId === 'string' && typeof scopeId === 'string' && ULID_PATTERN.test(tenantId) && ULID_PATTERN.test(scopeId)
      ? { tenantId, scopeId }
      : null;
  const json = body !== undefined && body.byteLength > 0 && !BYTES.test(request.headers.get('content-type') ?? '');
  const inBody: ReturnType<typeof topLevelIds> = json ? topLevelIds(new Uint8Array(body)) : {};
  const query = new URL(request.url).searchParams;
  const inQuery = { tenantId: query.get('tenantId') ?? undefined, scopeId: query.get('scopeId') ?? undefined };
  const whole = pair(inBody.tenantId, inBody.scopeId) ?? pair(inQuery.tenantId, inQuery.scopeId);
  if (whole || !on) return whole;
  const { tenantId = on.tenantId, scopeId = on.id } = 'tenantId' in inBody || 'scopeId' in inBody ? inBody : inQuery;
  return tenantId === on.tenantId ? pair(tenantId, scopeId) : null;
}

/** A body sent as it is read rather than held. */
const isStream = (body: unknown) =>
  body instanceof ReadableStream || typeof (body as { getReader?: unknown } | null | undefined)?.getReader === 'function';

/**
 * A call whose body is sent as it is read (a streamed attachment, #2498): binding it would mean
 * holding all of it, which is what streaming it exists to avoid, so its envelope binds a stream marker
 * when its route takes one, and nothing otherwise (RFC §3.6, Q5). Judged on the body the call would
 * send, whatever its call style: `init.body` when
 * it gives one, else (a null `init.body` keeps it, as the Request constructor reads it) the body of a
 * `Request` handed whole, which is a stream whatever it was built from, so it is never read to be
 * bound either. Every client call today passes a URL and an `init`.
 */
function streamed(input: RequestInfo | URL, init: RequestInit | undefined): boolean {
  if (init?.body != null) return isStream(init.body);
  return input instanceof Request && input.body !== null;
}

/** The method and URL a call would send, read as the Request constructor reads them, or null when there is none. */
function bindingOf(input: RequestInfo | URL, init: RequestInit | undefined): { method: string; url: string } | null {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input)).href;
    return { method: init?.method ?? (input instanceof Request ? input.method : 'GET'), url };
  } catch {
    return null;
  }
}

/** The streamed route (`WIRE_STREAM_CALLS`) a call goes to, with what it would send, or null. */
function streamCallOf(input: RequestInfo | URL, init: RequestInit | undefined): { call: WireStreamCall; method: string; url: string } | null {
  const binding = bindingOf(input, init);
  const call = binding ? wireStreamCallOf(binding.method, new URL(binding.url).pathname) : undefined;
  return binding && call ? { call, ...binding } : null;
}

/**
 * What a streamed upload's metadata header says that its envelope binds: the size its body is sent at,
 * which its `content-length` must say, and the tenant and scope it lands in, where its nonce is spent.
 * Null when the header is absent or does not say all three: such a call cannot be signed (`stream-meta`).
 */
export function streamedCallBinding(value: string | null): { length: number; tenantId: string; scopeId: string } | null {
  if (value === null) return null;
  let meta: unknown;
  try {
    meta = JSON.parse(decodeURIComponent(value));
  } catch {
    return null;
  }
  const { size, tenantId, scopeId } = (typeof meta === 'object' && meta !== null ? meta : {}) as Record<string, unknown>;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return null;
  if (typeof tenantId !== 'string' || typeof scopeId !== 'string' || !ULID_PATTERN.test(tenantId) || !ULID_PATTERN.test(scopeId)) return null;
  return { length: size, tenantId, scopeId };
}

/**
 * Whether a streamed call goes to a route listed as unsigned by design (`WIRE_UNSIGNED_ROUTES`), by
 * the method and path it would send. Only such a call is a deliberate skip; a streamed call to any
 * other route still goes as given, since it cannot be bound without being read, but is counted a
 * failure (`stream-unlisted`), so a new streamed route shows in the counts until it is listed.
 */
function listedStream(input: RequestInfo | URL, init: RequestInit | undefined): boolean {
  try {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    return wireUnsignedRouteOf(method, url.pathname) !== undefined;
  } catch {
    return false;
  }
}

/** What the platform's entry says when it could not verify a call itself (`WIRE_FAULT_BODY` in `platform-entry/wire-gate.ts`). */
export const WIRE_FAULT_DETAIL = 'this request could not be verified';

/**
 * Whether an answer is the entry's own fault: its nonce store threw, or did not answer in five seconds,
 * as a scope object that is only now starting may not. The entry answers it before the vertical is
 * handed the request, so nothing ran and the call may be made again.
 */
async function entryFault(answer: Response): Promise<boolean> {
  if (answer.status !== 503 || !answer.headers.get('content-type')?.startsWith('application/problem+json')) return false;
  try {
    return ((await answer.clone().json()) as { detail?: unknown } | null)?.detail === WIRE_FAULT_DETAIL;
  } catch {
    return false;
  }
}

/** The wait before each resend after the first, which goes at once. Used only for a script just made ({@link faultResendWait}). */
export const FAULT_RESEND_DELAYS_MS: readonly number[] = [750, 2_500, 5_000, 10_000, 10_000];

/**
 * How long after its id was minted a script counts as just made. Of 208 version scripts uploaded in one
 * week, 20 answered the fault when called at once, and the last did so 40 s after its version's id.
 */
export const FRESH_SCRIPT_MS = 60_000;

/** A script made for one version or one environment ends in the ulid minted for it (`deploymentRefFor`, `environmentServingRefFor`). */
const MINTED_REF = /(?:-|_e)([0-9a-hjkmnp-tv-z]{26})$/i;

/**
 * Until when the entry's own fault is waited out at the script named `aud`, in epoch ms; null for a script
 * whose name carries no time, as a vertical's stable serving script. A scope object cannot be reached in the
 * first seconds of a new script, and the entry then answers its fault in a tenth of a second. The end is a
 * fixed moment, read off the name, so every caller shares it: a caller that retries the whole call, a
 * command line that asks again, and a scheduled pass add no wait of their own, and no pass over old
 * scripts ever waits, whatever is wrong with them.
 */
export function freshScriptUntil(aud: string): number | null {
  const id = MINTED_REF.exec(aud)?.[1];
  if (id === undefined) return null;
  try {
    return ulidTime(id.toUpperCase()) + FRESH_SCRIPT_MS;
  } catch {
    return null;
  }
}

/**
 * The wait before resend number `resend` (from 0), or null to let the fault stand. The first goes at once, to
 * any script. A later one goes only while the script is just made and the wait ends before it no longer is.
 */
function faultResendWait(resend: number, until: number | null, now: number, delays: readonly number[]): number | null {
  if (resend === 0) return 0;
  const wait = delays[resend - 1];
  return wait === undefined || until === null || now + wait > until ? null : wait;
}

/** `setTimeout`, ended early by the caller's signal: a call past its deadline is not sent again. */
const sleepUnlessAborted = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    const aborted = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', aborted);
      resolve();
    }, ms);
    if (signal?.aborted) aborted();
    else signal?.addEventListener('abort', aborted, { once: true });
  });

/**
 * The `fetch` a client for the deployment the dispatch namespace knows as `aud` is given: `send`
 * itself while the flag is off; on, `send` behind the signer, so every call, a retry included, is
 * signed afresh for that deployment (RFC §4). The caller builds it for the same name it makes the
 * dispatch stub from, so the envelope always names the script the call reaches. A call the signer
 * cannot sign is refused, and the line says why, never a key. A streamed call's body is never read: to a
 * streamed route it is signed with a stream marker, its envelope added beside the headers it was given
 * and its body object sent as it came. To a route listed as unsigned by design it goes exactly as given,
 * counted `skipped`; to any other route it is refused (`stream-unlisted`).
 *
 * A signed call the entry answers with its own fault ({@link entryFault}) is signed again and sent
 * once more, its line marked `resent`. To a script just made it is sent again after each of
 * `FAULT_RESEND_DELAYS_MS` too, until the script no longer is ({@link freshScriptUntil}); then the last
 * answer stands. Any other answer is the call's, never resent. A streamed call is not resent: its body is spent.
 *
 * `on` is the scope the client is resolved for, which completes what a call leaves out ({@link platformCallScope}).
 */
export function platformSignedFetch(settings: PlatformWireSettings, aud: string, send: typeof fetch, on?: ClientScope | null): typeof fetch {
  const signer = wireSignerOf(settings);
  const streamSigner = wireStreamSignerOf(settings);
  const log = settings.log ?? ((line: string) => console.log(line));
  const withheld = async (): Promise<boolean> => (settings.withhold ? settings.withhold() : false);
  if (!signer) {
    if (!settings.withhold) return send;
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (await withheld()) {
        log(JSON.stringify({ substrat: 'wire-sign-refused', issuer: 'platform', aud, v: 2, reason: 'unsigned' }));
        throw new PlatformWireVersionRefused('unsigned');
      }
      return send(input, init);
    }) as typeof fetch;
  }
  const { delaysMs: delays = FAULT_RESEND_DELAYS_MS, now = Date.now, sleep = sleepUnlessAborted } = settings.resend ?? {};
  const freshUntil = freshScriptUntil(aud);
  const count = (outcome: WireSignResult['outcome'] | 'skipped', reason?: string, resent = false) =>
    log(JSON.stringify({ substrat: 'wire-sign', issuer: 'platform', aud, v: 2, outcome, ...(reason ? { reason } : {}), ...(resent ? { resent } : {}) }));
  const refuse = (reason: string): never => {
    log(JSON.stringify({ substrat: 'wire-sign-refused', issuer: 'platform', aud, v: 2, reason }));
    throw new PlatformWireVersionRefused(reason);
  };
  // K-66's `(platform, call)` row: no caller, the actor `platform`.
  const claims: WireRequestClaims = { iss: 'platform', kind: 'call', aud, actor: 'platform' };
  /** A streamed call to a streamed route: the marker's envelope beside its own headers, its body untouched. */
  const sendStream = async (input: RequestInfo | URL, init: RequestInit | undefined, to: NonNullable<ReturnType<typeof streamCallOf>>, withhold: boolean) => {
    if (!streamSigner) return refuse('unsigned');
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (withhold) headers.delete(PLATFORM_SECRET_HEADER);
    const header = headers.get(to.call.header);
    const bound = streamedCallBinding(header);
    const result =
      bound === null || header === null
        ? ({ outcome: 'failed', reason: 'stream-meta' } as const)
        : await streamSigner(to, { ...claims, tenantId: bound.tenantId, scopeId: bound.scopeId }, { length: bound.length, header });
    count(result.outcome, result.outcome === 'failed' ? result.reason : undefined);
    if (result.outcome === 'failed') return refuse(result.reason);
    for (const [name, value] of result.headers) headers.set(name, value);
    return send(input, { ...init, headers });
  };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const withhold = await withheld();
    if (streamed(input, init)) {
      const to = streamCallOf(input, init);
      if (to) return sendStream(input, init, to, withhold);
      // A listed route goes unsigned by design, so on the legacy credential alone: never to a deployment it is withheld from.
      if (withhold) refuse('withheld-unsigned');
      if (listedStream(input, init)) count('skipped', 'stream');
      else refuse('stream-unlisted');
      return send(input, init);
    }
    const signedSend = async (resent: boolean) => {
      // Built from the caller's arguments each time: a body that is not a stream can be read again.
      const unsigned = new Request(input, init);
      if (withhold) unsigned.headers.delete(PLATFORM_SECRET_HEADER);
      const result = await signer(unsigned, claims, (request, body) => platformCallScope(request, body, on));
      count(result.outcome, result.outcome === 'failed' ? result.reason : undefined, resent);
      if (result.outcome === 'failed') refuse(result.reason);
      return send(result.request);
    };
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    let answer = await signedSend(false);
    for (let resend = 0; await entryFault(answer); resend++) {
      const wait = faultResendWait(resend, freshUntil, now(), delays);
      if (wait === null) break;
      if (wait > 0) await sleep(wait, signal);
      answer = await signedSend(true);
    }
    return answer;
  }) as typeof fetch;
}
