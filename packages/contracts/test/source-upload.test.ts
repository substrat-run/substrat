/**
 * #4315 (docs/rfc/source-item-presign.md §5.2–§5.6, §11 Q4): the pure rules of an upload straight to
 * the customer's storage. Every refused form has its own case, beside the nearest form that passes.
 */
import { describe, expect, it } from 'vitest';
import {
  sourceBindingRootText,
  SOURCE_UPLOAD_MAX_BYTES,
  SOURCE_UPLOAD_PART_BYTES,
  connectorCallRequest,
  sourceUploadAnswerOf,
  sourceUploadCall,
  sourceUploadExpiry,
  sourceUploadPartsRefusal,
  sourceUploadRecord,
  sourceUploadRelayRequest,
  judgeSourceUploadLink,
  moduleManifest,
  planSourceUpload,
  providerUploadLimits,
  renamedSourceUploadName,
  sourceBindingModeKey,
  sourceBindingModeOf,
  sourceUploadKey,
  sourceUploadLinkHeaders,
  sourceUploadNameRefusal,
  sourceUploadOutcome,
  sourceUploadPartSize,
  sourceUploadSettleBody,
  sourceWriteDeclaration,
  sourceWriteDeclarationOffences,
  verticalConnectorDeclaration,
  credentialBindingProblems,
  injectionSchemeOf,
  pushedConnectorProblems,
  credentialForCode,
  type ProviderUploadLimits,
  type SourceUploadLinkExpectation,
} from '../src/index.js';

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const SCOPE = '01J00000000000000000000SCA';
const TENANT = '01J00000000000000000000TNA';
/** AWS S3's limits, as AWS documents them. */
const AWS: ProviderUploadLimits = {
  singlePutMaxBytes: 5 * GiB,
  partMinBytes: 5 * MiB,
  partMaxBytes: 5 * GiB,
  maxParts: 10_000,
  maxObjectBytes: 5 * 1024 * GiB,
  uniformParts: false,
};

describe('providerUploadLimits', () => {
  it("admits AWS S3's documented limits", () => {
    expect(providerUploadLimits.parse(AWS)).toEqual(AWS);
  });

  it.each<[string, Partial<ProviderUploadLimits>]>([
    ['a smallest part larger than the largest', { partMinBytes: 6 * GiB }],
    ['a largest part larger than the largest object', { maxObjectBytes: 4 * GiB, singlePutMaxBytes: 1 * GiB }],
    ['a largest single PUT larger than the largest object', { maxObjectBytes: 5 * GiB, partMaxBytes: 1 * GiB, singlePutMaxBytes: 6 * GiB }],
    ['more parts than S3 has ever allowed', { maxParts: 10_001 }],
    ['no parts', { maxParts: 0 }],
    ['a zero size', { partMinBytes: 0 }],
  ])('refuses %s', (_name, patch) => {
    expect(providerUploadLimits.safeParse({ ...AWS, ...patch }).success).toBe(false);
  });
});

