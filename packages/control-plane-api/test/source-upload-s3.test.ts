import { describe, expect, it, vi } from 'vitest';
import {
  judgeSourceUploadLink,
  platformActorId,
  presignSigV4,
  sigV4PayloadHash,
  signSigV4Headers,
  type Connection,
  type FileSourceChange,
  type ProviderUploadLimits,
  type ScopeId,
  type SourceUploadCall,
  type SourceUploadRedeemed,
  type SourceUploadSettleBody,
  type SourceUploadStep,
  type TenantId,
} from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { platformS3UploadCalls, relaySourceUpload, type PlatformS3Target, type PlatformS3Use, type SourceUploadPrepared, type TypedHostFetch } from '../src/index.js';
import { parseS3Xml } from '../src/s3-xml.js';

/**
 * #4315 (docs/rfc/source-item-presign.md §17, proposal steps 1 to 3): the platform signs an upload and
 * makes its five provider calls itself. The provider is an S3 server in memory that VERIFIES SigV4 as S3
 * does (it recomputes each signature from the request it received), so a link replayed with another
 * method or another length is refused here as it would be there.
 */
const NOW = Date.parse('2026-12-25T12:00:00Z');
/** A clock off the whole second, as production's is: a whole-second clock hid a link whose expiry disagreed with its own X-Amz-Date. */
const NOW_MS = NOW + 437;
const SECRET = 'S3CR3T/k+ey-0123456789abcdefABCDEF';
const TOKEN = 'session/token+1';
const KEY_ID = 'AKIDPLATFORM';
const MiB = 1024 * 1024;
const PLATFORM = ['substrat.test'];

type Mode = { conditionalCreate?: boolean; completeAs?: 'ok' | '200-error' | '200-error-precondition' | '200-error-credential' | '400-credential' | '200-garbage' | '409-conflict' | 412 | 403 | 500; redirect?: boolean; huge?: boolean; doctype?: boolean; down?: boolean; pageSize?: number; startAnswer?: { status?: number; body: string } };

/** An S3-compatible server: objects, multipart uploads, every request's SigV4 checked against the key it was given. */
class SigningS3 {
  objects = new Map<string, { size: number; etag: string; contentType: string }>();
  uploads = new Map<string, { key: string; parts: Map<number, { size: number; etag: string }> }>();
  seen: { method: string; url: string; headers: Record<string, string>; body: string }[] = [];
  next = 0;
  constructor(
    readonly host: string,
    readonly pathPrefix: string,
    readonly mode: Mode = {},
  ) {}

  private keyOf(url: URL): string {
    const path = decodeURIComponent(url.pathname);
    return path.slice(this.pathPrefix.length);
  }

