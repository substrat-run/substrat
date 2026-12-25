import {
  SOURCE_UPLOAD_DEFAULT_REGION,
  presignSigV4,
  sigV4PayloadHash,
  signSigV4Headers,
  SIGV4_EMPTY_PAYLOAD,
  sourceUploadAnswerOf,
  type ResolvedItem,
  type SigV4Credentials,
  type SourceUploadAnswer,
  type SourceUploadCall,
  type SourceUploadCallRefusal,
} from '@substrat-run/contracts';
import { parseS3Xml, xmlChild, xmlChildren, type XmlElement } from './s3-xml.js';

/**
 * The platform signs an upload (#4315, `docs/rfc/source-item-presign.md` §11 Q2, §17's proposal steps
 * 1 and 2): the same answers a connector's `upload` hooks gave, made by the platform as the connection,
 * so the relay does not change and the key reaches no app code.
 *
 * - `parts` presigns each part (or the single `PUT`) with the platform's signer, for `PUT` and nothing
 *   else, with the length, the type, `If-None-Match` and the checksum signed as the relay asks. No call.
 * - `start`, `status`, `complete` and `abort` are CreateMultipartUpload, `HEAD` or ListParts,
 *   CompleteMultipartUpload and AbortMultipartUpload, each signed in its headers and sent through
 *   `send`, the platform's egress hop (D-46), to the connection's typed host and nowhere else (D-98).
 *
 * Every request is bounded: no redirect followed (a 3xx is a provider that did not answer), a time
 * limit, and at most {@link SOURCE_UPLOAD_S3_MAX_ANSWER_BYTES} of answer read. The XML is read strictly
 * (`s3-xml.ts`), and a CompleteMultipartUpload that answers 200 with an `<Error>` body, as S3 may once
 * it has started sending, is read as the error it is.
 *
 * The secret is HMAC key material inside the signer and nothing else: it is in no answer, no use
 * recorded on the connection, no thrown message. A failure is recorded by class only ({@link
 * PlatformS3Use}), never the server's text, which can echo a key.
 */

/** The most of one answer the platform reads: a ListParts page of 1 000 parts fits well inside it. */
export const SOURCE_UPLOAD_S3_MAX_ANSWER_BYTES = 1024 * 1024;
/** The time one provider call may take, its answer read included. */
export const SOURCE_UPLOAD_S3_TIMEOUT_MS = 10_000;
/** ListParts answers at most 1 000 parts a page, and an upload has at most 10 000. */
const MAX_LIST_PAGES = 11;

/** Where the calls go and what they are signed with, from the platform's own record of the connection. */
export interface PlatformS3Target {
  /** The connection's typed host (D-98). */
  typedHost: string;
  urlStyle: 'path' | 'virtual-hosted';
  bucket: string;
  /** The binding's prefix: an item id is a key relative to it, as every change of the binding names it. */
  prefix: string;
  /** Empty signs for {@link SOURCE_UPLOAD_DEFAULT_REGION}. */
  region: string;
  credentials: SigV4Credentials;
}

/** One request through the platform's egress hop. Handed a request that follows no redirect. */
export type PlatformS3Send = (request: Request) => Promise<Response>;

/** What a call came to, for the connection's uses: a class, never the server's text or anything signed. */
export type PlatformS3Use = { ok: true } | { ok: false; error: string };

export interface PlatformS3Options {
  send: PlatformS3Send;
  /** The platform's clock, in milliseconds. */
  now(): number;
  timeoutMs?: number;
  maxAnswerBytes?: number;
  /** Each provider call's outcome, for `recordConnectionUse`. */
  onUse?(use: PlatformS3Use): void;
}

type Answered<Op extends SourceUploadCall['op']> = { ok: true; answer: SourceUploadAnswer<Op> } | { ok: false };

/** The host links and calls go to: the typed host, or `<bucket>.<typed host>` in virtual-hosted style. */
export function platformS3Host(target: Pick<PlatformS3Target, 'typedHost' | 'urlStyle' | 'bucket'>): string {
  const host = target.typedHost.toLowerCase();
  return target.urlStyle === 'path' ? host : `${target.bucket}.${host}`;
}

interface Exchange {
  status: number;
  headers: Headers;
  text: string;
}

/** Why an exchange gave nothing to read: the class recorded, and the refusal it answers. */
class Failed {
  constructor(
    readonly error: string,
    readonly refused: SourceUploadCallRefusal,
  ) {}
}

/** Read at most `max` bytes of `body`, or null when it holds more. */
async function bounded(body: ReadableStream<Uint8Array> | null, max: number): Promise<string | null> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(all);
}