describe('the connector declaration', () => {
  const DECL = {
    provider: 'acme.files',
    label: 'files',
    description: 'A file store.',
    fields: [{ key: 'secret', label: 'Secret', secret: true }],
    grants: [],
    events: [],
    sweeps: true,
    binds: true,
    dispatches: false,
  };
  const presign = { scheme: 's3-sigv4', urlStyle: 'path' } as const;

  it('admits upload beside presign, and reads as before without it', () => {
    expect(verticalConnectorDeclaration.parse({ ...DECL, presign, upload: { limits: AWS, conditionalCreate: true } }).upload?.conditionalCreate).toBe(true);
    expect(verticalConnectorDeclaration.parse(DECL).upload).toBeUndefined();
  });

  it('refuses upload without presign, whose scheme signs it', () => {
    expect(() => verticalConnectorDeclaration.parse({ ...DECL, upload: { limits: AWS, conditionalCreate: true } })).toThrow(/declare presign beside it/);
  });

  it('refuses upload with contradictory limits', () => {
    expect(verticalConnectorDeclaration.safeParse({ ...DECL, presign, upload: { limits: { ...AWS, partMinBytes: 6 * GiB }, conditionalCreate: true } }).success).toBe(false);
  });
  // §17 step 3 (§18): the key the platform signs uploads with, on the presign scheme, kept from the code.
  const signed = { as: 'sigv4' } as const;
  const nowhere = { hosts: [] };
  const signing = { accessKeyId: 'accessKeyId', secretAccessKey: 'secretKey', sessionToken: 'token', region: 'region' };
  const SIGNED = {
    ...DECL,
    presign: { ...presign, signing },
    fields: [
      { key: 'readKey', label: 'Read key', secret: true, sentTo: nowhere },
      { key: 'accessKeyId', label: 'Access key id', secret: true, sentTo: nowhere, injectAs: signed },
      { key: 'secretKey', label: 'Secret key', secret: true, sentTo: nowhere, injectAs: signed },
      { key: 'token', label: 'Session token', secret: true, optional: true as const, sentTo: nowhere, injectAs: signed },
      { key: 'region', label: 'Region', secret: false },
    ],
    upload: { limits: AWS, conditionalCreate: true },
  };

  it('admits presign.signing over sigv4 fields, which no code is handed and the fence never injects', () => {
    const d = verticalConnectorDeclaration.parse(SIGNED);
    expect(credentialForCode(d, { readKey: 'r', accessKeyId: 'a', secretKey: 's', token: 't', region: 'eu' })).toEqual({ readKey: 'r', region: 'eu' });
    expect(d.fields.map((f) => injectionSchemeOf(f))).toEqual([null, null, null, null, null]);
    expect(credentialBindingProblems('acme.files', d.fields, [])).toEqual([]);
    expect(pushedConnectorProblems({ connectors: [d], registry: { permissions: [], connectors: [{ provider: 'acme.files', grants: [] }] } })).toEqual([]);
  });

  it.each<[string, (d: typeof SIGNED) => unknown, RegExp]>([
    ['a part naming no field', (d) => ({ ...d, presign: { ...d.presign, signing: { ...signing, sessionToken: 'nope' } } }), /names 'nope', which is no field/],
    ['a key field without the sigv4 mark', (d) => ({ ...d, fields: d.fields.map((f) => (f.key === 'secretKey' ? { ...f, injectAs: undefined } : f)) }), /declares injectAs: \{ as: 'sigv4' \}/],
    ['a secret region', (d) => ({ ...d, fields: d.fields.map((f) => (f.key === 'region' ? { ...f, secret: true, sentTo: nowhere } : f)) }), /holds the region, which is not secret/],
    ['one field for two parts', (d) => ({ ...d, presign: { ...d.presign, signing: { ...signing, accessKeyId: 'secretKey' } } }), /a field of its own/],
    ['a sigv4 field nothing signs with', (d) => ({ ...d, presign: { ...d.presign, signing: { accessKeyId: 'accessKeyId', secretAccessKey: 'secretKey', region: 'region' } } }), /names no such part/],
    // Reads are still signed by the connector's code, which is handed no sigv4 field (`credentialForCode`).
    ['read links with only platform-signed secrets', (d) => ({ ...d, fields: d.fields.filter((f) => f.key !== 'readKey') }), /signs read links holds the secret it signs with/],
  ])('refuses %s', (_name, patch, message) => {
    expect(() => verticalConnectorDeclaration.parse(patch(SIGNED))).toThrow(message);
  });

  it('refuses at push a sigv4 field sent somewhere, and an upload with no signing (upload code, or a provider that does not speak S3)', () => {
    expect(credentialBindingProblems('acme.files', [{ key: 'secretKey', secret: true, sentTo: { hosts: ['s3.example.net'] }, injectAs: signed }], ['s3.example.net'])).toEqual([
      expect.stringMatching(/so it is sent nowhere/),
    ]);
    const unsigned = verticalConnectorDeclaration.parse({ ...DECL, fields: [{ ...DECL.fields[0]!, sentTo: nowhere }], presign, upload: { limits: AWS, conditionalCreate: true } });
    expect(pushedConnectorProblems({ connectors: [unsigned], registry: { permissions: [], connectors: [{ provider: 'acme.files', grants: [] }] } })).toEqual([
      expect.stringMatching(/an upload is signed by the platform.*does not speak S3 gets no uploads yet/),
    ]);
  });
});