  /** Verify a request's SigV4 as S3 would, in the headers or the query. */
  private async verified(method: string, url: URL, headers: Headers, body: string): Promise<boolean> {
    const q = [...url.searchParams];
    const path = decodeURIComponent(url.pathname);
    if (url.searchParams.has('X-Amz-Signature')) {
      const signedNames = (url.searchParams.get('X-Amz-SignedHeaders') ?? '').split(';').filter((h) => h !== 'host');
      const date = url.searchParams.get('X-Amz-Date')!;
      const now = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +date.slice(9, 11), +date.slice(11, 13), +date.slice(13, 15));
      const expires = Number(url.searchParams.get('X-Amz-Expires'));
      const token = url.searchParams.get('X-Amz-Security-Token');
      const own = q.filter(([k]) => !k.startsWith('X-Amz-'));
      const resigned = await presignSigV4(
        {
          method,
          host: url.host,
          path,
          query: own,
          headers: Object.fromEntries(signedNames.map((n) => [n, headers.get(n) ?? ''])),
          credentials: { accessKeyId: KEY_ID, secretAccessKey: SECRET, ...(token ? { sessionToken: token } : {}) },
          region: 'eu-test-1',
          service: 's3',
          now,
        },
        { expiresInSeconds: expires },
      );
      return new URL(resigned.url).searchParams.get('X-Amz-Signature') === url.searchParams.get('X-Amz-Signature');
    }
    const auth = headers.get('authorization') ?? '';
    const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/eu-test-1\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(auth);
    if (!m || m[1] !== KEY_ID) return false;
    if (headers.get('x-amz-content-sha256') !== (await sigV4PayloadHash(body))) return false;
    const date = headers.get('x-amz-date')!;
    const now = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +date.slice(9, 11), +date.slice(11, 13), +date.slice(13, 15));
    const names = m[3]!.split(';').filter((h) => !['host', 'x-amz-date', 'x-amz-content-sha256', 'x-amz-security-token'].includes(h));
    const token = headers.get('x-amz-security-token');
    const resigned = await signSigV4Headers(
      {
        method,
        host: url.host,
        path,
        query: q,
        headers: Object.fromEntries(names.map((n) => [n, headers.get(n) ?? ''])),
        credentials: { accessKeyId: KEY_ID, secretAccessKey: SECRET, ...(token ? { sessionToken: token } : {}) },
        region: 'eu-test-1',
        service: 's3',
        now,
      },
      { payloadHash: headers.get('x-amz-content-sha256')!, contentSha256: true },
    );
    return resigned.signature === m[4];
  }

  private xml(status: number, body: string): Response {
    return new Response(body, { status, headers: { 'content-type': 'application/xml' } });
  }

  /** The browser, sending bytes on a link the platform handed it. */
  async browser(method: string, link: string, headers: Record<string, string>, size: number): Promise<number> {
    return (await this.serve(new Request(link, { method, headers: { ...headers, 'content-length': String(size) } }), size)).status;
  }

  /** The platform's own fetch ends here, after `sendToTypedHost` admitted the host. */
  fetch: TypedHostFetch = (url, init) => this.serve(new Request(url, init));

  private async serve(request: Request, bytes?: number): Promise<Response> {
    const url = new URL(request.url);
    const body = bytes === undefined ? await request.text() : '';
    this.seen.push({ method: request.method, url: request.url, headers: Object.fromEntries(request.headers), body });
    if (this.mode.down) throw new TypeError('connect ECONNREFUSED');
    if (url.host !== this.host) return this.xml(400, '<Error><Code>WrongHost</Code></Error>');
    if (this.mode.redirect) return new Response(null, { status: 301, headers: { location: 'https://elsewhere.example.org/' } });
    if (!(await this.verified(request.method, url, request.headers, body))) return this.xml(403, '<Error><Code>SignatureDoesNotMatch</Code></Error>');
    const key = this.keyOf(url);
    const uploadId = url.searchParams.get('uploadId');
    if (request.method === 'HEAD') {
      const o = this.objects.get(key);
      return o ? new Response(null, { status: 200, headers: { 'content-length': String(o.size), 'content-type': o.contentType, etag: o.etag } }) : new Response(null, { status: 404 });
    }
    if (request.method === 'PUT') {
      if (uploadId === null) {
        if (request.headers.get('if-none-match') === '*' && this.objects.has(key)) return this.xml(412, '<Error><Code>PreconditionFailed</Code></Error>');
        this.objects.set(key, { size: bytes!, etag: `"put-${bytes}"`, contentType: request.headers.get('content-type') ?? 'binary/octet-stream' });
      } else {
        const n = Number(url.searchParams.get('partNumber'));
        this.uploads.get(uploadId)!.parts.set(n, { size: bytes!, etag: `"p${n}"` });
      }
      return new Response(null, { status: 200 });
    }
    if (request.method === 'POST' && url.searchParams.has('uploads')) {
      if (this.mode.startAnswer) return this.xml(this.mode.startAnswer.status ?? 200, this.mode.startAnswer.body);
      const id = `up/${++this.next}+x`;
      this.uploads.set(id, { key, parts: new Map() });
      return this.xml(200, `<?xml version="1.0" encoding="UTF-8"?>\n<InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>archive</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (request.method === 'GET' && uploadId !== null) {
      if (this.mode.huge) return this.xml(200, `<ListPartsResult>${'<Part></Part>'.repeat(200_000)}</ListPartsResult>`);
      if (this.mode.doctype) return this.xml(200, '<!DOCTYPE x [<!ENTITY e "x">]><ListPartsResult><IsTruncated>false</IsTruncated></ListPartsResult>');
      const upload = this.uploads.get(uploadId);
      if (!upload) return this.xml(404, '<Error><Code>NoSuchUpload</Code></Error>');
      const all = [...upload.parts].sort(([a], [b]) => a - b);
      const marker = Number(url.searchParams.get('part-number-marker') ?? 0);
      const page = all.filter(([n]) => n > marker).slice(0, this.mode.pageSize ?? 1000);
      const truncated = all.some(([n]) => n > (page.at(-1)?.[0] ?? marker));
      return this.xml(
        200,
        `<ListPartsResult><IsTruncated>${truncated}</IsTruncated>${truncated ? `<NextPartNumberMarker>${page.at(-1)![0]}</NextPartNumberMarker>` : ''}${page
          .map(([n, p]) => `<Part><PartNumber>${n}</PartNumber><ETag>${p.etag.replace(/"/g, '&quot;')}</ETag><Size>${p.size}</Size></Part>`)
          .join('')}</ListPartsResult>`,
      );
    }
    if (request.method === 'POST' && uploadId !== null) {
      const as = this.mode.completeAs ?? 'ok';
      if (typeof as === 'number') return this.xml(as, '<Error><Code>Whatever</Code></Error>');
      if (as === '200-error') return this.xml(200, '<Error><Code>InternalError</Code><Message>We encountered an internal error.</Message></Error>');
      if (as === '200-error-precondition') return this.xml(200, '<Error><Code>PreconditionFailed</Code></Error>');
      if (as === '200-error-credential') return this.xml(200, '<Error><Code>AccessDenied</Code></Error>');
      if (as === '400-credential') return this.xml(400, '<Error><Code>InvalidAccessKeyId</Code></Error>');
      if (as === '200-garbage') return this.xml(200, 'not xml at all');
      if (as === '409-conflict') return this.xml(409, '<Error><Code>ConditionalRequestConflict</Code></Error>');
      const upload = this.uploads.get(uploadId);
      if (!upload) return this.xml(404, '<Error><Code>NoSuchUpload</Code></Error>');
      if (request.headers.get('if-none-match') === '*' && this.mode.conditionalCreate !== false && this.objects.has(key)) return this.xml(412, '<Error><Code>PreconditionFailed</Code></Error>');
      const listed = (parseS3Xml(body)?.children ?? []).map((p) => Number(p.children.find((c) => c.name === 'PartNumber')!.text));
      const size = listed.reduce((a, n) => a + upload.parts.get(n)!.size, 0);
      this.objects.set(key, { size, etag: '"mp-3"', contentType: 'video/mp4' });
      this.uploads.delete(uploadId);
      return this.xml(200, `<CompleteMultipartUploadResult><Key>${key}</Key><ETag>"mp-3"</ETag></CompleteMultipartUploadResult>`);
    }
    if (request.method === 'DELETE' && uploadId !== null) {
      if (!this.uploads.delete(uploadId)) return this.xml(404, '<Error><Code>NoSuchUpload</Code></Error>');
      return new Response(null, { status: 204 });
    }
    return this.xml(400, '<Error><Code>Unexpected</Code></Error>');
  }
}

const target = (over: Partial<PlatformS3Target> = {}): PlatformS3Target => ({
  typedHost: 'files.example.net',
  urlStyle: 'path',
  bucket: 'archive',
  prefix: 'team',
  region: 'eu-test-1',
  credentials: { accessKeyId: KEY_ID, secretAccessKey: SECRET, sessionToken: TOKEN },
  ...over,
});

function calls(mode: Mode = {}, over: Partial<PlatformS3Target> = {}) {
  const t = target(over);
  const host = t.urlStyle === 'path' ? 'files.example.net' : 'archive.files.example.net';
  const s3 = new SigningS3(host, t.urlStyle === 'path' ? '/archive/' : '/', mode);
  const uses: PlatformS3Use[] = [];
  const platform = platformS3UploadCalls(t, { fetch: s3.fetch, platformDomains: PLATFORM, now: () => NOW_MS, onUse: (u) => void uses.push(u) });
  const call = <C extends SourceUploadCall>(request: C) => platform.call(request as Extract<SourceUploadCall, { op: C['op'] }>);
  return { s3, uses, call };
}

const multipart = { kind: 'multipart', partSize: 5 * MiB, partCount: 3 } as const;

describe('the five calls, made and signed by the platform', () => {
  it.each(['path', 'virtual-hosted'] as const)('runs a multipart upload end to end in %s style: start, part links the browser uses, ListParts across pages, complete', async (urlStyle) => {
    const { s3, call } = calls({ pageSize: 2 }, { urlStyle });
    const key = 'team/in box/Ärger + 100%.mov';
    const started = await call({ op: 'start', key, size: 12 * MiB, contentType: 'video/mp4', plan: multipart });
    expect(started).toEqual({ ok: true, answer: { ok: true, uploadId: 'up/1+x' } });
    const signed = await call({ op: 'parts', key, uploadId: 'up/1+x', contentType: 'video/mp4', parts: [1, 2, 3].map((number) => ({ number, size: number < 3 ? 5 * MiB : 2 * MiB })), expiresInSeconds: 300, ifNoneMatch: false });
    if (!signed.ok || !signed.answer.ok) throw new Error('no links');
    for (const link of signed.answer.parts) {
      expect(judgeSourceUploadLink(link.url, { kind: 'part', partNumber: link.number, uploadId: 'up/1+x', typedHost: 'files.example.net', urlStyle, bucket: 'archive', key, now: NOW, expiresInSeconds: 300, answeredExpiresAt: link.expiresAt })).toMatchObject({ ok: true });
      expect(await s3.browser('PUT', link.url, {}, link.number < 3 ? 5 * MiB : 2 * MiB)).toBe(200);
    }
    expect(await call({ op: 'status', key, uploadId: 'up/1+x' })).toEqual({
      ok: true,
      answer: { ok: true, parts: [1, 2, 3].map((number) => ({ number, size: number < 3 ? 5 * MiB : 2 * MiB, etag: `"p${number}"` })) },
    });
    expect(s3.seen.filter((r) => r.method === 'GET').length).toBe(2); // two pages of two
    const done = await call({ op: 'complete', key, uploadId: 'up/1+x', parts: [1, 2, 3].map((number) => ({ number, etag: `"p${number}"` })), ifNoneMatch: true });
    expect(done).toEqual({ ok: true, answer: { ok: true, resolved: { itemId: 'in box/Ärger + 100%.mov', path: key, size: 12 * MiB, contentType: 'video/mp4', etag: '"mp-3"' } } });
    expect(s3.seen.find((r) => r.method === 'POST' && r.url.includes('uploadId'))!.headers['if-none-match']).toBe('*');
  });

  it.each([
    ['a part', 'up/1+x'],
    ['a single PUT', null],
  ] as const)('signs %s and answers its expiry from one instant, floored to the second, on a clock with milliseconds', async (_, uploadId) => {
    const { call } = calls();
    const key = 'team/a.bin';
    const signed = await call({ op: 'parts', key, uploadId, contentType: 'application/pdf', parts: [{ number: 1, size: 10 }], expiresInSeconds: 300, ifNoneMatch: uploadId === null });
    if (!signed.ok || !signed.answer.ok) throw new Error('no link');
    const link = signed.answer.parts[0]!;
    expect(new URL(link.url).searchParams.get('X-Amz-Date')).toBe('20261225T120000Z');
    expect(link.expiresAt).toBe('2026-12-25T12:05:00.000Z');
    const expect_ = { typedHost: 'files.example.net', urlStyle: 'path', bucket: 'archive', key, now: NOW_MS, expiresInSeconds: 300, answeredExpiresAt: link.expiresAt } as const;
    const judged = uploadId === null ? judgeSourceUploadLink(link.url, { ...expect_, kind: 'put', ifNoneMatch: true }) : judgeSourceUploadLink(link.url, { ...expect_, kind: 'part', partNumber: 1, uploadId });
    expect(judged).toMatchObject({ ok: true, expiresAt: link.expiresAt });
  });

  it('binds the method and the length into a link: the server refuses it for GET, DELETE or another length', async () => {
    const { s3, call } = calls();
    const key = 'team/a.bin';
    const signed = await call({ op: 'parts', key, uploadId: null, contentType: 'application/pdf', parts: [{ number: 1, size: 10 }], expiresInSeconds: 60, ifNoneMatch: true });
    if (!signed.ok || !signed.answer.ok) throw new Error('no link');
    const url = signed.answer.parts[0]!.url;
    const headers = { 'content-type': 'application/pdf', 'if-none-match': '*' };
    expect(judgeSourceUploadLink(url, { kind: 'put', ifNoneMatch: true, typedHost: 'files.example.net', urlStyle: 'path', bucket: 'archive', key, now: NOW, expiresInSeconds: 60 })).toMatchObject({ ok: true });
    expect(await s3.browser('GET', url, headers, 10)).toBe(403);
    expect(await s3.browser('DELETE', url, headers, 10)).toBe(403);
    expect(await s3.browser('PUT', url, headers, 11)).toBe(403);
    expect(await s3.browser('PUT', url, { ...headers, 'content-type': 'text/html' }, 10)).toBe(403);
    expect(await s3.browser('PUT', url, headers, 10)).toBe(200);
    expect(await s3.browser('PUT', url, headers, 10)).toBe(412); // If-None-Match: * is signed in
  });

  it('starts nothing for a single PUT, answers HEAD as the object or null, and aborts idempotently', async () => {
    const { s3, call } = calls();
    expect(await call({ op: 'start', key: 'team/a', size: 1, contentType: 'text/plain', plan: { kind: 'single' } })).toEqual({ ok: true, answer: { ok: true, uploadId: null } });
    expect(s3.seen).toEqual([]);
    expect(await call({ op: 'status', key: 'team/a', uploadId: null })).toEqual({ ok: true, answer: { ok: true, single: null } });
    s3.objects.set('team/a', { size: 3, etag: '"e"', contentType: 'text/plain' });
    expect(await call({ op: 'status', key: 'team/a', uploadId: null })).toEqual({ ok: true, answer: { ok: true, single: { itemId: 'a', path: 'team/a', size: 3, contentType: 'text/plain', etag: '"e"' } } });
    const started = await call({ op: 'start', key: 'team/b', size: 12 * MiB, contentType: 'video/mp4', plan: multipart });
    const uploadId = started.ok && started.answer.ok ? started.answer.uploadId! : '';
    expect(await call({ op: 'abort', key: 'team/b', uploadId })).toEqual({ ok: true, answer: { ok: true } });
    expect(await call({ op: 'abort', key: 'team/b', uploadId })).toEqual({ ok: true, answer: { ok: true } });
    expect(s3.uploads.size).toBe(0);
  });

  it.each<[string, Mode, string]>([
    ['a 412 at completion', { completeAs: 412 }, 'exists'],
    ['a 409 ConditionalRequestConflict, a concurrent conditional write', { completeAs: '409-conflict' }, 'exists'],
    ['a 200 whose body is a PreconditionFailed error', { completeAs: '200-error-precondition' }, 'exists'],
    ['a 200 whose body is an internal error', { completeAs: '200-error' }, 'unreachable'],
    ['a 200 whose body is not XML', { completeAs: '200-garbage' }, 'unreachable'],
    ['a 500', { completeAs: 500 }, 'unreachable'],
    ['a 403', { completeAs: 403 }, 'credential'],
  ])('reads %s as %s', async (_name, mode, refused) => {
    const { call } = calls(mode);
    const started = await call({ op: 'start', key: 'team/c', size: 12 * MiB, contentType: 'video/mp4', plan: multipart });
    const uploadId = started.ok && started.answer.ok ? started.answer.uploadId! : '';
    expect(await call({ op: 'complete', key: 'team/c', uploadId, parts: [{ number: 1, etag: '"p1"' }], ifNoneMatch: true })).toEqual({ ok: true, answer: { ok: false, refused } });
  });

  // The use a call is recorded as: a credential refusal read from an error body is a failed use with a fixed
  // text (it must not clear a connection's error), the answer unchanged; 'exists' and 'incomplete' mean the
  // storage worked and stay a successful use.
  it.each<[string, 'start' | 'complete', Mode, 'credential' | 'exists']>([
    ['a start answered 200 with an AccessDenied body', 'start', { startAnswer: { body: '<Error><Code>AccessDenied</Code></Error>' } }, 'credential'],
    ['a complete answered 200 with an AccessDenied body', 'complete', { completeAs: '200-error-credential' }, 'credential'],
    ['a complete answered 400 with an InvalidAccessKeyId body', 'complete', { completeAs: '400-credential' }, 'credential'],
    ['a complete answered 200 with a PreconditionFailed body', 'complete', { completeAs: '200-error-precondition' }, 'exists'],
  ])('records %s as the use it is', async (_name, op, mode, refused) => {
    const { call, uses } = calls(mode);
    const answer = op === 'start'
      ? await call({ op: 'start', key: 'team/c', size: 12 * MiB, contentType: 'video/mp4', plan: multipart })
      : await call({ op: 'complete', key: 'team/c', uploadId: 'up/9', parts: [{ number: 1, etag: '"p1"' }], ifNoneMatch: true });
    expect(answer).toEqual({ ok: true, answer: { ok: false, refused } });
    expect(uses.at(-1)).toEqual(refused === 'credential' ? { ok: false, error: `upload ${op}: the storage refused the credential (an error answer)`, step: op, status: expect.any(Number) } : { ok: true });
  });

  it.each<[string, Mode, string, RegExp]>([
    ['a redirect, which it does not follow', { redirect: true }, 'unreachable', /redirected/],
    ['an answer past the bound', { huge: true }, 'unreachable', /more than the platform reads/],
    ['a DOCTYPE, which XML read strictly refuses', { doctype: true }, 'unreachable', /not S3's/],
    ['a server that does not answer', { down: true }, 'unreachable', /did not answer/],
  ])('refuses %s', async (_name, mode, refused, error) => {
    const { s3, call, uses } = calls(mode);
    expect(await call({ op: 'status', key: 'team/c', uploadId: 'up/9' })).toEqual({ ok: true, answer: { ok: false, refused } });
    expect(s3.seen).toHaveLength(1);
    expect(uses).toEqual([{ ok: false, error: expect.stringMatching(error), step: 'status' }]);
  });

  // An S3-compatible server that names the root `InitiateMultipartUpload` is read by content: one UploadId
  // under a root that is not an error. What is not that is refused, and an error under 200 says what it means.
  const startWith = (body: string, status = 200) => {
    const { call } = calls({ startAnswer: { status, body } });
    return call({ op: 'start', key: 'team/c', size: 12 * MiB, contentType: 'video/mp4', plan: multipart });
  };
  it('starts an upload whose answer names the root InitiateMultipartUpload', async () => {
    const id = '5f21836c-9a1e-4c2b-8d37-0b6e1f4a7c92';
    const answer = `<?xml version="1.0" encoding="UTF-8"?>\n<InitiateMultipartUpload>\n  <Bucket>archive</Bucket>\n  <Key>plain.bin</Key>\n  <UploadId>${id}</UploadId>\n</InitiateMultipartUpload>`;
    expect(await startWith(answer)).toEqual({ ok: true, answer: { ok: true, uploadId: id } });
  });

  it.each<[string, string, 'unreachable' | 'credential']>([
    ['an Error root under 200 that is not one the answer maps', '<Error><Code>InternalError</Code></Error>', 'unreachable'],
    ['an Error root under 200 for a refused credential', '<Error><Code>AccessDenied</Code></Error>', 'credential'],
    ['two UploadIds', '<InitiateMultipartUpload><UploadId>a</UploadId><UploadId>b</UploadId></InitiateMultipartUpload>', 'unreachable'],
    ['no UploadId', '<InitiateMultipartUpload><Bucket>archive</Bucket></InitiateMultipartUpload>', 'unreachable'],
    ['an empty UploadId', '<InitiateMultipartUpload><UploadId></UploadId></InitiateMultipartUpload>', 'unreachable'],
    ['an UploadId past 1024 characters', `<InitiateMultipartUpload><UploadId>${'a'.repeat(1025)}</UploadId></InitiateMultipartUpload>`, 'unreachable'],
    ['a page of parts, which carries an UploadId', '<ListPartsResult><UploadId>a</UploadId><IsTruncated>false</IsTruncated></ListPartsResult>', 'unreachable'],
    ['a list of uploads, which carries an UploadId', '<ListMultipartUploadsResult><UploadId>a</UploadId><Upload><UploadId>b</UploadId></Upload></ListMultipartUploadsResult>', 'unreachable'],
    ['a Part beside the UploadId', '<InitiateMultipartUpload><UploadId>a</UploadId><Part><PartNumber>1</PartNumber></Part></InitiateMultipartUpload>', 'unreachable'],
    ['an UploadId with a space', '<InitiateMultipartUpload><UploadId>a b</UploadId></InitiateMultipartUpload>', 'unreachable'],
    ['an UploadId with a space around it, which is not trimmed', '<InitiateMultipartUpload><UploadId> a </UploadId></InitiateMultipartUpload>', 'unreachable'],
    ['an UploadId with a control character (numeric reference)', '<InitiateMultipartUpload><UploadId>a&#10;b</UploadId></InitiateMultipartUpload>', 'unreachable'],
    ['an Error root under 200 whose code means the item exists', '<Error><Code>PreconditionFailed</Code></Error>', 'unreachable'],
    ['an Error root under 200 whose code means an incomplete upload', '<Error><Code>NoSuchUpload</Code><UploadId>a</UploadId></Error>', 'unreachable'],
    ['an UploadId with an accented character', '<InitiateMultipartUpload><UploadId>caf&#xe9;</UploadId></InitiateMultipartUpload>', 'unreachable'],
    ['an UploadId with a non-ASCII character', '<InitiateMultipartUpload><UploadId>a&#x202e;b</UploadId></InitiateMultipartUpload>', 'unreachable'],
    ['an UploadId that is not a direct child', '<InitiateMultipartUpload><Upload><UploadId>a</UploadId></Upload></InitiateMultipartUpload>', 'unreachable'],
    ['HTML, which the reader does not take', '<html><body><h1>Welcome</h1><br></body></html>', 'unreachable'],
  ])('refuses a start answered 200 with %s', async (_name, body, refused) => {
    expect(await startWith(body)).toEqual({ ok: true, answer: { ok: false, refused } });
  });

  it('refuses a call with no usable key without sending anything', async () => {
    const { s3, call } = calls({}, { credentials: { accessKeyId: '', secretAccessKey: SECRET } });
    expect(await call({ op: 'status', key: 'team/a', uploadId: null })).toEqual({ ok: true, answer: { ok: false, refused: 'credential' } });
    expect(s3.seen).toEqual([]);
  });

  it('asks the fetch never to follow a redirect, and sends nothing to a host that is not the typed one, or is the platform\'s', async () => {
    const fetch = vi.fn<TypedHostFetch>(async (_url, init) => {
      expect(init.redirect).toBe('manual');
      return new Response(null, { status: 404 });
    });
    await platformS3UploadCalls(target(), { fetch, platformDomains: PLATFORM, now: () => NOW }).call({ op: 'status', key: 'team/a', uploadId: null });
    expect(fetch).toHaveBeenCalledOnce();
    fetch.mockClear();
    const uses: PlatformS3Use[] = [];
    const platformOwn = platformS3UploadCalls(target({ typedHost: 'files.substrat.test' }), { fetch, platformDomains: PLATFORM, now: () => NOW, onUse: (u) => void uses.push(u) });
    expect(await platformOwn.call({ op: 'status', key: 'team/a', uploadId: null })).toEqual({ ok: true, answer: { ok: false, refused: 'unreachable' } });
    expect(fetch).not.toHaveBeenCalled();
    expect(uses).toEqual([{ ok: false, error: expect.stringMatching(/not the connection's own typed host/), step: 'status' }]);
  });

  // The limit is the platform's own, never trusted to the runtime: a fetch that ignores the signal is
  // given up on at the deadline, whether it never answers or never finishes its body.
  it.each<[string, TypedHostFetch]>([
    ['never answers', () => new Promise(() => {})],
    ['answers, then never finishes the body', async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('<ListPartsResult>')) }), { status: 200 })],
  ])('answers unreachable on time from a fetch that ignores the signal and %s', async (_name, fetch) => {
    const uses: PlatformS3Use[] = [];
    const platform = platformS3UploadCalls(target(), { fetch, platformDomains: PLATFORM, now: () => NOW, timeoutMs: 20, onUse: (u) => void uses.push(u) });
    const started = Date.now();
    expect(await platform.call({ op: 'status', key: 'team/a', uploadId: 'up/1' })).toEqual({ ok: true, answer: { ok: false, refused: 'unreachable' } });
    expect(Date.now() - started).toBeLessThan(500);
    expect(uses).toEqual([{ ok: false, error: expect.stringMatching(/did not answer in time/), step: 'status' }]);
  });
});

describe('S3 XML, read strictly', () => {
  it.each([
    ['a DOCTYPE', '<!DOCTYPE a><a/>'],
    ['an unknown entity', '<a>&ent;</a>'],
    ['CDATA', '<a><![CDATA[x]]></a>'],
    ['a comment', '<a><!-- x --></a>'],
    ['a mismatched tag', '<a><b></a></b>'],
    ['text after the root', '<a/>x'],
    ['two roots', '<a/><b/>'],
    ['text beside children', '<a>x<b/></a>'],
    ['too deep', `${'<a>'.repeat(40)}${'</a>'.repeat(40)}`],
  ])('refuses %s', (_name, text) => {
    expect(parseS3Xml(text)).toBeNull();
  });

  it('reads the declaration, a namespace attribute, and the predefined and numeric entities', () => {
    expect(parseS3Xml('<?xml version="1.0"?>\n<R xmlns="urn:x"><E>&quot;a&amp;b&#x41;&#66;&quot;</E></R>')).toEqual({ name: 'R', text: '', children: [{ name: 'E', text: '"a&bAB"', children: [] }] });
  });
});

// ─── The relay, unchanged, on the platform's calls; and the secret in nothing it leaves ───────────

const TENANT = '01JZ0000000000000000TEN001' as TenantId;
const SCOPE = '01JZ0000000000000000SCP001' as ScopeId;
const SESSION = '01JZ0000000000000000SES001';
const LIMITS: ProviderUploadLimits = { singlePutMaxBytes: 5 * 1024 * MiB, partMinBytes: 5 * MiB, partMaxBytes: 5 * 1024 * MiB, maxParts: 10_000, maxObjectBytes: 1024 * MiB, uniformParts: true };

/**
 * The relay over the platform's own signer and an S3 that verifies every signature. The clock is off the
 * whole second and moves 137 ms at every read, signer and relay alike, as a production clock does.
 */
function relayOnPlatform() {
  let t = NOW_MS;
  const clock = () => (t += 137);
  const s3 = new SigningS3('files.example.net', '/archive/');
  const uses: PlatformS3Use[] = [];
  const state = new Map<string, unknown>();
  const settled: SourceUploadSettleBody['event'][] = [];
  const landed: FileSourceChange[] = [];
  const host = {
    admin: {
      getScopeRecord: async () => ({ id: SCOPE, tenantId: TENANT, vertical: 'files', status: 'active', kind: 'install', forkedFrom: null }),
      connectionReach: async () => 'none',
      listConnections: async () => [{ id: 'conn-1', tenantId: TENANT, vertical: 'files', provider: 'acme.files', status: 'active', ownerScopeId: null, externalAccountRef: null } as unknown as Connection],
      getConnectorState: async (_c: string, key: string) => state.get(key) ?? null,
      putConnectorState: async (_c: string, key: string, value: unknown) => void (value === null ? state.delete(key) : state.set(key, value)),
      listConnectorState: async (_c: string, prefix: string) => [...state].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    },
  } as unknown as ScopeHost;
  const platform = platformS3UploadCalls(target(), { fetch: s3.fetch, platformDomains: PLATFORM, now: clock, onUse: (u) => void uses.push(u) });
  const prepared: SourceUploadPrepared = {
    ok: true,
    binding: { scopeId: SCOPE, operation: 'files/land', permission: 'files:land', options: { fileSourceRoot: { bucket: 'archive', prefix: 'team' } }, declared: {}, boundAt: '2026-12-01T00:00:00.000Z' } as never,
    mode: 'read-write',
    presign: { scheme: 's3-sigv4', urlStyle: 'path', signing: { accessKeyId: 'k', secretAccessKey: 's', sessionToken: 't', region: 'r' } },
    upload: { limits: LIMITS, conditionalCreate: true },
    typedHost: 'files.example.net',
    call: (request) => platform.call(request),
    land: async (change) => void landed.push(change),
  };
  const redeemed: SourceUploadRedeemed = {
    sessionId: SESSION, step: 'start', mintedBy: 'P1', sessionMintedBy: 'P1', entity: { entityType: 'folder', entityId: 'f1' }, size: 0, contentType: 'video/mp4', conflict: 'fail', maxBytes: 50 * 1024 * MiB, plan: null,
  };
  const options = {
    proven: true,
    redeem: async (_: unknown, body: { step: SourceUploadStep; target?: { size: number } }) => ({ ...redeemed, step: body.step, ...(body.target ? { size: body.target.size } : {}) }),
    settle: async (_: unknown, body: SourceUploadSettleBody) => void settled.push(body.event),
    uploader: async () => prepared,
    now: clock,
  };
  const common = { tenantId: TENANT, scopeId: SCOPE, proof: 'sbsu_' + 'A'.repeat(43), connectionId: 'conn-1', sessionId: SESSION };
  const step = <S extends SourceUploadStep>(s: S, more: Record<string, unknown> = {}) => relaySourceUpload(host, platformActorId.parse('01JZ0000000000000000ACT001'), s, { ...common, ...more }, options as never);
  const problems: string[] = [];
  const tryStep = async (p: Promise<unknown>) => p.catch((e: unknown) => void problems.push(JSON.stringify(e, Object.getOwnPropertyNames(e as object))));
  return { s3, uses, state, settled, landed, step, problems, tryStep };
}

describe('the relay on the platform-signed calls (the relay does not change)', () => {
  it('starts, signs, resumes and completes a multipart upload, lands it, and leaves the secret in no log, problem, use, event or row', async () => {
    const logged: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(JSON.stringify(a))));
    const { s3, uses, state, settled, landed, step, problems, tryStep } = relayOnPlatform();

    const size = 40 * MiB;
    const started = await step('start', { target: { directory: 'clips', name: 'a.mov', size, contentType: 'video/mp4', conflict: 'fail' } });
    expect(started).toMatchObject({ plan: { kind: 'multipart', partSize: 16 * MiB, partCount: 3 } });
    const links = (await step('parts', { parts: [{ number: 1 }, { number: 2 }, { number: 3 }] })).links;
    // The browser sends two parts, the connection drops, and the status names the third as missing.
    for (const link of links.slice(0, 2)) expect(await s3.browser('PUT', link.url, link.headers, 16 * MiB)).toBe(200);
    expect(await step('status')).toEqual({ kind: 'multipart', received: [{ number: 1, size: 16 * MiB }, { number: 2, size: 16 * MiB }], missing: [3] });
    await tryStep(step('complete')); // incomplete: refused, the session stays open
    const third = (await step('parts', { parts: [{ number: 3 }] })).links[0]!;
    expect(await s3.browser('PUT', third.url, third.headers, 8 * MiB)).toBe(200);
    expect(await step('complete')).toEqual({ itemId: 'clips/a.mov' });
    expect(landed).toMatchObject([{ change: 'upsert', itemId: 'clips/a.mov', size, content: 'at-source' }]);
    expect(settled.at(-1)).toMatchObject({ kind: 'ended', outcome: 'completed', finalSize: size });
    // A second upload to the same name is refused before anything starts, and a credential the server refuses is a refusal too.
    await tryStep(step('start', { target: { directory: 'clips', name: 'a.mov', size, contentType: 'video/mp4', conflict: 'fail' } }));
    expect(problems.map((p) => JSON.parse(p).reason ?? JSON.parse(p).extensions?.reason ?? p)).toHaveLength(2);
    for (const s of spies) s.mockRestore();

    // The sweep: every place a value could be kept or shown, the secret in none of them.
    const everything = JSON.stringify({ logged, problems, uses, settled, landed, state: [...state], links, answers: [started, third] });
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain(encodeURIComponent(SECRET));
    // Nor did it travel to the storage: only signatures did.
    const wire = JSON.stringify(s3.seen);
    expect(wire).not.toContain(SECRET);
    expect(wire).not.toContain(encodeURIComponent(SECRET));
  });

  it('runs a single PUT through status and complete, and aborts a multipart upload, on the same clock', async () => {
    const { s3, settled, landed, step } = relayOnPlatform();
    expect(await step('start', { target: { directory: 'clips', name: 'b.pdf', size: 10, contentType: 'application/pdf', conflict: 'fail' } })).toMatchObject({ plan: { kind: 'single' } });
    const [link] = (await step('parts', { parts: [{ number: 1 }] })).links;
    expect(await step('status')).toEqual({ kind: 'single', present: false });
    expect(await s3.browser('PUT', link!.url, link!.headers, 10)).toBe(200);
    expect(await step('status')).toEqual({ kind: 'single', present: true });
    expect(await step('complete')).toEqual({ itemId: 'clips/b.pdf' });
    expect(landed).toMatchObject([{ change: 'upsert', itemId: 'clips/b.pdf', size: 10 }]);

    const other = { sessionId: '01JZ0000000000000000SES002' };
    await step('start', { ...other, target: { directory: 'clips', name: 'c.mov', size: 40 * MiB, contentType: 'video/mp4', conflict: 'fail' } });
    const parts = (await step('parts', { ...other, parts: [{ number: 1 }] })).links;
    expect(await s3.browser('PUT', parts[0]!.url, parts[0]!.headers, 16 * MiB)).toBe(200);
    expect(s3.uploads.size).toBe(1);
    await step('abort', other);
    expect(s3.uploads.size).toBe(0);
    expect(settled.at(-1)).toMatchObject({ kind: 'ended', outcome: 'aborted' });
  });
});

/**
 * A 401/403 is a credential refusal only when the storage's own answer says so (measured against a real
 * S3 server, rclone 1.76.1: a wrong key is `InvalidAccessKeyId`, a wrong secret `SignatureDoesNotMatch`).
 * The same status also comes from a clock more than 15 minutes off (`RequestTimeTooSkewed`, with the key
 * perfectly good) and from a proxy in front of the storage, which answers a page of HTML. Neither is a
 * refusal of the connection's credential, and telling a person to "reconnect it" for either is wrong.
 */
describe('a 401 or 403 is read for what it says', () => {
  const canned = (status: number, body: string, contentType = 'application/xml') => {
    const uses: PlatformS3Use[] = [];
    const platform = platformS3UploadCalls(target(), {
      fetch: async () => ({ status, type: 'basic', headers: new Headers({ 'content-type': contentType }), body: new Response(body).body }) as never,
      platformDomains: PLATFORM,
      now: () => NOW_MS,
      onUse: (u) => void uses.push(u),
    });
    return { uses, platform };
  };
  const statusCall = { op: 'status', key: 'team/a', uploadId: 'up-1' } as const;

  it.each<[string, number, string, string]>([
    ['InvalidAccessKeyId', 403, '<Error><Code>InvalidAccessKeyId</Code></Error>', 'credential'],
    ['SignatureDoesNotMatch', 403, '<Error><Code>SignatureDoesNotMatch</Code></Error>', 'credential'],
    ['AccessDenied', 403, '<Error><Code>AccessDenied</Code></Error>', 'credential'],
    ['a 401 with an error document', 401, '<Error><Code>Unauthorized</Code></Error>', 'credential'],
    ['no body at all', 403, '', 'credential'],
    ['AccessDenied whose Resource only names RequestTimeTooSkewed', 403, '<Error><Code>AccessDenied</Code><Resource>RequestTimeTooSkewed</Resource></Error>', 'credential'],
    ['RequestTimeTooSkewed', 403, '<Error><Code>RequestTimeTooSkewed</Code><Message>The difference between the request time and the current time is too large.</Message></Error>', 'unreachable'],
    ['a page of HTML, as a proxy in front of the storage answers', 403, '<!DOCTYPE html><html><body>Access denied</body></html>', 'unreachable'],
  ])('%s is read as the same', async (_name, status, body, refused) => {
    const { platform, uses } = canned(status, body, body.startsWith('<!') ? 'text/html' : 'application/xml');
    expect(await platform.call(statusCall)).toEqual({ ok: true, answer: { ok: false, refused } });
    const use = uses.at(-1)!;
    expect(use).toMatchObject({ ok: false, step: 'status', status });
    // What is recorded is a fixed class, never the server's own text.
    expect(JSON.stringify(use)).not.toMatch(/Message|difference|Access denied/);
    if (refused === 'unreachable') expect(use).toMatchObject({ error: expect.not.stringMatching(/refused the credential/) });
  });

  it('names the step and the status of a failed call, and of one the storage did not answer', async () => {
    const { platform, uses } = canned(500, '<Error><Code>InternalError</Code></Error>');
    await platform.call({ op: 'abort', key: 'team/a', uploadId: 'up-1' });
    expect(uses.at(-1)).toEqual({ ok: false, error: 'upload abort: the storage answered HTTP 500', step: 'abort', status: 500 });
  });
});
