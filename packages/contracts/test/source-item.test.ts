/**
 * #4315 (docs/rfc/source-item-presign.md §4.5, §4.6, §4.9): the pure checks the platform makes on a
 * presigned read before anyone sees it. Every refused form has its own case, beside the nearest form
 * that must still pass, so a check that drifts either way goes red.
 */
import { describe, expect, it } from 'vitest';
import {
  sourceHeaderCheckDue,
  sourceHeaderCheckKey,
  sourceReadLinkHost,
  sourceHeaderCheckHonoured,
  sourceHeaderCheckRespond,
  sourceHeadersVerified,
  sourcePresignSampleAnswer,
  sourceItemProcessRequest,
  sourceProcessAnswer,
  sourceProcessDeclaration,
  SOURCE_PROCESS_MAX_LANDINGS,
  sourceReadRespondFor,
  SOURCE_LINK_MAX_TTL_SECONDS,
  SOURCE_READ_REASON,
  fileSourceChange,
  fileSourceRoot,
  judgeSourceReadLink,
  resolvedInsideRoot,
  sourceItemIdRefusal,
  sourcePresignAnswer,
  sourcePresignDeclaration,
  sourcePresignRequest,
  sourceReadPresignReason,
  sourceReadResponseHeaders,
  sourceReadDeclarationOffences,
  type SourceReadLinkExpectation,
} from '../src/index.js';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const AMZ_DATE = '20261224T120000Z';
const DISPOSITION = `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`;

const expectation = (over: Partial<SourceReadLinkExpectation> = {}): SourceReadLinkExpectation => ({
  typedHost: 'files.example.net',
  urlStyle: 'path',
  bucket: 'archive',
  key: 'team/reports/report.pdf',
  respond: { contentType: 'application/pdf', contentDisposition: DISPOSITION },
  now: NOW,
  expiresInSeconds: 60,
  ...over,
});

/** A link as a SigV4 signer writes it, with any part replaceable. */
function link(
  over: {
    origin?: string;
    path?: string;
    query?: Record<string, string>;
    drop?: string[];
    extra?: string;
  } = {},
): string {
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': 'AKIDEXAMPLE/20261224/us-east-1/s3/aws4_request',
    'X-Amz-Date': AMZ_DATE,
    'X-Amz-Expires': '60',
    'X-Amz-SignedHeaders': 'host',
    'X-Amz-Signature': 'a'.repeat(64),
    'response-content-type': 'application/pdf',
    'response-content-disposition': DISPOSITION,
    ...over.query,
  };
  for (const d of over.drop ?? []) delete params[d];
  const query = Object.entries(params)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return `${over.origin ?? 'https://files.example.net'}${over.path ?? '/archive/team/reports/report.pdf'}?${query}${over.extra ?? ''}`;
}

const refused = (url: string, exp = expectation()) => {
  const judged = judgeSourceReadLink(url, exp);
  expect(judged.ok, url).toBe(false);
};