describe('planSourceUpload', () => {
  it('plans one PUT up to 16 MiB, zero bytes included', () => {
    expect(planSourceUpload(0, AWS)).toEqual({ plan: { kind: 'single' } });
    // Without conditional writes (§5.4): never a single PUT, a small or empty file as one part.
    expect(planSourceUpload(10 * MiB, AWS, undefined, { singlePut: false })).toEqual({ plan: { kind: 'multipart', partSize: 16 * MiB, partCount: 1 } });
    expect(planSourceUpload(0, AWS, undefined, { singlePut: false })).toEqual({ plan: { kind: 'multipart', partSize: 16 * MiB, partCount: 1 } });
    expect(planSourceUpload(SOURCE_UPLOAD_PART_BYTES, AWS)).toEqual({ plan: { kind: 'single' } });
  });

  it('plans 16 MiB parts above 16 MiB, the last part the rest', () => {
    const planned = planSourceUpload(SOURCE_UPLOAD_PART_BYTES + 1, AWS);
    expect(planned).toEqual({ plan: { kind: 'multipart', partSize: 16 * MiB, partCount: 2 } });
    if (!('plan' in planned) || planned.plan.kind !== 'multipart') throw new Error('unreachable');
    expect(sourceUploadPartSize(planned.plan, SOURCE_UPLOAD_PART_BYTES + 1, 1)).toBe(16 * MiB);
    expect(sourceUploadPartSize(planned.plan, SOURCE_UPLOAD_PART_BYTES + 1, 2)).toBe(1);
    expect(() => sourceUploadPartSize(planned.plan as never, SOURCE_UPLOAD_PART_BYTES + 1, 3)).toThrow(RangeError);
  });

  it('goes multipart below 16 MiB when the provider takes a smaller single PUT', () => {
    expect(planSourceUpload(10 * MiB, { ...AWS, singlePutMaxBytes: 5 * MiB })).toEqual({ plan: { kind: 'multipart', partSize: 16 * MiB, partCount: 1 } });
  });

  it("raises the part to the provider's smallest part", () => {
    expect(planSourceUpload(100 * MiB, { ...AWS, partMinBytes: 64 * MiB })).toEqual({ plan: { kind: 'multipart', partSize: 64 * MiB, partCount: 2 } });
  });

  it("raises the part to the smallest size that keeps the count within the provider's maximum", () => {
    const size = 50 * GiB;
    const planned = planSourceUpload(size, AWS);
    expect(planned).toEqual({ plan: { kind: 'multipart', partSize: 16 * MiB, partCount: 3200 } });
    const capped = planSourceUpload(size, { ...AWS, maxParts: 1000 });
    expect(capped).toEqual({ plan: { kind: 'multipart', partSize: Math.ceil(size / 1000), partCount: 1000 } });
  });

  it.each<[string, number, ProviderUploadLimits, number | undefined, string]>([
    ["over the platform's 50 GiB", SOURCE_UPLOAD_MAX_BYTES + 1, AWS, undefined, 'too-large'],
    ['over the declared ceiling', 2 * GiB + 1, AWS, 2 * GiB, 'too-large'],
    ["over the provider's largest object", 2 * GiB + 1, { ...AWS, maxObjectBytes: 2 * GiB, partMaxBytes: 1 * GiB, singlePutMaxBytes: 1 * GiB }, undefined, 'too-large'],
    ["more parts than the provider's largest part can fit", 2 * GiB, { ...AWS, partMaxBytes: 16 * MiB, maxParts: 100 }, undefined, 'too-large'],
    ['a negative size', -1, AWS, undefined, 'invalid'],
    ['a fractional size', 1.5, AWS, undefined, 'invalid'],
  ])('refuses %s', (_name, size, limits, ceiling, refused) => {
    expect(planSourceUpload(size, limits, ceiling)).toEqual({ refused });
  });
});

