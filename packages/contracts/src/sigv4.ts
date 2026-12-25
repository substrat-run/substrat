/**
 * AWS Signature Version 4 (#4315, `docs/rfc/source-item-presign.md` §17's proposal, step 1): a pure
 * signer over Web Crypto, the same in a Worker, in Node and in a browser. It signs a request's headers
 * (`Authorization`) or presigns a link (the `X-Amz-*` query), and nothing else: it sends nothing, reads
 * no clock and keeps no state. The caller hands it the time.
 *
 * It is the platform's, so that the key a connection holds for its customer's storage reaches no app
 * code (D-91): the platform signs the part and single-`PUT` links of an upload, and makes the five calls
 * an upload needs besides them, with it. It takes the method, so a link's method is bound by the
 * signature: an upload link is signed for `PUT` and nothing else. A read link takes the same function
 * with `GET`, so moving reads to the platform needs no change here.
 *
 * Held to AWS's published vectors (`test/sigv4.test.ts` names their sources): the generic SigV4 suite,
 * header and query signing, with and without a session token. The path is taken decoded and encoded
 * once, segment by segment, which is S3's rule: S3 neither normalises a path nor encodes it twice, so a
 * key holding `..`, `%` or `+` is signed as the literal key it is.
 *
 * The secret is used only as HMAC key material; it is never part of an answer, an error or a string
 * this module builds, so no caller can log it by logging what comes back.
 */

/** The payload hash S3 takes in place of a body's SHA-256: the body is not signed (a presigned link always). */
export const SIGV4_UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
/** The SHA-256 of an empty body, as hex. */
export const SIGV4_EMPTY_PAYLOAD = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** The key a request is signed with. The session token is sent (as a header or in the query); the secret never is. */
export interface SigV4Credentials {
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
}

/** One request to sign: the path and query DECODED, so that the signer alone decides their encoding. */
export interface SigV4Request {
  readonly method: string;
  /** `https` always; the host as it goes on the wire, with a port only when it is not 443. */
  readonly host: string;
  /** The path as the server will read it, decoded: `/bucket/a key+%.txt`. Starts with `/`. */
  readonly path: string;
  /** The query parameters, decoded, in any order; a name may repeat. */
  readonly query?: readonly (readonly [string, string])[];
  /** Headers to send and sign, beside `host` (always signed). Names in any case. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly credentials: SigV4Credentials;
  readonly region: string;
  readonly service: string;
  /** The moment of signing, in milliseconds. */
  readonly now: number;
}

/** RFC 3986's unreserved set is left alone; every other byte of the UTF-8 is `%XX`, upper case. */
export function sigV4Encode(value: string, keepSlash = false): string {
  let out = '';
  for (const byte of new TextEncoder().encode(value)) {
    const ch = String.fromCharCode(byte);
    if ((byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a) || (byte >= 0x30 && byte <= 0x39) || ch === '-' || ch === '_' || ch === '.' || ch === '~' || (keepSlash && ch === '/')) {
      out += ch;
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
    }
  }
  return out;
}

/** The path as it goes on the wire: each segment encoded once, `/` kept. */
export function sigV4WirePath(path: string): string {
  if (!path.startsWith('/')) throw new RangeError('a SigV4 path starts with /');
  return sigV4Encode(path, true);
}

