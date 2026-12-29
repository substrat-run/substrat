import {
  SOURCE_SIGNING_DEFAULT_REGION,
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
  sourceReadLinkHost,
} from '@substrat-run/contracts';
import { parseS3Xml, xmlChild, xmlChildren, type XmlElement } from './s3-xml.js';
import { sendToTypedHost, type TypedHostSender } from './typed-host-fetch.js';

/**
 * The platform signs an upload (#4315, `docs/rfc/source-item-presign.md` §11 Q2, §17's proposal steps
 * 1 and 2): the same answers a connector's `upload` hooks gave, made by the platform as the connection,
 * so the relay does not change and the key reaches no app code.
 *
 * - `parts` presigns each part (or the single `PUT`) with the platform's signer, for `PUT` and nothing
 *   else, with the length, the type, `If-None-Match` and the checksum signed as the relay asks. No call.
 * - `start`, `status`, `complete` and `abort` are CreateMultipartUpload, `HEAD` or ListParts,
 *   CompleteMultipartUpload and AbortMultipartUpload, each signed in its headers and sent by
 *   `sendToTypedHost` (`typed-host-fetch.ts`), the one path the platform's own code reaches a typed host
 *   by, which the header check takes too: to the connection's typed host and nowhere else (D-98).
 *
 * Every request is bounded: no redirect followed (a 3xx is a provider that did not answer), one
 * deadline over the send and the answer's read that holds even when the runtime ignores the signal,
 * and at most {@link SOURCE_UPLOAD_S3_MAX_ANSWER_BYTES} of answer read. The XML is read strictly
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
  /** Empty signs for {@link SOURCE_SIGNING_DEFAULT_REGION}. */
  region: string;
  credentials: SigV4Credentials;
}


/** What a call came to, for the connection's uses: a class, never the server's text or anything signed. */
export type PlatformS3Use =
  | { ok: true }
  /** `step` is the call that failed and `status` the HTTP status the storage answered, when it answered one. */
  | { ok: false; error: string; step: PlatformS3Step; status?: number };

/** The step a use belongs to: the five of an upload, `parts` being the one that only signs. */
export type PlatformS3Step = SourceUploadCall['op'];

export interface PlatformS3Options extends TypedHostSender {
  /** The platform's clock, in milliseconds. */
  now(): number;
  timeoutMs?: number;
  maxAnswerBytes?: number;
  /** Each provider call's outcome, for `recordConnectionUse`. */
  onUse?(use: PlatformS3Use): void;
}

type Answered<Op extends SourceUploadCall['op']> = { ok: true; answer: SourceUploadAnswer<Op> } | { ok: false };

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
    /** The HTTP status the storage answered, when it did. */
    readonly status?: number,
  ) {}
}

/** What each way a send gave nothing is recorded as: a class, never the runtime's text. */
const FAILURES = {
  refused: 'the storage is not the connection\'s own typed host',
  redirected: 'the storage redirected, which the platform does not follow',
  'too-large': 'the storage answered more than the platform reads',
  unreachable: 'the storage did not answer in time',
} as const;