describe('the key the platform builds', () => {
  it('builds prefix/directory/name, and leaves out an empty prefix or directory', () => {
    expect(sourceUploadKey({ prefix: 'team' }, 'reports/2026', 'résumé.pdf')).toBe('team/reports/2026/résumé.pdf');
    expect(sourceUploadKey({ prefix: '' }, '', 'a.pdf')).toBe('a.pdf');
    expect(sourceUploadNameRefusal('', 'a.pdf')).toBeNull();
  });

  it.each<[string, unknown, unknown]>([
    ['a name with a separator', 'reports', 'x/a.pdf'],
    ['a dot-dot name', 'reports', '..'],
    ['a dot-dot directory segment', 'reports/../other', 'a.pdf'],
    ['an empty directory segment', 'reports//x', 'a.pdf'],
    ['a leading slash', '/reports', 'a.pdf'],
    ['a backslash', 'reports', 'a\\b.pdf'],
    ['a percent-encoded separator', 'reports', 'a%2fb.pdf'],
    ['a control character', 'reports', 'a\u0000.pdf'],
    ['a name that is not NFC', 'reports', 'cafe\u0301.pdf'],
    ['an empty name', 'reports', ''],
    ['a name over 255 bytes', 'reports', `${'x'.repeat(256)}`],
    ['not strings', 3, 'a.pdf'],
  ])('refuses %s', (_name, directory, name) => {
    expect(sourceUploadNameRefusal(directory, name)).not.toBeNull();
    if (typeof directory === 'string' && typeof name === 'string') expect(sourceUploadKey({ prefix: 'team' }, directory, name)).toBeNull();
  });

  it('holds the name a rename would write to 255 bytes too, and only under the rename rule', () => {
    const name = `${'x'.repeat(245)}.pdf`; // 249 bytes; renamed, 260
    expect(sourceUploadNameRefusal('', name, 'fail')).toBeNull();
    expect(sourceUploadNameRefusal('', name, 'rename')).toMatch(/renamed/);
    expect(sourceUploadNameRefusal('', `${'x'.repeat(240)}.pdf`, 'rename')).toBeNull(); // renamed, exactly 255
  });

  it('refuses a key over 1024 bytes', () => {
    expect(sourceUploadKey({ prefix: 'p' }, Array.from({ length: 9 }, () => 'd'.repeat(120)).join('/'), 'a.pdf')).toBeNull();
  });

  it("renames with the session id's last eight characters, before the extension", () => {
    expect(renamedSourceUploadName('report.final.pdf', '01JFZ0000000000000ABCDEFGH')).toBe('report.final (abcdefgh).pdf');
    expect(renamedSourceUploadName('README', '01JFZ0000000000000ABCDEFGH')).toBe('README (abcdefgh)');
    expect(renamedSourceUploadName('.env', '01JFZ0000000000000ABCDEFGH')).toBe('.env (abcdefgh)');
  });
});