describe('judgeSourceReadLink', () => {
  it('admits a path-style read link, and answers when it ends', () => {
    expect(judgeSourceReadLink(link(), expectation())).toEqual({ ok: true, expiresAt: '2026-12-24T12:01:00.000Z' });
  });

  it('admits a virtual-hosted link on <bucket>.<typed host>, whose path holds no bucket', () => {
    const url = link({ origin: 'https://archive.files.example.net', path: '/team/reports/report.pdf' });
    expect(judgeSourceReadLink(url, expectation({ urlStyle: 'virtual-hosted' })).ok).toBe(true);
  });

  it('admits the SDK\'s x-id only with the read\'s own value', () => {
    expect(judgeSourceReadLink(link({ query: { 'x-id': 'GetObject' } }), expectation()).ok).toBe(true);
    refused(link({ query: { 'x-id': 'PutObject' } }));
    refused(link({ query: { 'x-id': 'ListObjectsV2' } }));
  });

  it('admits a session token, and a key whose segments a signer percent-encoded', () => {
    expect(judgeSourceReadLink(link({ query: { 'X-Amz-Security-Token': 'tok' } }), expectation()).ok).toBe(true);
    const url = link({ path: '/archive/team/r%C3%A9sum%C3%A9%20v2.pdf' });
    expect(judgeSourceReadLink(url, expectation({ key: 'team/résumé v2.pdf' })).ok).toBe(true);
  });

  it('refuses another host, and a bucket host on a path-style declaration', () => {
    refused(link({ origin: 'https://evil.example.net' }));
    refused(link({ origin: 'https://archive.files.example.net' }));
    refused(link({ origin: 'https://files.example.net.evil.net' }));
  });

  it('refuses a path-style host on a virtual-hosted declaration, and another bucket', () => {
    const virtual = expectation({ urlStyle: 'virtual-hosted' });
    refused(link({ path: '/team/reports/report.pdf' }), virtual);
    refused(link({ origin: 'https://other.files.example.net', path: '/team/reports/report.pdf' }), virtual);
  });

  it('refuses http, a port, userinfo and a fragment', () => {
    refused(link({ origin: 'http://files.example.net' }));
    refused(link({ origin: 'https://files.example.net:8443' }));
    refused(link({ origin: 'https://user:pw@files.example.net' }));
    refused(link({ extra: '#frag' }));
    expect(judgeSourceReadLink(link({ origin: 'https://files.example.net:443' }), expectation()).ok).toBe(true);
  });

  it('refuses a path outside the key: another key, the bucket, a prefix and a dot segment', () => {
    refused(link({ path: '/archive/team/reports/other.pdf' }));
    refused(link({ path: '/archive/' }));
    refused(link({ path: '/archive' }));
    refused(link({ path: '/archive/team/reports/../reports/report.pdf' }));
    refused(link({ path: '/other/team/reports/report.pdf' }));
  });

  it('refuses a path that needs a second decoding, or hides a separator or a dot segment', () => {
    refused(link({ path: '/archive/team%2Freports/report.pdf' }));
    refused(link({ path: '/archive/team/reports/%252E%252E/report.pdf' }));
    refused(link({ path: '/archive/team/reports/%2E%2E/reports/report.pdf' }));
    refused(link({ path: '/archive/team/reports/report%ZZ.pdf' }));
  });

  it('refuses every bucket- and object-level operation parameter by name', () => {
    for (const p of ['list-type', 'acl', 'policy', 'cors', 'lifecycle', 'tagging', 'versionId', 'uploads', 'delete', 'partNumber', 'uploadId']) {
      refused(link({ query: { [p]: p === 'list-type' ? '2' : '' } }));
    }
  });

  it('refuses a SigV4 parameter missing, or a parameter named twice', () => {
    for (const p of ['X-Amz-Algorithm', 'X-Amz-Credential', 'X-Amz-Date', 'X-Amz-Expires', 'X-Amz-SignedHeaders', 'X-Amz-Signature']) {
      refused(link({ drop: [p] }));
    }
    refused(link({ extra: '' }) + '&X-Amz-Expires=60');
    refused(link({ query: { 'X-Amz-Algorithm': 'AWS4-HMAC-SHA1' } }));
    refused(link({ query: { 'X-Amz-Credential': 'AKID/20261224/us-east-1/sts/aws4_request' } }));
  });

  it('refuses overrides other than the chosen ones, or missing', () => {
    refused(link({ query: { 'response-content-type': 'text/html' } }));
    refused(link({ query: { 'response-content-disposition': 'inline' } }));
    refused(link({ drop: ['response-content-type'] }));
    refused(link({ drop: ['response-content-disposition'] }));
    refused(link({ query: { 'response-cache-control': 'public' } }));
  });

  it('refuses a signed header beyond host', () => {
    refused(link({ query: { 'X-Amz-SignedHeaders': 'host;range' } }));
    refused(link({ query: { 'X-Amz-SignedHeaders': 'content-type;host' } }));
  });

  it('refuses a date out of skew, a life past what was asked, and a life past the cap', () => {
    refused(link({ query: { 'X-Amz-Date': '20261224T115858Z' } }));
    refused(link({ query: { 'X-Amz-Date': '20261224T120102Z' } }));
    refused(link({ query: { 'X-Amz-Expires': '61' } }));
    refused(link({ query: { 'X-Amz-Expires': String(SOURCE_LINK_MAX_TTL_SECONDS + 1) } }), expectation({ expiresInSeconds: 10_000 }));
    expect(judgeSourceReadLink(link({ query: { 'X-Amz-Date': '20261224T115901Z' } }), expectation()).ok).toBe(true);
  });

  it('refuses an answer whose expiresAt disagrees with the link', () => {
    expect(judgeSourceReadLink(link(), expectation({ answeredExpiresAt: '2026-12-24T12:01:00.000Z' })).ok).toBe(true);
    refused(link(), expectation({ answeredExpiresAt: '2026-12-24T13:00:00.000Z' }));
  });

  it('never names the link, the key or the host in why it refused', () => {
    const judged = judgeSourceReadLink(link({ query: { acl: '' } }), expectation());
    expect(judged.ok).toBe(false);
    if (!judged.ok) {
      expect(judged.why).not.toMatch(/files\.example|report|archive|AKID/);
    }
  });
});