/** The platform's half of one connection's upload calls: `call`, with the answers a connector's hooks gave. */
export function platformS3UploadCalls(target: PlatformS3Target, options: PlatformS3Options) {
  const host = platformS3Host(target);
  const region = target.region === '' ? SOURCE_UPLOAD_DEFAULT_REGION : target.region;
  const pathOf = (key: string) => (target.urlStyle === 'path' ? `/${target.bucket}/${key}` : `/${key}`);
  const itemIdOf = (key: string) => (target.prefix === '' ? key : key.startsWith(`${target.prefix}/`) ? key.slice(target.prefix.length + 1) : key);
  const use = (u: PlatformS3Use) => {
    try {
      options.onUse?.(u);
    } catch {
      // Recording a use never fails the call.
    }
  };
  const credentialUsable =
    target.credentials.accessKeyId !== '' && !target.credentials.accessKeyId.includes('/') && target.credentials.secretAccessKey !== '' && /^[a-z0-9-]{1,32}$/.test(region);

  /** One signed call. Throws {@link Failed} for anything that is not an answer the caller reads. */
  async function exchange(method: string, key: string, query: [string, string][], headers: Record<string, string>, body?: string): Promise<Exchange> {
    const payloadHash = body === undefined ? SIGV4_EMPTY_PAYLOAD : await sigV4PayloadHash(body);
    const signed = await signSigV4Headers(
      { method, host, path: pathOf(key), query, headers, credentials: target.credentials, region, service: 's3', now: options.now() },
      { payloadHash, contentSha256: true },
    );
    let response: Response;
    const signal = AbortSignal.timeout(options.timeoutMs ?? SOURCE_UPLOAD_S3_TIMEOUT_MS);
    try {
      response = await options.send(new Request(signed.url, { method, headers: signed.headers, ...(body !== undefined ? { body } : {}), redirect: 'manual', signal }));
    } catch {
      throw new Failed('the storage did not answer', 'unreachable');
    }
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => {});
      throw new Failed('the storage redirected, which the platform does not follow', 'unreachable');
    }
    let text: string | null;
    try {
      text = method === 'HEAD' ? '' : await bounded(response.body, options.maxAnswerBytes ?? SOURCE_UPLOAD_S3_MAX_ANSWER_BYTES);
    } catch {
      throw new Failed('the storage did not finish answering', 'unreachable');
    }
    if (text === null) throw new Failed('the storage answered more than the platform reads', 'unreachable');
    if (response.status === 401 || response.status === 403) throw new Failed(`the storage refused the credential (HTTP ${response.status})`, 'credential');
    return { status: response.status, headers: response.headers, text };
  }

  const failedAt = (status: number): never => {
    throw new Failed(`the storage answered HTTP ${status}`, 'unreachable');
  };
  const notS3 = (): never => {
    throw new Failed("the storage's answer is not S3's", 'unreachable');
  };
  const xml = (text: string, root: string): XmlElement => {
    const parsed = parseS3Xml(text);
    return parsed && parsed.name === root ? parsed : notS3();
  };
  const errorCodeOf = (text: string): string | null => {
    const parsed = parseS3Xml(text);
    return parsed?.name === 'Error' ? (xmlChild(parsed, 'Code')?.text ?? null) : null;
  };
  const int = (el: XmlElement | undefined, min: number, max: number): number => {
    const n = el && /^[0-9]{1,16}$/.test(el.text) ? Number(el.text) : NaN;
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : notS3();
  };

  async function head(key: string): Promise<ResolvedItem | null> {
    const r = await exchange('HEAD', key, [], {});
    if (r.status === 404) return null;
    if (r.status !== 200) return failedAt(r.status);
    const length = r.headers.get('content-length');
    const size = length !== null && /^[0-9]{1,16}$/.test(length) ? Number(length) : null;
    const contentType = r.headers.get('content-type');
    const etag = r.headers.get('etag');
    return {
      itemId: itemIdOf(key),
      path: key,
      size,
      contentType: contentType && contentType.length <= 255 ? contentType : null,
      etag: etag && etag.length <= 256 ? etag : null,
    };
  }

  async function listParts(key: string, uploadId: string): Promise<{ number: number; size: number; etag: string }[]> {
    const parts: { number: number; size: number; etag: string }[] = [];
    let marker = 0;
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const query: [string, string][] = [['uploadId', uploadId], ...(marker > 0 ? [['part-number-marker', String(marker)] as [string, string]] : [])];
      const r = await exchange('GET', key, query, {});
      if (r.status === 404) throw new Failed('the storage has no such upload', 'incomplete');
      if (r.status !== 200) return failedAt(r.status);
      const root = xml(r.text, 'ListPartsResult');
      for (const p of xmlChildren(root, 'Part')) {
        const etag = xmlChild(p, 'ETag')?.text ?? '';
        if (etag === '' || etag.length > 256) notS3();
        parts.push({ number: int(xmlChild(p, 'PartNumber'), 1, 10_000), size: int(xmlChild(p, 'Size'), 0, 5 * 1024 ** 4), etag });
      }
      const truncated = xmlChild(root, 'IsTruncated')?.text;
      if (truncated !== 'true') return parts;
      const next = int(xmlChild(root, 'NextPartNumberMarker'), 1, 10_000);
      if (next <= marker || parts.length > 10_000) notS3();
      marker = next;
    }
    return notS3();
  }

  async function run(request: SourceUploadCall): Promise<unknown> {
    switch (request.op) {
      case 'start': {
        if (request.plan.kind === 'single') return { ok: true, uploadId: null };
        const r = await exchange('POST', request.key, [['uploads', '']], { 'content-type': request.contentType });
        if (r.status !== 200) return failedAt(r.status);
        const uploadId = xmlChild(xml(r.text, 'InitiateMultipartUploadResult'), 'UploadId')?.text ?? '';
        if (uploadId === '' || uploadId.length > 1024) notS3();
        return { ok: true, uploadId };
      }
      case 'parts': {
        const now = options.now();
        const expiresAt = new Date(now + request.expiresInSeconds * 1000).toISOString();
        const parts = [];
        for (const p of request.parts) {
          const headers: Record<string, string> = { 'content-length': String(p.size) };
          if (request.uploadId === null) {
            headers['content-type'] = request.contentType;
            if (request.ifNoneMatch) headers['if-none-match'] = '*';
          }
          if (p.sha256 !== undefined) headers['x-amz-checksum-sha256'] = p.sha256;
          const query: [string, string][] = request.uploadId === null ? [] : [['partNumber', String(p.number)], ['uploadId', request.uploadId]];
          // The method is signed: a part or a single upload is a PUT, and a link for it does nothing else.
          const signed = await presignSigV4(
            { method: 'PUT', host, path: pathOf(request.key), query, headers, credentials: target.credentials, region, service: 's3', now },
            { expiresInSeconds: request.expiresInSeconds },
          );
          parts.push({ number: p.number, url: signed.url, expiresAt });
        }
        return { ok: true, parts };
      }
      case 'status':
        if (request.uploadId === null) return { ok: true, single: await head(request.key) };
        return { ok: true, parts: await listParts(request.key, request.uploadId) };
      case 'complete': {
        const body = `<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${request.parts
          .map((p) => `<Part><PartNumber>${p.number}</PartNumber><ETag>${p.etag.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</ETag></Part>`)
          .join('')}</CompleteMultipartUpload>`;
        const r = await exchange('POST', request.key, [['uploadId', request.uploadId]], { 'content-type': 'application/xml', ...(request.ifNoneMatch ? { 'if-none-match': '*' } : {}) }, body);
        const refusalOf = (code: string | null): SourceUploadCallRefusal | null => {
          if (code === 'PreconditionFailed') return 'exists';
          if (code === 'InvalidPart' || code === 'InvalidPartOrder' || code === 'EntityTooSmall' || code === 'NoSuchUpload') return 'incomplete';
          if (code === 'AccessDenied' || code === 'SignatureDoesNotMatch' || code === 'InvalidAccessKeyId') return 'credential';
          return null;
        };
        if (r.status === 412) return { ok: false, refused: 'exists' };
        if (r.status === 404) return { ok: false, refused: 'incomplete' };
        if (r.status !== 200) return { ok: false, refused: refusalOf(errorCodeOf(r.text)) ?? failedAt(r.status) };
        // S3 may answer 200 and then an error, once it has started sending: the body decides.
        const parsed = parseS3Xml(r.text);
        if (parsed?.name === 'Error') return { ok: false, refused: refusalOf(xmlChild(parsed, 'Code')?.text ?? null) ?? notS3() };
        if (parsed?.name !== 'CompleteMultipartUploadResult') notS3();
        const resolved = await head(request.key);
        return resolved ? { ok: true, resolved } : notS3();
      }
      case 'abort': {
        const r = await exchange('DELETE', request.key, [['uploadId', request.uploadId]], {});
        // Idempotent: an upload already gone is answered ok.
        if (r.status === 204 || r.status === 200 || r.status === 404) return { ok: true };
        return failedAt(r.status);
      }
    }
  }

  return {
    host,
    async call<Op extends SourceUploadCall['op']>(request: Extract<SourceUploadCall, { op: Op }>): Promise<Answered<Op>> {
      if (!credentialUsable) {
        use({ ok: false, error: 'the connection holds no usable key for its storage' });
        return { ok: true, answer: { ok: false, refused: 'credential' } as SourceUploadAnswer<Op> };
      }
      try {
        const answer = sourceUploadAnswerOf(request.op, await run(request)) as SourceUploadAnswer<Op>;
        if (request.op !== 'parts') use({ ok: true });
        return { ok: true, answer };
      } catch (e) {
        if (e instanceof Failed) {
          use({ ok: false, error: `upload ${request.op}: ${e.error}` });
          return { ok: true, answer: { ok: false, refused: e.refused } as SourceUploadAnswer<Op> };
        }
        // Nothing of the error is kept: it could carry a signed URL.
        use({ ok: false, error: `upload ${request.op}: the platform could not make the call` });
        return { ok: false };
      }
    },
  };
}