/** The platform's half of one connection's upload calls: `call`, with the answers a connector's hooks gave. */
export function platformS3UploadCalls(target: PlatformS3Target, options: PlatformS3Options) {
  const host = sourceReadLinkHost(target.typedHost, target.urlStyle, target.bucket);
  const region = target.region === '' ? SOURCE_SIGNING_DEFAULT_REGION : target.region;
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
    const sent = await sendToTypedHost(
      options,
      new URL(signed.url),
      { method, headers: signed.headers, ...(body !== undefined ? { body } : {}) },
      { host, timeoutMs: options.timeoutMs ?? SOURCE_UPLOAD_S3_TIMEOUT_MS, maxAnswerBytes: method === 'HEAD' ? 0 : (options.maxAnswerBytes ?? SOURCE_UPLOAD_S3_MAX_ANSWER_BYTES) },
    );
    if (!sent.ok) throw new Failed(FAILURES[sent.failure], 'unreachable');
    const response = sent;
    if (response.status === 401 || response.status === 403) {
      const { status } = response;
      // The same status is a clock more than the storage's tolerance off (S3 servers hold 15 minutes), which
      // says nothing of the key, and a page of HTML from a proxy in front of the storage, which no S3 server
      // writes. Neither is the credential refused; an error document or no body at all still is.
      if (errorCodeOf(response.text) === 'RequestTimeTooSkewed') throw new Failed(`the storage judged the request's time too far from its own clock (HTTP ${status})`, 'unreachable', status);
      if (/^\s*<(!doctype\s+html|html[\s>])/i.test(response.text)) throw new Failed(`a page of HTML answered, not the storage (HTTP ${status})`, 'unreachable', status);
      throw new Failed(`the storage refused the credential (HTTP ${status})`, 'credential', status);
    }
    return { status: response.status, headers: response.headers, text: response.text };
  }

  const failedAt = (status: number): never => {
    throw new Failed(`the storage answered HTTP ${status}`, 'unreachable', status);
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
  const refusalOf = (code: string | null): SourceUploadCallRefusal | null => {
    // A concurrent conditional write to the same key (409 ConditionalRequestConflict): another writer took it.
    if (code === 'PreconditionFailed' || code === 'ConditionalRequestConflict') return 'exists';
    if (code === 'InvalidPart' || code === 'InvalidPartOrder' || code === 'EntityTooSmall' || code === 'NoSuchUpload') return 'incomplete';
    if (code === 'AccessDenied' || code === 'SignatureDoesNotMatch' || code === 'InvalidAccessKeyId') return 'credential';
    return null;
  };
  /**
   * A refusal an error body names: a refused credential is recorded as a failed use, with a fixed text and
   * the refusal unchanged, so a connection in error is not noted as healthy by it; 'exists' and
   * 'incomplete' say the storage worked and stay a successful use.
   */
  const refusalFromBody = (code: string | null, status: number): SourceUploadCallRefusal | null => {
    const refused = refusalOf(code);
    if (refused === 'credential') throw new Failed('the storage refused the credential (an error answer)', 'credential', status);
    return refused;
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
        // Judged by content, not by the root's name: a server may name it `InitiateMultipartUpload`, and a
        // client reading the upload id does not judge the name either. What it must be is XML this reader
        // takes, not an error (S3 may answer 200 and then an error), with exactly one UploadId child.
        const parsed = parseS3Xml(r.text);
        if (parsed === null) return notS3();
        if (parsed.name === 'Error') {
          // Only a refused credential means something to a person who is just starting: 'exists' or 'incomplete' would say something false.
          refusalFromBody(xmlChild(parsed, 'Code')?.text ?? null, r.status);
          return notS3();
        }
        // Another S3 document (a page of parts, a list of uploads) carries an UploadId too: it is not this answer.
        if (parsed.children.some((child) => child.name === 'Part' || child.name === 'Upload' || child.name === 'IsTruncated')) return notS3();
        const ids = xmlChildren(parsed, 'UploadId');
        const uploadId = ids.length === 1 ? ids[0]!.text : '';
        // Printable ASCII without a space, as the storage wrote it: the id goes into every part's link and our records.
        if (!/^[\x21-\x7e]{1,1024}$/.test(uploadId)) notS3();
        return { ok: true, uploadId };
      }
      case 'parts': {
        // One instant for every link and its expiry, floored to the second: X-Amz-Date carries whole
        // seconds, and the judge holds expiresAt to exactly X-Amz-Date + X-Amz-Expires.
        const now = Math.floor(options.now() / 1000) * 1000;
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
        if (r.status === 412) return { ok: false, refused: 'exists' };
        if (r.status === 404) return { ok: false, refused: 'incomplete' };
        if (r.status !== 200) return { ok: false, refused: refusalFromBody(errorCodeOf(r.text), r.status) ?? failedAt(r.status) };
        // S3 may answer 200 and then an error, once it has started sending: the body decides.
        const parsed = parseS3Xml(r.text);
        if (parsed?.name === 'Error') return { ok: false, refused: refusalFromBody(xmlChild(parsed, 'Code')?.text ?? null, r.status) ?? notS3() };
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
        use({ ok: false, error: 'the connection holds no usable key for its storage', step: request.op });
        return { ok: true, answer: { ok: false, refused: 'credential' } as SourceUploadAnswer<Op> };
      }
      try {
        const answer = sourceUploadAnswerOf(request.op, await run(request)) as SourceUploadAnswer<Op>;
        if (request.op !== 'parts') use({ ok: true });
        return { ok: true, answer };
      } catch (e) {
        if (e instanceof Failed) {
          use({ ok: false, error: `upload ${request.op}: ${e.error}`, step: request.op, ...(e.status !== undefined ? { status: e.status } : {}) });
          return { ok: true, answer: { ok: false, refused: e.refused } as SourceUploadAnswer<Op> };
        }
        // Nothing of the error is kept: it could carry a signed URL.
        use({ ok: false, error: `upload ${request.op}: the platform could not make the call`, step: request.op });
        return { ok: false };
      }
    },
  };
}