describe('sourceItemIdRefusal', () => {
  it('admits a key of NFC segments', () => {
    expect(sourceItemIdRefusal('team/reports/report.pdf')).toBeNull();
    expect(sourceItemIdRefusal('résumé 100% final.pdf')).toBeNull();
  });

  it.each([
    ['', 'empty'],
    ['team//x', 'an empty segment'],
    ['/team/x', 'a leading separator'],
    ['team/x/', 'a trailing separator'],
    ['team/./x', 'a dot segment'],
    ['team/../x', 'a dot-dot segment'],
    ['..', 'a dot-dot item'],
    ['team\\x', 'a backslash'],
    ['team%2Fx', 'an encoded separator'],
    ['team%2fx', 'an encoded separator, lower case'],
    ['team%5Cx', 'an encoded backslash'],
    ['team/%2E%2E/x', 'an encoded dot'],
    ['team/\u0000x', 'a control character'],
    ['team/\u007fx', 'a delete character'],
    ['cafe\u0301.txt', 'a name that is not NFC'],
    ['a'.repeat(1025), 'more than 1024 bytes'],
    ['é'.repeat(513), 'more than 1024 bytes when encoded'],
  ])('refuses %j (%s)', (itemId) => {
    expect(sourceItemIdRefusal(itemId)).not.toBeNull();
  });

  it('refuses something that is not a string', () => {
    expect(sourceItemIdRefusal(42 as unknown as string)).not.toBeNull();
  });
});

describe('resolvedInsideRoot', () => {
  const root = fileSourceRoot.parse({ bucket: 'archive', prefix: 'team' });
  const resolved = (over: Record<string, unknown> = {}) => ({
    itemId: 'team/reports/report.pdf',
    path: 'team/reports/report.pdf',
    size: 10,
    contentType: 'application/pdf',
    etag: null,
    ...over,
  });

  it('admits an item under the prefix, at a segment boundary', () => {
    expect(resolvedInsideRoot(root, resolved(), 'team/reports/report.pdf')).toBe(true);
  });

  it('refuses an item beside the prefix, at it, or above it', () => {
    expect(resolvedInsideRoot(root, resolved({ path: 'teamx/report.pdf', itemId: 'teamx/report.pdf' }), 'teamx/report.pdf')).toBe(false);
    expect(resolvedInsideRoot(root, resolved({ path: 'team', itemId: 'team' }), 'team')).toBe(false);
    expect(resolvedInsideRoot(root, resolved({ path: 'other/report.pdf', itemId: 'other/report.pdf' }), 'other/report.pdf')).toBe(false);
  });

  it('refuses a resolution of another item than the one asked for', () => {
    expect(resolvedInsideRoot(root, resolved(), 'team/reports/other.pdf')).toBe(false);
  });

  it('refuses a resolved path that breaks the grammar, even under the prefix', () => {
    expect(resolvedInsideRoot(root, resolved({ path: 'team/../secret.pdf' }), 'team/reports/report.pdf')).toBe(false);
  });

  it('admits anything in the bucket for an empty prefix', () => {
    const whole = fileSourceRoot.parse({ bucket: 'archive', prefix: '' });
    expect(resolvedInsideRoot(whole, resolved({ path: 'x.pdf', itemId: 'x.pdf' }), 'x.pdf')).toBe(true);
  });

  it('requires the root id among the ancestors for an id-addressed root', () => {
    const byId = fileSourceRoot.parse({ bucket: 'archive', prefix: 'team', itemId: 'ROOT' });
    expect(resolvedInsideRoot(byId, resolved({ ancestors: ['A', 'ROOT'] }), 'team/reports/report.pdf')).toBe(true);
    expect(resolvedInsideRoot(byId, resolved({ ancestors: ['A'] }), 'team/reports/report.pdf')).toBe(false);
    expect(resolvedInsideRoot(byId, resolved(), 'team/reports/report.pdf')).toBe(false);
  });
});