describe('judgeSourceUploadLink', () => {
  const NOW = Date.parse('2026-12-24T12:00:00Z');
  const SHA = `${'A'.repeat(43)}=`;
  const target = { typedHost: 'files.example.net', urlStyle: 'path' as const, bucket: 'archive', key: 'team/big.mov', now: NOW, expiresInSeconds: 300 };
  const put: SourceUploadLinkExpectation = { ...target, kind: 'put', ifNoneMatch: true };
  const unconditional: SourceUploadLinkExpectation = { ...target, kind: 'put', ifNoneMatch: false };
  const part: SourceUploadLinkExpectation = { ...target, kind: 'part', partNumber: 3, uploadId: 'up-1' };
  const link = (query: Record<string, string>, drop: string[] = []) => {
    const params: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': 'AKIDEXAMPLE/20261224/us-east-1/s3/aws4_request',
      'X-Amz-Date': '20261224T120000Z',
      'X-Amz-Expires': '300',
      'X-Amz-Signature': 'a'.repeat(64),
      ...query,
    };
    for (const d of drop) delete params[d];
    return `https://files.example.net/archive/team/big.mov?${Object.entries(params)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&')}`;
  };
  const PUT_SIGNED = 'content-length;content-type;host;if-none-match';
  const partQuery = { partNumber: '3', uploadId: 'up-1', 'X-Amz-SignedHeaders': 'content-length;host' };

  it('admits a single PUT and a part, with and without a checksum, and the x-id of each', () => {
    expect(judgeSourceUploadLink(link({ 'X-Amz-SignedHeaders': PUT_SIGNED }), put)).toEqual({ ok: true, expiresAt: '2026-12-24T12:05:00.000Z' });
    expect(judgeSourceUploadLink(link({ 'X-Amz-SignedHeaders': `${PUT_SIGNED};x-amz-checksum-sha256`, 'x-id': 'PutObject' }), { ...put, sha256: SHA }).ok).toBe(true);
    expect(judgeSourceUploadLink(link({ 'X-Amz-SignedHeaders': 'content-length;content-type;host' }), unconditional).ok).toBe(true);
    expect(judgeSourceUploadLink(link(partQuery), part).ok).toBe(true);
    expect(judgeSourceUploadLink(link({ ...partQuery, 'X-Amz-SignedHeaders': 'content-length;host;x-amz-checksum-sha256', 'x-id': 'UploadPart' }), { ...part, sha256: SHA }).ok).toBe(true);
  });

  it.each<[string, Record<string, string>, SourceUploadLinkExpectation, string[]?]>([
    ['a PUT signing no if-none-match', { 'X-Amz-SignedHeaders': 'content-length;content-type;host' }, put],
    ['a PUT signing if-none-match for a server without conditional writes', { 'X-Amz-SignedHeaders': PUT_SIGNED }, unconditional],
    ['a PUT signing no content-length', { 'X-Amz-SignedHeaders': 'content-type;host;if-none-match' }, put],
    ['a PUT signing only host, as a read does', { 'X-Amz-SignedHeaders': 'host' }, put],
    ['a PUT whose checksum was asked for and not signed', { 'X-Amz-SignedHeaders': PUT_SIGNED }, { ...put, sha256: SHA }],
    ['a PUT signing a checksum nobody gave', { 'X-Amz-SignedHeaders': `${PUT_SIGNED};x-amz-checksum-sha256` }, put],
    ['a PUT with a part number', { 'X-Amz-SignedHeaders': PUT_SIGNED, partNumber: '1' }, put],
    ['a PUT with ?uploads (CreateMultipartUpload)', { 'X-Amz-SignedHeaders': PUT_SIGNED, uploads: '' }, put],
    ['a PUT with ?policy', { 'X-Amz-SignedHeaders': PUT_SIGNED, policy: '' }, put],
    ['a PUT with ?lifecycle', { 'X-Amz-SignedHeaders': PUT_SIGNED, lifecycle: '' }, put],
    ['a PUT with a read override', { 'X-Amz-SignedHeaders': PUT_SIGNED, 'response-content-type': 'text/html' }, put],
    ['a PUT with the x-id of a part', { 'X-Amz-SignedHeaders': PUT_SIGNED, 'x-id': 'UploadPart' }, put],
    ['a PUT with an SDK checksum parameter', { 'X-Amz-SignedHeaders': PUT_SIGNED, 'x-amz-sdk-checksum-algorithm': 'CRC32' }, put],
    ['a part signing if-none-match', { ...partQuery, 'X-Amz-SignedHeaders': 'content-length;host;if-none-match' }, part],
    ['a part signing no content-length', { ...partQuery, 'X-Amz-SignedHeaders': 'host' }, part],
    ['a part of another number', { ...partQuery, partNumber: '4' }, part],
    ['a part of another upload', { ...partQuery, uploadId: 'up-2' }, part],
    ['a part with no number', partQuery, part, ['partNumber']],
    ['a part with no upload id', partQuery, part, ['uploadId']],
    ['a part with the x-id of a PUT', { ...partQuery, 'x-id': 'PutObject' }, part],
    ['a part living past the cap', { ...partQuery, 'X-Amz-Expires': '301' }, part],
  ])('refuses %s', (_name, query, expect_, drop) => {
    expect(judgeSourceUploadLink(link(query, drop), expect_).ok).toBe(false);
  });

  it('refuses a link to another key', () => {
    expect(judgeSourceUploadLink(link({ 'X-Amz-SignedHeaders': PUT_SIGNED }), { ...put, key: 'team/other.mov' }).ok).toBe(false);
  });

  it('names the headers the client must send, every value the platform chose', () => {
    expect(sourceUploadLinkHeaders({ kind: 'put', contentLength: 10, contentType: 'video/quicktime', ifNoneMatch: true })).toEqual({
      'content-length': '10',
      'content-type': 'video/quicktime',
      'if-none-match': '*',
    });
    expect(sourceUploadLinkHeaders({ kind: 'put', contentLength: 10, contentType: 'video/quicktime', ifNoneMatch: false })).toEqual({ 'content-length': '10', 'content-type': 'video/quicktime' });
    expect(sourceUploadLinkHeaders({ kind: 'part', contentLength: 16 * MiB, sha256: SHA })).toEqual({ 'content-length': String(16 * MiB), 'x-amz-checksum-sha256': SHA });
  });
});