/** The canonical query: each name and value encoded, sorted by name, then by value. */
function canonicalQuery(query: readonly (readonly [string, string])[]): string {
  return query
    .map(([k, v]) => [sigV4Encode(k), sigV4Encode(v)] as const)
    .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

/** A header's value as SigV4 reads it: trimmed, and runs of spaces collapsed to one. */
function canonicalValue(value: string): string {
  return value.trim().replace(/ +/g, ' ');
}

/** Lower-cased, sorted headers with `host`; refused when a name repeats in another case or holds a line break. */
function canonicalHeaders(host: string, headers: Readonly<Record<string, string>>): [string, string][] {
  const out = new Map<string, string>([['host', host]]);
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (out.has(lower)) throw new RangeError('a header named twice');
    if (/[\r\n]/.test(value) || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(lower)) throw new RangeError('a header that cannot be signed');
    out.set(lower, value);
  }
  return [...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

const enc = (s: string) => new TextEncoder().encode(s);
const toHex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** SHA-256 of `body` as hex: a request's payload hash. */
export async function sigV4PayloadHash(body: string | Uint8Array): Promise<string> {
  const data = typeof body === 'string' ? enc(body) : body;
  return toHex(await crypto.subtle.digest('SHA-256', data as BufferSource));
}

async function hmac(key: Uint8Array | ArrayBuffer, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc(data));
}

/** `YYYYMMDDTHHMMSSZ` for `now`. */
export function sigV4Date(now: number): string {
  return new Date(now).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** What signing produced, each stage named as AWS's vectors name it, so a test can hold every stage. */
export interface SigV4Signed {
  readonly canonicalRequest: string;
  readonly stringToSign: string;
  readonly signature: string;
}

async function sign(
  req: SigV4Request,
  query: readonly (readonly [string, string])[],
  headers: [string, string][],
  payloadHash: string,
): Promise<SigV4Signed> {
  const amzDate = sigV4Date(req.now);
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${req.region}/${req.service}/aws4_request`;
  const canonicalRequest = [
    req.method.toUpperCase(),
    sigV4WirePath(req.path),
    canonicalQuery(query),
    headers.map(([n, v]) => `${n}:${canonicalValue(v)}\n`).join(''),
    headers.map(([n]) => n).join(';'),
    payloadHash,
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sigV4PayloadHash(canonicalRequest)].join('\n');
  let key: ArrayBuffer = await hmac(enc(`AWS4${req.credentials.secretAccessKey}`), day);
  for (const part of [req.region, req.service, 'aws4_request']) key = await hmac(key, part);
  const signature = toHex(await hmac(key, stringToSign));
  return { canonicalRequest, stringToSign, signature };
}

/**
 * Sign a request in its headers. Answers the URL to send it to and every header to send, `Authorization`,
 * `X-Amz-Date` and (with a session token) `X-Amz-Security-Token` among them. `payloadHash` is the body's
 * SHA-256 as hex, or {@link SIGV4_UNSIGNED_PAYLOAD}; `contentSha256` adds it as `X-Amz-Content-Sha256`,
 * which S3 requires and the generic suite does not send.
 */
export async function signSigV4Headers(
  req: SigV4Request,
  options: { payloadHash: string; contentSha256?: boolean },
): Promise<SigV4Signed & { url: string; headers: Record<string, string> }> {
  const extra: Record<string, string> = { ...(req.headers ?? {}), 'x-amz-date': sigV4Date(req.now) };
  if (options.contentSha256) extra['x-amz-content-sha256'] = options.payloadHash;
  if (req.credentials.sessionToken !== undefined) extra['x-amz-security-token'] = req.credentials.sessionToken;
  const headers = canonicalHeaders(req.host, extra);
  const query = req.query ?? [];
  const signed = await sign(req, query, headers, options.payloadHash);
  const scope = `${sigV4Date(req.now).slice(0, 8)}/${req.region}/${req.service}/aws4_request`;
  const authorization = `AWS4-HMAC-SHA256 Credential=${req.credentials.accessKeyId}/${scope}, SignedHeaders=${headers.map(([n]) => n).join(';')}, Signature=${signed.signature}`;
  const out = Object.fromEntries(headers.filter(([n]) => n !== 'host'));
  out.authorization = authorization;
  return { ...signed, url: urlOf(req.host, req.path, query), headers: out };
}

/**
 * Presign a link (SigV4 in the query): the URL a browser sends `method` to, for `expiresInSeconds`.
 * Every header in `req.headers` is signed, so the client must send each with exactly that value. The
 * payload is not signed ({@link SIGV4_UNSIGNED_PAYLOAD}) unless a hash is given. With a session token the token rides in the query as `X-Amz-Security-Token`,
 * inside the signature, as S3 takes it.
 */
export async function presignSigV4(
  req: SigV4Request,
  options: { expiresInSeconds: number; payloadHash?: string },
): Promise<SigV4Signed & { url: string }> {
  if (!Number.isInteger(options.expiresInSeconds) || options.expiresInSeconds < 1 || options.expiresInSeconds > 604_800) {
    throw new RangeError('a presigned link lives 1 second to 7 days');
  }
  const headers = canonicalHeaders(req.host, req.headers ?? {});
  const amzDate = sigV4Date(req.now);
  const auth: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${req.credentials.accessKeyId}/${amzDate.slice(0, 8)}/${req.region}/${req.service}/aws4_request`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(options.expiresInSeconds)],
    ...(req.credentials.sessionToken !== undefined ? [['X-Amz-Security-Token', req.credentials.sessionToken] as [string, string]] : []),
    ['X-Amz-SignedHeaders', headers.map(([n]) => n).join(';')],
  ];
  const query = [...(req.query ?? []), ...auth];
  const signed = await sign(req, query, headers, options.payloadHash ?? SIGV4_UNSIGNED_PAYLOAD);
  return { ...signed, url: `${urlOf(req.host, req.path, query)}&X-Amz-Signature=${signed.signature}` };
}

function urlOf(host: string, path: string, query: readonly (readonly [string, string])[]): string {
  const q = canonicalQuery(query);
  return `https://${host}${sigV4WirePath(path)}${q === '' ? '' : `?${q}`}`;
}