describe('fileSourceRoot', () => {
  it('admits a bucket and a prefix of grammar segments', () => {
    expect(fileSourceRoot.safeParse({ bucket: 'archive', prefix: 'team/reports' }).success).toBe(true);
  });

  it('refuses a bucket a host cannot carry, and a prefix outside the grammar', () => {
    for (const bucket of ['', 'A', 'Archive', 'a_b', '-archive', 'archive.']) {
      expect(fileSourceRoot.safeParse({ bucket, prefix: '' }).success, bucket).toBe(false);
    }
    for (const prefix of ['/team', 'team/', 'team/../x', 'team//x']) {
      expect(fileSourceRoot.safeParse({ bucket: 'archive', prefix }).success, prefix).toBe(false);
    }
  });
});

describe('sourceReadResponseHeaders', () => {
  const isActive = (t: string) => t === 'text/html' || t.endsWith('+xml');

  it('downloads by default, under the stored type', () => {
    expect(sourceReadResponseHeaders({ storedType: 'application/pdf', filename: 'report.pdf', inline: false, isActive })).toEqual({
      contentType: 'application/pdf',
      disposition: 'attachment',
      contentDisposition: `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`,
    });
  });

  it('shows inline only an image, a PDF, audio or video, and only when asked', () => {
    for (const t of ['image/png', 'application/pdf', 'audio/mpeg', 'video/mp4']) {
      expect(sourceReadResponseHeaders({ storedType: t, filename: 'f', inline: true, isActive }).disposition).toBe('inline');
    }
    for (const t of ['text/plain', 'image/svg+xml', 'application/zip', 'text/html']) {
      expect(sourceReadResponseHeaders({ storedType: t, filename: 'f', inline: true, isActive }).disposition, t).toBe('attachment');
    }
  });

  it('serves an active type, or none, as octet-stream', () => {
    expect(sourceReadResponseHeaders({ storedType: 'text/html', filename: 'x.html', inline: false, isActive }).contentType).toBe('application/octet-stream');
    expect(sourceReadResponseHeaders({ storedType: 'Text/HTML; charset=utf-8', filename: 'x', inline: false, isActive }).contentType).toBe('application/octet-stream');
    expect(sourceReadResponseHeaders({ storedType: null, filename: 'x', inline: false, isActive }).contentType).toBe('application/octet-stream');
  });

  it('never puts a raw quote, separator or non-ASCII character of the name in the fallback', () => {
    const { contentDisposition } = sourceReadResponseHeaders({ storedType: null, filename: 'a"b\\c\r\nd é.pdf', inline: false, isActive });
    expect(contentDisposition).toBe(`attachment; filename="a_b_c__d _.pdf"; filename*=UTF-8''a%22b%5Cc%0D%0Ad%20%C3%A9.pdf`);
  });
});