describe("the binding's mode", () => {
  const binding = { boundAt: '2026-12-24T10:00:00.000Z' };
  it('is read by default, and for anything unreadable', () => {
    expect(sourceBindingModeOf(binding, undefined)).toBe('read');
    expect(sourceBindingModeOf(binding, null)).toBe('read');
    expect(sourceBindingModeOf(binding, { mode: 'write', boundAt: binding.boundAt, setAt: binding.boundAt })).toBe('read');
    expect(sourceBindingModeOf(binding, 'read-write')).toBe('read');
  });

  it('is read-write only when the tenant chose it for this very binding', () => {
    const chosen = { mode: 'read-write', boundAt: binding.boundAt, setAt: '2026-12-24T11:00:00.000Z' };
    expect(sourceBindingModeOf(binding, chosen)).toBe('read-write');
    expect(sourceBindingModeOf({ boundAt: '2026-12-24T12:00:00.000Z' }, chosen)).toBe('read');
    expect(sourceBindingModeOf(binding, { ...chosen, mode: 'read' })).toBe('read');
  });

  // #4315 (B3): a choice belongs to one credential too. A row in the shape written before generations existed
  // counts while the connection keeps none, and reads read from the first rotation on.
  it('is read-write only for the credential it was chosen with, and a row of the earlier shape until the first rotation', () => {
    const legacy = { mode: 'read-write', boundAt: binding.boundAt, setAt: '2026-12-24T11:00:00.000Z' };
    const gen = (generation: number) => ({ generation, rotatedAt: '2026-12-25T00:00:00.000Z' });
    expect(sourceBindingModeOf(binding, legacy, undefined)).toBe('read-write');
    expect(sourceBindingModeOf(binding, legacy, gen(1))).toBe('read');
    expect(sourceBindingModeOf(binding, { ...legacy, generation: 2 }, gen(2))).toBe('read-write');
    expect(sourceBindingModeOf(binding, { ...legacy, generation: 2 }, gen(3))).toBe('read');
    expect(sourceBindingModeOf(binding, { ...legacy, generation: 2 }, undefined)).toBe('read');
  });

  it('is kept outside the binding and the connector state prefixes', () => {
    const key = sourceBindingModeKey('01SCOPE');
    expect(key).toBe('vc:mode:01SCOPE');
    expect(key.startsWith('vc:binding:') || key.startsWith('vc:state:')).toBe(false);
  });
});

describe('sourceWrites', () => {
  const write = { provider: 'acme.files', permission: 'files:upload', entityType: 'folder', maxBytes: GiB };

  it('parses on a manifest', () => {
    const manifest = moduleManifest.parse({
      id: '@test/w',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: 'files:upload', description: 'upload' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './m', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'w',
      sourceWrites: [{ ...write, contentTypes: ['video/*', 'application/pdf'] }],
    });
    expect(manifest.sourceWrites?.[0]?.maxBytes).toBe(GiB);
  });

  it.each<[string, Record<string, unknown>]>([
    ["a ceiling over the platform's 50 GiB", { maxBytes: SOURCE_UPLOAD_MAX_BYTES + 1 }],
    ['a provider with no namespace', { provider: 'files' }],
    ["an entity in the kernel's namespace", { entityType: 'principal' }],
    ['a malformed type', { contentTypes: ['pdf'] }],
    ['an unknown member', { replace: true }],
  ])('refuses %s', (_name, patch) => {
    expect(sourceWriteDeclaration.safeParse({ ...write, ...patch }).success).toBe(false);
  });

  it('holds a set of declarations together: a key some module declares, and one entry per provider', () => {
    const modules = [{ manifest: { id: 'files', permissions: [{ key: 'files:upload' }] } }];
    expect(sourceWriteDeclarationOffences([{ provider: 'acme.files', permission: 'files:upload' }], modules)).toEqual([]);
    expect(sourceWriteDeclarationOffences([{ provider: 'acme.files', permission: 'files:other' }], modules)).toEqual([expect.stringMatching(/'files:other', which no registered module declares/)]);
    const twice = [{ provider: 'acme.files', permission: 'files:upload' }, { provider: 'acme.files', permission: 'files:upload' }];
    expect(sourceWriteDeclarationOffences(twice, modules)).toEqual([expect.stringMatching(/declared more than once/)]);
  });
});