describe('the read schemas', () => {
  it('holds a presign request to GET and the cap', () => {
    const req = { itemId: 'k', method: 'GET', expiresInSeconds: 60, respond: { contentType: 'a/b', contentDisposition: 'attachment' } };
    expect(sourcePresignRequest.safeParse(req).success).toBe(true);
    expect(sourcePresignRequest.safeParse({ ...req, method: 'PUT' }).success).toBe(false);
    expect(sourcePresignRequest.safeParse({ ...req, expiresInSeconds: SOURCE_LINK_MAX_TTL_SECONDS + 1 }).success).toBe(false);
  });

  it('reads a connector refusal as the platform\'s reason', () => {
    expect(sourcePresignAnswer.parse({ ok: false, refused: 'gone' })).toEqual({ ok: false, refused: 'gone' });
    expect(sourceReadPresignReason('gone')).toBe(SOURCE_READ_REASON.itemGone);
    expect(sourceReadPresignReason('unreachable')).toBe(SOURCE_READ_REASON.unreachable);
    expect(sourceReadPresignReason('credential')).toBe(SOURCE_READ_REASON.credentialRefused);
    expect(sourceReadPresignReason('unsupported')).toBe(SOURCE_READ_REASON.presignUnsupported);
  });

  it('holds a process call to a declared task name and a bounded landing', () => {
    expect(sourceProcessDeclaration.safeParse({ tasks: ['extract-text', 'thumbnail'] }).success).toBe(true);
    for (const tasks of [[], ['extract-text', 'extract-text'], ['Extract'], ['../x'], ['a/b']]) {
      expect(sourceProcessDeclaration.safeParse({ tasks }).success).toBe(false);
    }
    const resolved = { itemId: 'k', path: 'docs/a.pdf', size: 3, contentType: null, etag: null };
    expect(sourceProcessAnswer.safeParse({ ok: true, resolved, land: [{ text: 'x' }] }).success).toBe(true);
    expect(sourceProcessAnswer.safeParse({ ok: true, resolved, land: Array(SOURCE_PROCESS_MAX_LANDINGS + 1).fill({}) }).success).toBe(false);
    const wire = { tenantId: '01HZZZZZZZZZZZZZZZZZZZZZZA', scopeId: '01HZZZZZZZZZZZZZZZZZZZZZZB', proof: `sbsr_${'a'.repeat(43)}`, connectionId: 'c', itemId: 'k', task: 'thumbnail' };
    expect(sourceItemProcessRequest.safeParse(wire).success).toBe(true);
    expect(sourceItemProcessRequest.safeParse({ ...wire, task: 'https://x' }).success).toBe(false);
  });

  it('declares one scheme, and either URL style', () => {
    expect(sourcePresignDeclaration.safeParse({ scheme: 's3-sigv4', urlStyle: 'path' }).success).toBe(true);
    expect(sourcePresignDeclaration.safeParse({ scheme: 'graph', urlStyle: 'path' }).success).toBe(false);
  });

  it("lands an item whose bytes stay at the source as 'at-source'", () => {
    const upsert = {
      change: 'upsert',
      connectionId: 'c',
      itemId: 'k',
      kind: 'file',
      path: 'k',
      name: 'k',
      previousPath: null,
      size: 1,
      contentType: null,
      lastModifiedAt: null,
      webUrl: null,
      content: 'at-source',
    };
    expect(fileSourceChange.parse(upsert)).toMatchObject({ content: 'at-source' });
  });
});

describe('sourceReadDeclarationOffences', () => {
  const modules = [{ manifest: { id: 'files', permissions: [{ key: 'files:read' }] } }];

  it('admits a declaration whose key a module declares', () => {
    expect(sourceReadDeclarationOffences([{ provider: 'acme.files', permission: 'files:read', entityType: 'file' }], modules)).toEqual([]);
  });

  it('refuses a key no module declares, and a provider named twice', () => {
    expect(sourceReadDeclarationOffences([{ provider: 'acme.files', permission: 'files:other', entityType: 'file' }], modules)).toHaveLength(1);
    const twice = [
      { provider: 'acme.files', permission: 'files:read', entityType: 'file' },
      { provider: 'acme.files', permission: 'files:read', entityType: 'doc' },
    ];
    expect(sourceReadDeclarationOffences(twice, modules)).toHaveLength(1);
  });
});

describe('sourceReadRespondFor (#4315, §4.9)', () => {
  const never = () => false;
  it.each([
    ['reports/q3.pdf', true, 'application/pdf', 'inline'],
    ['reports/Q3.PDF', false, 'application/pdf', 'attachment'],
    ['media/clip.mp4', true, 'video/mp4', 'inline'],
    ['page.html', true, 'application/octet-stream', 'attachment'],
    ['logo.svg', true, 'application/octet-stream', 'attachment'],
    ['notes.txt', true, 'application/octet-stream', 'attachment'],
    ['README', true, 'application/octet-stream', 'attachment'],
    ['.pdf', true, 'application/octet-stream', 'attachment'],
  ])('%s (inline asked: %s) is answered %s, %s', (itemId, inline, type, disposition) => {
    const r = sourceReadRespondFor(itemId, inline, never);
    expect(r.contentType).toBe(type);
    expect(r.contentDisposition.startsWith(`${disposition};`)).toBe(true);
  });

  it('names the last segment as the file name, never the folders', () => {
    expect(sourceReadRespondFor('a/b/report å.pdf', false, never).contentDisposition).toBe(`attachment; filename="report _.pdf"; filename*=UTF-8''report%20%C3%A5.pdf`);
  });
});