describe('the session wires', () => {
  it('records the outcomes a session ends with, and no other', () => {
    for (const o of ['completed', 'aborted', 'expired', 'landed-by-sync', 'source_item_exists', 'source_unreachable']) expect(sourceUploadOutcome.parse(o)).toBe(o);
    expect(sourceUploadOutcome.safeParse('issued').success).toBe(false);
  });

  it('carries hashes on completion, never a key or an etag', () => {
    const body = { scopeId: '01HZZZZZZZZZZZZZZZZZZZZZZB', sessionId: 's1', event: { kind: 'ended', outcome: 'completed', keyHash: 'a'.repeat(64) } };
    expect(sourceUploadSettleBody.safeParse(body).success).toBe(true);
    expect(sourceUploadSettleBody.safeParse({ ...body, event: { ...body.event, keyHash: 'team/big.mov' } }).success).toBe(false);
    expect(sourceUploadSettleBody.safeParse({ ...body, event: { ...body.event, key: 'team/big.mov' } }).success).toBe(false);
  });
});

describe('the upload role (§5.1)', () => {
  const binding = { scopeId: SCOPE, operation: 'files/land', permission: 'files:land', options: {}, declared: {}, boundAt: '2026-12-24T10:00:00.000Z' };
  const call = (request: unknown) => ({
    role: 'upload',
    provider: 'acme.files',
    connection: { id: '01J00000000000000000000000', tenantId: TENANT, vertical: 'todo', provider: 'acme.files', externalAccountRef: null, expiresAt: null, secret: {} },
    scopeId: SCOPE,
    binding,
    request,
    state: [],
  });

  it('carries each step on the connector-call wire, and nothing the step does not name', () => {
    const start = { op: 'start', key: 'team/a.mov', size: 10, contentType: 'video/mp4', plan: { kind: 'single' } };
    expect(sourceUploadCall.safeParse(start).success).toBe(true);
    expect(sourceUploadCall.safeParse({ ...start, uploadId: 'u' }).success).toBe(false);
    const parsed = connectorCallRequest.safeParse(call(start));
    expect(parsed.success).toBe(true);
    expect(connectorCallRequest.safeParse(call({ ...start, op: 'delete' })).success).toBe(false);
  });

  it('signs at most 100 parts a call, each within the platform-capped life', () => {
    const parts = (n: number, ttl = 300) => ({
      op: 'parts', key: 'team/a.mov', uploadId: 'u1', contentType: 'video/mp4', expiresInSeconds: ttl, ifNoneMatch: false,
      parts: Array.from({ length: n }, (_, i) => ({ number: i + 1, size: 16 * MiB })),
    });
    expect(sourceUploadCall.safeParse(parts(100)).success).toBe(true);
    expect(sourceUploadCall.safeParse(parts(101)).success).toBe(false);
    expect(sourceUploadCall.safeParse(parts(1, 301)).success).toBe(false);
  });

  it("holds each step's answer to that step's schema", () => {
    expect(sourceUploadAnswerOf('start', { ok: true, uploadId: null })).toEqual({ ok: true, uploadId: null });
    expect(() => sourceUploadAnswerOf('start', { ok: true, uploadId: null, key: 'x' })).toThrow();
    expect(() => sourceUploadAnswerOf('complete', { ok: false, refused: 'whatever' })).toThrow();
    expect(sourceUploadAnswerOf('status', { ok: true, single: null })).toEqual({ ok: true, single: null });
  });

  it('a relay request carries no key and no upload id: the platform holds both', () => {
    const common = { tenantId: TENANT, scopeId: SCOPE, proof: `sbsu_${'a'.repeat(43)}`, connectionId: 'conn-1', sessionId: 's1' };
    expect(sourceUploadRelayRequest.status.safeParse(common).success).toBe(true);
    expect(sourceUploadRelayRequest.status.safeParse({ ...common, key: 'team/a.mov' }).success).toBe(false);
    expect(sourceUploadRelayRequest.abort.safeParse({ ...common, uploadId: 'u1' }).success).toBe(false);
  });
});

describe('the open-upload record and the parts check (§5.5, §5.8, §5.9)', () => {
  const plan = { kind: 'multipart' as const, partSize: 16 * MiB, partCount: 3 };
  const size = 40 * MiB;
  const listed = [
    { number: 1, size: 16 * MiB, etag: '"a"' },
    { number: 2, size: 16 * MiB, etag: '"b"' },
    { number: 3, size: 8 * MiB, etag: '"c"' },
  ];

  it('admits exactly the plan', () => {
    expect(sourceUploadPartsRefusal(plan, size, listed)).toBeNull();
    expect(sourceUploadPartsRefusal(plan, size, [...listed].reverse(), [{ number: 2, etag: '"b"' }])).toBeNull();
  });

  it.each([
    ['a part missing', listed.slice(0, 2), undefined],
    ['a part beyond the plan', [...listed, { number: 4, size: 1, etag: '"d"' }], undefined],
    ['a gap in the numbers', [listed[0]!, listed[1]!, { ...listed[2]!, number: 4 }], undefined],
    ['a part of another size', [listed[0]!, { ...listed[1]!, size: 16 * MiB - 1 }, listed[2]!], undefined],
    ['a total other than the declared size', [listed[0]!, listed[1]!, { ...listed[2]!, size: 8 * MiB + 1 }], undefined],
    ["an etag the storage does not list", listed, [{ number: 1, etag: '"z"' }]],
  ])('refuses %s', (_what, parts, etags) => {
    expect(sourceUploadPartsRefusal(plan, size, parts, etags)).not.toBeNull();
  });

  it('expires 24 hours after the last call, and never past 7 days from the start', () => {
    const start = '2026-12-24T00:00:00.000Z';
    expect(sourceUploadExpiry(start, Date.parse(start))).toBe('2026-12-25T00:00:00.000Z');
    expect(sourceUploadExpiry(start, Date.parse('2026-12-30T12:00:00.000Z'))).toBe('2026-12-31T00:00:00.000Z');
  });

  it('keeps the key and the upload id on the platform record only', () => {
    const record = { sessionId: 's1', scopeId: SCOPE, key: 'team/a.mov', uploadId: 'u1', plan, size, contentType: 'video/mp4', startedAt: '2026-12-24T00:00:00.000Z', expiresAt: '2026-12-25T00:00:00.000Z', aborts: 0 };
    expect(sourceUploadRecord.safeParse(record).success).toBe(true);
    expect(sourceUploadRecord.safeParse({ ...record, aborts: -1 }).success).toBe(false);
  });
});

describe('where a binding points, in words (#4315)', () => {
  const binding = { boundAt: '2026-12-01T00:00:00.000Z', options: { root: { volume: 'records', path: 'team' }, depth: 2, empty: '', list: ['x'] } };

  it('takes the text the connector gave for this binding, and its options in key order otherwise', () => {
    expect(sourceBindingRootText(binding, { label: 'Team records', boundAt: binding.boundAt })).toBe('Team records');
    expect(sourceBindingRootText(binding, { label: 'Old', boundAt: '2026-11-01T00:00:00.000Z' })).toBe('depth: 2, root.path: team, root.volume: records');
    expect(sourceBindingRootText({ ...binding, options: {} }, null)).toBeNull();
  });

  it('bounds what options it shows', () => {
    const many = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`k${i}`, 'v'.repeat(500)]));
    const text = sourceBindingRootText({ ...binding, options: many }, undefined)!;
    expect(text.split(', ')).toHaveLength(6);
    expect(text.length).toBeLessThan(6 * 130);
  });
});