/** §4.9: the stored header check admits a browser link only for a pass, on the current host, within its age. */
describe('the header check', () => {
  const NOW = Date.parse('2026-12-24T12:00:00.000Z');
  const at = (ms: number) => new Date(NOW - ms).toISOString();
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const respond = sourceHeaderCheckRespond('abc123');

  it('is recorded per host a link names: the bucket is part of it in virtual-hosted style', () => {
    expect(sourceReadLinkHost('Files.Example.com', 'path', 'a')).toBe('files.example.com');
    expect(sourceReadLinkHost('files.example.com', 'virtual-hosted', 'a')).toBe('a.files.example.com');
    expect(sourceHeaderCheckKey(sourceReadLinkHost('files.example.com', 'virtual-hosted', 'a'))).not.toBe(
      sourceHeaderCheckKey(sourceReadLinkHost('files.example.com', 'virtual-hosted', 'b')),
    );
    expect(sourceHeaderCheckKey('a.files.example.com')).toBe('vc:source-headers:a.files.example.com');
  });

  it('binds a type and a file name no stored object carries', () => {
    expect(respond).toEqual({ contentType: 'application/x-abc123', contentDisposition: 'attachment; filename="abc123.bin"' });
  });

  it.each([
    ['exactly as bound', { contentType: respond.contentType, contentDisposition: respond.contentDisposition }, true],
    ['the type with a parameter and in other case', { contentType: 'Application/X-ABC123; charset=binary', contentDisposition: respond.contentDisposition }, true],
    ['the stored type instead', { contentType: 'text/html', contentDisposition: respond.contentDisposition }, false],
    ['no disposition', { contentType: respond.contentType, contentDisposition: null }, false],
    ['another file name', { contentType: respond.contentType, contentDisposition: 'attachment; filename="report.pdf"' }, false],
    ['inline', { contentType: respond.contentType, contentDisposition: 'inline' }, false],
    ['nothing', { contentType: null, contentDisposition: null }, false],
  ])('judges an answer with %s', (_, answered, honoured) => {
    expect(sourceHeaderCheckHonoured(answered, respond)).toBe(honoured);
  });

  it.each([
    ['a pass on this host', { host: 'files.example.com', checkedAt: at(HOUR), outcome: 'verified' }, true, false],
    ['a pass on the address before', { host: 'old.example.com', checkedAt: at(HOUR), outcome: 'verified' }, false, true],
    ['a pass seven days old', { host: 'files.example.com', checkedAt: at(7 * DAY), outcome: 'verified' }, false, true],
    ['a pass dated in the future', { host: 'files.example.com', checkedAt: new Date(NOW + HOUR).toISOString(), outcome: 'verified' }, false, true],
    ['a server that ignored the values, just now', { host: 'files.example.com', checkedAt: at(HOUR / 2), outcome: 'ignored' }, false, false],
    ['a server that ignored the values, an hour ago', { host: 'files.example.com', checkedAt: at(HOUR), outcome: 'ignored' }, false, true],
    ['a redirect, just now', { host: 'files.example.com', checkedAt: at(60_000), outcome: 'redirected' }, false, false],
    ['an empty folder, on another host', { host: 'old.example.com', checkedAt: at(60_000), outcome: 'no-file' }, false, true],
    ['nothing stored', null, false, true],
    ['a record that does not read as one', { host: 'files.example.com', outcome: 'verified' }, false, true],
  ])('reads %s', (_, stored, verified, due) => {
    expect(sourceHeadersVerified(stored, 'files.example.com', NOW)).toBe(verified);
    expect(sourceHeaderCheckDue(stored, 'files.example.com', NOW)).toBe(due);
  });

  it("holds the sample role's answer to one item or none", () => {
    expect(sourcePresignSampleAnswer.safeParse({ itemId: 'a/b.pdf' }).success).toBe(true);
    expect(sourcePresignSampleAnswer.safeParse({ itemId: null }).success).toBe(true);
    expect(sourcePresignSampleAnswer.safeParse({ itemId: '' }).success).toBe(false);
    expect(sourcePresignSampleAnswer.safeParse({ itemId: 'a', url: 'https://x' }).success).toBe(false);
  });
});

