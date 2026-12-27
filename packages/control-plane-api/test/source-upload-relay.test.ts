import { describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  sourceUploadRecordKey,
  type Connection,
  type FileSourceChange,
  type ProviderUploadLimits,
  type ResolvedItem,
  type ScopeId,
  type SourceUploadCall,
  type SourceUploadRedeemBody,
  type SourceUploadRedeemed,
  type SourceUploadSettleBody,
  type SourceUploadStep,
  type TenantId,
  sourceBindingModeKey,
} from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { cleanUpExpiredSourceUploads, endSourceUploads, SOURCE_UPLOAD_GONE_ATTEMPTS, relaySourceUpload, setSourceBindingMode, type SourceUploadEndDeps, type SourceUploadPrepared, type SourceUploadRelayOptions } from '../src/index.js';

/**
 * #4315 (§5.1–§5.11, §12 steps 10–12): the upload relay's checks, one case per refusal it answers, with
 * what each settles, what it leaves recorded, and what it asked the provider. The provider is an
 * in-memory S3-compatible fixture that signs links the platform's check admits, and can be switched
 * to honour no conditional write or to require equal parts. The type and the caps are the scope's to
 * refuse, at the mint (the kernel's upload suite, run on both hosts).
 */
const TENANT = '01JZ0000000000000000TEN001' as TenantId;
const SCOPE = '01JZ0000000000000000SCP001' as ScopeId;
const actor = platformActorId.parse('01JZ0000000000000000ACT001');
const NOW = Date.parse('2026-12-24T12:00:00Z');
const PROOF = 'sbsu_' + 'A'.repeat(43);
const SESSION = '01JZ0000000000000000SES001';
const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const LIMITS: ProviderUploadLimits = { singlePutMaxBytes: 5 * GiB, partMinBytes: 5 * MiB, partMaxBytes: 5 * GiB, maxParts: 10_000, maxObjectBytes: 1 * GiB, uniformParts: true };

type Op = SourceUploadCall['op'];

/** An S3-compatible server in memory: objects, multipart uploads, and the links it signs. */
class FixtureS3 {
  objects = new Map<string, { size: number; etag: string; contentType: string }>();
  uploads = new Map<string, { key: string; parts: Map<number, { size: number; etag: string }> }>();
  calls: SourceUploadCall[] = [];
  next = 0;
  constructor(
    readonly opts: {
      conditionalCreate: boolean;
      uniformParts: boolean;
      /** Answer an op as a refusal, or as no answer at all. */
      fail?: Partial<Record<Op, 'unreachable' | 'credential' | 'exists' | 'none'>>;
      /** Sign links pointing somewhere else. */
      badLinks?: boolean;
      /** Resolve the completed object as another key. */
      resolveAs?: string;
      /** Never answer an op. */
      hang?: Op;
    },
  ) {}

  count(op: Op): number {
    return this.calls.filter((c) => c.op === op).length;
  }

  /** The browser sending a single `PUT`. */
  put(key: string, size: number, contentType = 'video/mp4'): void {
    this.objects.set(key, { size, etag: `"put-${size}"`, contentType });
  }

  /** The browser sending one part. */
  uploadPart(key: string, number: number, size: number): void {
    const upload = [...this.uploads.values()].find((u) => u.key === key)!;
    upload.parts.set(number, { size, etag: `"p${number}-${size}"` });
  }

  private link(key: string, query: Record<string, string>): string {
    const params: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': 'AKIDEXAMPLE/20261224/us-east-1/s3/aws4_request',
      'X-Amz-Date': '20261224T120000Z',
      'X-Amz-Expires': '300',
      'X-Amz-Signature': 'a'.repeat(64),
      ...query,
    };
    const host = this.opts.badLinks ? 'elsewhere.example.org' : 'files.example.net';
    return `https://${host}/archive/${key}?${Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
  }

  private resolved(key: string): ResolvedItem | null {
    const o = this.objects.get(key);
    if (!o) return null;
    const path = this.opts.resolveAs ?? key;
    return { itemId: path.replace(/^team\//, ''), path, size: o.size, contentType: o.contentType, etag: o.etag };
  }

  async call(request: SourceUploadCall): Promise<{ ok: true; answer: unknown } | { ok: false }> {
    this.calls.push(request);
    if (this.opts.hang === request.op) return new Promise(() => undefined);
    const fail = this.opts.fail?.[request.op];
    if (fail === 'none') return { ok: false };
    if (fail) return { ok: true, answer: { ok: false, refused: fail } };
    switch (request.op) {
      case 'start': {
        if (request.plan.kind === 'single') return { ok: true, answer: { ok: true, uploadId: null } };
        const uploadId = `up-${++this.next}`;
        this.uploads.set(uploadId, { key: request.key, parts: new Map() });
        return { ok: true, answer: { ok: true, uploadId } };
      }
      case 'parts': {
        const checksum = (p: { sha256?: string }) => (p.sha256 !== undefined ? ';x-amz-checksum-sha256' : '');
        const parts = request.parts.map((p) => ({
          number: p.number,
          expiresAt: '2026-12-24T12:05:00.000Z',
          url:
            request.uploadId === null
              ? this.link(request.key, { 'X-Amz-SignedHeaders': `content-length;content-type;host${request.ifNoneMatch ? ';if-none-match' : ''}${checksum(p)}`, 'x-id': 'PutObject' })
              : this.link(request.key, { partNumber: String(p.number), uploadId: request.uploadId, 'X-Amz-SignedHeaders': `content-length;host${checksum(p)}`, 'x-id': 'UploadPart' }),
        }));
        return { ok: true, answer: { ok: true, parts } };
      }
      case 'status': {
        if (request.uploadId === null) return { ok: true, answer: { ok: true, single: this.resolved(request.key) } };
        const upload = this.uploads.get(request.uploadId);
        const parts = [...(upload?.parts ?? new Map())].map(([number, p]) => ({ number, size: p.size, etag: p.etag }));
        return { ok: true, answer: { ok: true, parts } };
      }
      case 'complete': {
        const upload = this.uploads.get(request.uploadId);
        if (!upload) return { ok: true, answer: { ok: false, refused: 'incomplete' } };
        if (request.ifNoneMatch && this.opts.conditionalCreate && this.objects.has(request.key)) return { ok: true, answer: { ok: false, refused: 'exists' } };
        const sizes = request.parts.map((p) => upload.parts.get(p.number)?.size ?? -1);
        if (this.opts.uniformParts && sizes.slice(0, -1).some((s) => s !== sizes[0])) return { ok: true, answer: { ok: false, refused: 'incomplete' } };
        const size = sizes.reduce((a, b) => a + b, 0);
        this.objects.set(request.key, { size, etag: `"mp-${size}"`, contentType: 'video/mp4' });
        this.uploads.delete(request.uploadId);
        return { ok: true, answer: { ok: true, resolved: this.resolved(request.key)! } };
      }
      case 'abort':
        this.uploads.delete(request.uploadId);
        return { ok: true, answer: { ok: true } };
    }
  }
}

const connection = (over: Partial<Connection> = {}): Connection =>
  ({ id: 'conn-1', tenantId: TENANT, vertical: 'files', provider: 'acme.files', status: 'active', ownerScopeId: null, externalAccountRef: null, ...over }) as Connection;

interface WorldOptions {
  s3?: ConstructorParameters<typeof FixtureS3>[0];
  mode?: 'read' | 'read-write';
  prepared?: 'disconnected' | 'unsupported';
  conn?: Connection;
  redeemed?: Partial<SourceUploadRedeemed> | null;
  /** The record write fails (the platform could not record the provider's upload). */
  recordWriteFails?: boolean;
  land?: () => void;
  /** §4.14: the platform's counts of starts; `false` is a line reached. */
  caps?: { install?: boolean; person?: boolean };
  /** The binding's stored root, which a test may move after a start. */
  root?: { prefix: string };
}

function world(over: WorldOptions = {}) {
  const s3 = new FixtureS3(over.s3 ?? { conditionalCreate: true, uniformParts: true });
  const root = over.root ?? { prefix: 'team' };
  const state = new Map<string, unknown>();
  const redeems: SourceUploadRedeemBody[] = [];
  const settled: SourceUploadSettleBody['event'][] = [];
  const landed: FileSourceChange[] = [];
  const faults: string[] = [];
  const counts = { install: 0, person: 0 };
  let now = NOW;
  const host = {
    admin: {
      getScopeRecord: async () => ({ id: SCOPE, tenantId: TENANT, vertical: 'files', status: 'active', kind: 'install', forkedFrom: null }),
      connectionReach: async () => 'none',
      listConnections: async () => [over.conn ?? connection()],
      getConnectorState: async (_c: string, key: string) => state.get(key) ?? null,
      putConnectorState: async (_c: string, key: string, value: unknown) => {
        if (over.recordWriteFails && value !== null) throw new Error('the directory is down');
        if (value === null) state.delete(key);
        else state.set(key, value);
      },
      // The directory's compare-and-set on one row, with the batch it guards (#4315: the mode, on the generation).
      putConnectorStateFenced: async (_c: string, fence: { key: string; expected: unknown }, writes: { key: string; value: unknown }[]) => {
        if (JSON.stringify(state.get(fence.key) ?? null) !== JSON.stringify(fence.expected ?? null)) return false;
        for (const w of writes) state.set(w.key, w.value);
        return true;
      },
      listConnectorState: async (_c: string, prefix: string) => [...state].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      recordConnectionBindingChange: async () => {},
    },
  } as unknown as ScopeHost;
  const prepared = async (): Promise<SourceUploadPrepared> =>
    over.prepared
      ? { ok: false, why: over.prepared }
      : {
          ok: true,
          binding: { scopeId: SCOPE, operation: 'files/land', permission: 'files:land', options: { fileSourceRoot: { bucket: 'archive', prefix: root.prefix } }, declared: {}, boundAt: '2026-12-01T00:00:00.000Z' } as never,
          // The tenant's door (§19) writes `vc:mode:<scopeId>`; a world with none reads `over.mode`.
          mode: (state.get(sourceBindingModeKey(SCOPE)) as { mode?: 'read' | 'read-write' } | undefined)?.mode ?? over.mode ?? 'read-write',
          presign: { scheme: 's3-sigv4', urlStyle: 'path' },
          upload: { limits: LIMITS, conditionalCreate: s3.opts.conditionalCreate },
          typedHost: 'files.example.net',
          call: ((request: SourceUploadCall) => s3.call(request)) as never,
          land: async (change) => {
            over.land?.();
            landed.push(change);
          },
        };
  const redeemed: SourceUploadRedeemed | null = over.redeemed === null ? null : {
    sessionId: SESSION,
    step: 'start',
    mintedBy: 'P1',
    sessionMintedBy: 'P1',
    entity: { entityType: 'folder', entityId: 'f1' },
    size: 0,
    contentType: 'video/mp4',
    conflict: 'fail',
    maxBytes: 50 * GiB,
    plan: null,
    ...over.redeemed,
  };
  const options: SourceUploadRelayOptions = {
    proven: true,
    redeem: async (_, body) => {
      redeems.push(body);
      return redeemed && { ...redeemed, step: body.step, ...(body.target ? { size: body.target.size } : {}) };
    },
    settle: async (_, body) => void settled.push(body.event),
    uploader: prepared,
    now: () => now,
    linkRefused: (_, why) => void faults.push(why),
    ...(over.caps && {
      installCap: { hasRoom: async () => over.caps!.install !== false, count: async () => void (counts.install += 1) },
      withinPersonCap: async () => (counts.person += 1, over.caps!.person !== false),
    }),
  };
  const common = { tenantId: TENANT, scopeId: SCOPE, proof: PROOF, connectionId: 'conn-1', sessionId: SESSION };
  const step = <S extends SourceUploadStep>(s: S, more: Record<string, unknown> = {}) => relaySourceUpload(host, actor, s, { ...common, ...more }, options);
  const start = (target: Partial<{ directory: string; name: string; size: number; contentType: string; conflict: 'fail' | 'rename' }> = {}) =>
    step('start', { target: { directory: 'clips', name: 'a.mov', size: 10 * MiB, contentType: 'video/mp4', conflict: 'fail', ...target } });
  const record = () => state.get(sourceUploadRecordKey(SESSION)) as { key: string; uploadId: string | null; aborts: number; expiresAt: string } | undefined;
  const cleanUp = () =>
    cleanUpExpiredSourceUploads({ host, uploader: prepared, settle: async (_, body) => void settled.push(body.event), now: () => now }, connection());
  const end = (ending: { scopeId?: ScopeId; keep?: boolean } = {}, more: Partial<SourceUploadEndDeps> = {}) =>
    endSourceUploads(
      { host, actor, uploader: prepared, settle: async (_, body) => void settled.push(body.event), now: () => now, ...more },
      { tenantId: TENANT, connectionId: 'conn-1', ...ending },
    );
  /** Record another open multipart upload, as a start would have, at the provider and on the connection. */
  const plant = (sessionId: string, scopeId: ScopeId = SCOPE) => {
    const uploadId = `up-${sessionId}`;
    s3.uploads.set(uploadId, { key: `team/clips/${sessionId}.mov`, parts: new Map() });
    state.set(sourceUploadRecordKey(sessionId), { ...(state.get(sourceUploadRecordKey(SESSION)) as object), sessionId, scopeId, uploadId, key: `team/clips/${sessionId}.mov` });
  };
  return {
    host, prepared, s3, counts, state, redeems, settled, landed, faults, step, start, record, cleanUp, end, plant,
    advance: (ms: number) => void (now += ms),
  };
}

const reasonOf = async (p: Promise<unknown>) => {
  const e = await p.then(() => undefined, (err: unknown) => err);
  expect(e).toBeDefined();
  return (e as { extensions?: { reason?: string } }).extensions?.reason;
};
const ended = (w: ReturnType<typeof world>) => w.settled.filter((e) => e.kind === 'ended');

describe('relaySourceUpload: a whole upload (§5.1, §5.9)', () => {
  it('a single PUT: plans one link with every header signed, lands the file at the source, and settles it completed by hashes only', async () => {
    const w = world();
    expect(await w.start()).toEqual({ sessionId: SESSION, plan: { kind: 'single' }, expiresAt: '2026-12-25T12:00:00.000Z' });
    // The key is the platform's, from the stored root; it is on the record, never in an answer.
    expect(w.record()).toMatchObject({ key: 'team/clips/a.mov', uploadId: null });
    const { links } = await w.step('parts', { parts: [{ number: 1 }] });
    expect(links).toEqual([
      { number: 1, url: expect.stringContaining('x-id=PutObject'), expiresAt: '2026-12-24T12:05:00.000Z', headers: { 'content-length': String(10 * MiB), 'content-type': 'video/mp4', 'if-none-match': '*' } },
    ]);
    w.s3.put('team/clips/a.mov', 10 * MiB);
    expect(await w.step('complete')).toEqual({ itemId: 'clips/a.mov' });
    expect(w.landed).toEqual([
      { change: 'upsert', connectionId: 'conn-1', itemId: 'clips/a.mov', kind: 'file', path: 'clips/a.mov', name: 'a.mov', previousPath: null, size: 10 * MiB, contentType: 'video/mp4', lastModifiedAt: null, webUrl: null, content: 'at-source' },
    ]);
    expect(w.settled).toEqual([
      { kind: 'started', plan: { kind: 'single' } },
      { kind: 'activity', partLinks: 1, resumed: false },
      { kind: 'ended', outcome: 'completed', finalSize: 10 * MiB, etagHash: expect.stringMatching(/^[0-9a-f]{64}$/), keyHash: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(JSON.stringify(w.settled)).not.toContain('a.mov');
    expect(w.record()).toBeUndefined();
  });

  it('multipart: equal 16 MiB parts, part links signing only their length, completed from ListParts with If-None-Match', async () => {
    const w = world();
    const size = 40 * MiB;
    expect((await w.start({ size })).plan).toEqual({ kind: 'multipart', partSize: 16 * MiB, partCount: 3 });
    const { links } = await w.step('parts', { parts: [{ number: 1 }, { number: 2 }, { number: 3, sha256: `${'B'.repeat(43)}=` }] });
    expect(links.map((l) => l.headers)).toEqual([
      { 'content-length': String(16 * MiB) },
      { 'content-length': String(16 * MiB) },
      { 'content-length': String(8 * MiB), 'x-amz-checksum-sha256': `${'B'.repeat(43)}=` },
    ]);
    for (const [n, s] of [[1, 16 * MiB], [2, 16 * MiB], [3, 8 * MiB]] as const) w.s3.uploadPart('team/clips/a.mov', n, s);
    expect(await w.step('complete')).toEqual({ itemId: 'clips/a.mov' });
    expect(w.s3.calls.find((c) => c.op === 'complete')).toMatchObject({ ifNoneMatch: true, parts: [{ number: 1 }, { number: 2 }, { number: 3 }] });
    expect(w.landed).toHaveLength(1);
  });

  it('resumes after a dropped part: status reads ListParts, and only the missing part is signed again', async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    await w.step('parts', { parts: [{ number: 1 }, { number: 2 }, { number: 3 }] });
    w.s3.uploadPart('team/clips/a.mov', 1, 16 * MiB);
    w.s3.uploadPart('team/clips/a.mov', 3, 8 * MiB);
    expect(await w.step('status')).toEqual({ kind: 'multipart', received: [{ number: 1, size: 16 * MiB }, { number: 3, size: 8 * MiB }], missing: [2] });
    const again = await w.step('parts', { parts: [{ number: 2 }] });
    expect(again.links.map((l) => l.number)).toEqual([2]);
    expect(w.settled).toContainEqual({ kind: 'activity', partLinks: 0, resumed: true });
  });

  it('a call moves the expiry on, 24 hours idle but never past 7 days from the start', async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    w.advance(6.5 * 24 * 3600_000);
    await w.step('status');
    expect(w.record()!.expiresAt).toBe('2026-12-31T12:00:00.000Z');
  });
});

describe('relaySourceUpload: refusals (§5.11)', () => {
  it('source_upload_refused: a proof the scope refuses spends nothing and asks no provider', async () => {
    const w = world({ redeemed: null });
    expect(await reasonOf(w.start())).toBe('source_upload_refused');
    expect(w.s3.calls).toEqual([]);
    expect(w.settled).toEqual([]);
  });

  it('rate_limited: an install over its hour of starts spends no proof and asks no provider', async () => {
    const w = world({ caps: { install: false } });
    const e = await w.start().then(() => undefined, (err: unknown) => err);
    expect(errorCodeOf(e)).toBe('rate_limited');
    expect(w.redeems).toEqual([]);
    expect(w.s3.calls).toEqual([]);
    expect(w.settled).toEqual([]);
  });

  it("rate_limited: a person over their share of the install has spent the proof, the start is ended, asking no provider, and the install's hour is not used", async () => {
    const w = world({ caps: { person: false } });
    const e = await w.start().then(() => undefined, (err: unknown) => err);
    expect(errorCodeOf(e)).toBe('rate_limited');
    expect(w.redeems).toHaveLength(1);
    expect(w.s3.calls).toEqual([]);
    expect(ended(w)).toEqual([{ kind: 'ended', outcome: 'source_upload_refused' }]);
    // A start refused for the person is not counted against the install's hour.
    expect(w.counts.install).toBe(0);
  });

  it('counts a start and nothing after it: a later step of an upload already begun is never refused by a cap', async () => {
    const w = world({ caps: {} });
    await w.start();
    await w.step('parts', { parts: [{ number: 1 }] });
    expect(w.counts).toEqual({ install: 1, person: 1 });
  });

  it('source_upload_expired: a later step of an upload the platform holds no record of', async () => {
    const w = world();
    expect(await reasonOf(w.step('parts', { parts: [{ number: 1 }] }))).toBe('source_upload_expired');
    expect(w.s3.calls).toEqual([]);
  });

  it('source_write_refused: a folder connected to read only refuses before the provider is asked, and ends the start', async () => {
    const w = world({ mode: 'read' });
    expect(await reasonOf(w.start())).toBe('source_write_refused');
    expect(w.s3.calls).toEqual([]);
    expect(ended(w)).toEqual([{ kind: 'ended', outcome: 'source_write_refused' }]);
  });

  it('source_presign_unsupported: a connector that declares no upload', async () => {
    const w = world({ prepared: 'unsupported' });
    expect(await reasonOf(w.start())).toBe('source_presign_unsupported');
  });

  it.each(['revoked', 'expired'] as const)('source_disconnected: a connection %s', async (status) => {
    const w = world({ conn: connection({ status }) });
    expect(await reasonOf(w.start())).toBe('source_disconnected');
    expect(w.s3.calls).toEqual([]);
  });

  // `error` says the connection's last use failed, and closes nothing: the next good use sets it active.
  it("a connection in error still starts an upload, takes the upload's own abort, and has its open uploads ended", async () => {
    const w = world({ conn: connection({ status: 'error' }) });
    expect((await w.start({ size: 40 * MiB })).plan).toMatchObject({ kind: 'multipart' });
    w.plant('S2');
    await w.step('abort');
    expect(w.s3.count('abort')).toBe(1);
    expect(await w.end()).toEqual({ aborted: 1, left: 0, kept: 0 });
    expect(w.s3.count('abort')).toBe(2);
  });

  it('source_name_refused: a name outside the grammar is never sent to the provider', async () => {
    const w = world();
    expect(await reasonOf(w.start({ name: '..' }))).toBe('source_name_refused');
    expect(w.s3.calls).toEqual([]);
  });

  it("source_upload_too_large: over the provider's largest object, refused before anything is sent", async () => {
    const w = world();
    expect(await reasonOf(w.start({ size: 2 * GiB }))).toBe('source_upload_too_large');
    expect(w.s3.calls).toEqual([]);
  });

  it('source_item_exists at the start (`fail`): the HEAD finds the name taken, and nothing is started', async () => {
    const w = world();
    w.s3.put('team/clips/a.mov', 1);
    expect(await reasonOf(w.start())).toBe('source_item_exists');
    expect(w.s3.count('start')).toBe(0);
  });

  it("`rename` writes under the platform's own name, and refuses only when that is taken too", async () => {
    const w = world();
    w.s3.put('team/clips/a.mov', 1);
    await w.start({ conflict: 'rename' });
    expect(w.record()!.key).toBe(`team/clips/a (${SESSION.slice(-8).toLowerCase()}).mov`);
    const taken = world();
    taken.s3.put('team/clips/a.mov', 1);
    taken.s3.put(`team/clips/a (${SESSION.slice(-8).toLowerCase()}).mov`, 1);
    expect(await reasonOf(taken.start({ conflict: 'rename' }))).toBe('source_item_exists');
  });

  it('source_item_exists at completion: the provider refuses the overwrite, and the session and its record stay open', async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    for (const [n, s] of [[1, 16 * MiB], [2, 16 * MiB], [3, 8 * MiB]] as const) w.s3.uploadPart('team/clips/a.mov', n, s);
    w.s3.put('team/clips/a.mov', 5); // another writer, meanwhile
    expect(await reasonOf(w.step('complete'))).toBe('source_item_exists');
    expect(ended(w)).toEqual([]);
    expect(w.record()).toMatchObject({ uploadId: 'up-1' });
    expect(w.s3.objects.get('team/clips/a.mov')!.size).toBe(5);
  });

  it("without conditional writes, a small file is one part, so 'fail' holds against a file that appears after the start", async () => {
    const w = world({ s3: { conditionalCreate: false, uniformParts: true } });
    // No single PUT: it would write the key itself, before any last look at the name could refuse it.
    expect(await w.start()).toMatchObject({ plan: { kind: 'multipart', partSize: 16 * MiB, partCount: 1 } });
    expect(w.record()).toMatchObject({ uploadId: 'up-1' });
    const { links } = await w.step('parts', { parts: [{ number: 1 }] });
    expect(links[0]!.url).toContain('x-id=UploadPart');
    expect(links[0]!.headers).toEqual({ 'content-length': String(10 * MiB) });
    w.s3.uploadPart('team/clips/a.mov', 1, 10 * MiB);
    // Someone else writes the same name between the start and the completion.
    w.s3.put('team/clips/a.mov', 5);
    expect(await reasonOf(w.step('complete'))).toBe('source_item_exists');
    expect(w.s3.count('complete')).toBe(0);
    expect(w.s3.objects.get('team/clips/a.mov')!.size).toBe(5);
    expect(w.landed).toEqual([]);
  });

  it('without conditional writes, a second HEAD refuses the completion before it is made', async () => {
    const w = world({ s3: { conditionalCreate: false, uniformParts: true } });
    await w.start({ size: 40 * MiB });
    for (const [n, s] of [[1, 16 * MiB], [2, 16 * MiB], [3, 8 * MiB]] as const) w.s3.uploadPart('team/clips/a.mov', n, s);
    w.s3.put('team/clips/a.mov', 5);
    expect(await reasonOf(w.step('complete'))).toBe('source_item_exists');
    expect(w.s3.count('complete')).toBe(0);
    expect(w.record()).toBeDefined();
  });

  it.each([
    ['a part missing', [[1, 16 * MiB], [2, 16 * MiB]], undefined],
    ['a part of another size', [[1, 16 * MiB], [2, 15 * MiB], [3, 8 * MiB]], undefined],
    ['an etag the client read that the storage does not list', [[1, 16 * MiB], [2, 16 * MiB], [3, 8 * MiB]], [{ number: 1, etag: '"forged"' }]],
  ] as const)('source_upload_incomplete: %s, and the session stays open', async (_what, parts, etags) => {
    const w = world();
    await w.start({ size: 40 * MiB });
    for (const [n, s] of parts) w.s3.uploadPart('team/clips/a.mov', n, s);
    expect(await reasonOf(w.step('complete', etags ? { etags } : {}))).toBe('source_upload_incomplete');
    expect(w.s3.count('complete')).toBe(0);
    expect(ended(w)).toEqual([]);
  });

  it('source_upload_incomplete: a single PUT whose file is not there', async () => {
    const w = world();
    await w.start();
    expect(await reasonOf(w.step('complete'))).toBe('source_upload_incomplete');
  });

  describe('the upload completes only into the folder it was started for, checked at completion', () => {
    const FOLDER = { directory: 'clips', name: 'a.mov' };
    it('the folder the app names now is the one it started for: completes; no folder named: as before', async () => {
      for (const more of [{ folder: FOLDER }, {}]) {
        const w = world();
        await w.start();
        w.s3.put('team/clips/a.mov', 10 * MiB);
        expect(await w.step('complete', more)).toEqual({ itemId: 'clips/a.mov' });
      }
    });

    it('another directory or name is refused before the provider is asked, and the session stays open', async () => {
      const w = world({ s3: { conditionalCreate: true, uniformParts: true } });
      await w.start({ size: 40 * MiB });
      for (const [n, s] of [[1, 16 * MiB], [2, 16 * MiB], [3, 8 * MiB]] as const) w.s3.uploadPart('team/clips/a.mov', n, s);
      const asked = w.s3.calls.length;
      for (const folder of [{ directory: 'clips-moved', name: 'a.mov' }, { directory: 'clips', name: 'b.mov' }, { directory: '../x', name: 'a.mov' }]) {
        expect(await reasonOf(w.step('complete', { folder }))).toBe('source_upload_folder_changed');
      }
      // Not one call to the provider: no listing, no HEAD, no completion, no abort.
      expect(w.s3.calls.length).toBe(asked);
      expect([ended(w), w.record() !== undefined]).toEqual([[], true]);
      // The same session still completes into the folder it was started for.
      expect(await w.step('complete', { folder: FOLDER })).toEqual({ itemId: 'clips/a.mov' });
    });

    it("a `rename` upload is for the folder too: the platform's own name is recognised", async () => {
      const w = world();
      w.s3.put('team/clips/a.mov', 1);
      await w.start({ conflict: 'rename' });
      expect(await reasonOf(w.step('complete', { folder: { directory: 'clips-moved', name: 'a.mov' } }))).toBe('source_upload_folder_changed');
      w.s3.put(w.record()!.key, 10 * MiB);
      expect(await w.step('complete', { folder: FOLDER })).toMatchObject({ itemId: expect.stringContaining('clips/a (') });
    });

    it('a root the binding no longer holds the key under is refused before the provider is asked, with no folder named', async () => {
      const root = { prefix: 'team' };
      const w = world({ root, s3: { conditionalCreate: true, uniformParts: true } });
      await w.start({ size: 40 * MiB });
      for (const [n, s] of [[1, 16 * MiB], [2, 16 * MiB], [3, 8 * MiB]] as const) w.s3.uploadPart('team/clips/a.mov', n, s);
      root.prefix = 'other';
      const asked = w.s3.calls.length;
      expect(await reasonOf(w.step('complete'))).toBe('source_upload_folder_changed');
      expect(w.s3.calls.length).toBe(asked);
      expect([ended(w), w.record() !== undefined]).toEqual([[], true]);
      // The upload can still be ended, with the key it was started under, whatever the root is now.
      await w.step('abort');
      expect([w.s3.count('abort'), w.record()]).toEqual([1, undefined]);
    });
  });

  it('source_item_gone: an upload resolved outside the folder lands nothing, deletes nothing, and records the refusal', async () => {
    const w = world({ s3: { conditionalCreate: true, uniformParts: true, resolveAs: 'elsewhere/a.mov' } });
    await w.start();
    w.s3.put('team/clips/a.mov', 10 * MiB);
    expect(await reasonOf(w.step('complete'))).toBe('source_item_gone');
    expect(w.landed).toEqual([]);
    expect(w.s3.objects.has('team/clips/a.mov')).toBe(true);
    expect(ended(w)).toEqual([{ kind: 'ended', outcome: 'source_item_gone' }]);
  });

  it('source_unreachable: a link outside §4.6 is dropped unseen, and counted against the connector', async () => {
    const w = world({ s3: { conditionalCreate: true, uniformParts: true, badLinks: true } });
    await w.start();
    expect(await reasonOf(w.step('parts', { parts: [{ number: 1 }] }))).toBe('source_unreachable');
    expect(w.faults).toHaveLength(1);
    expect(w.faults[0]).not.toContain('elsewhere');
  });

  it.each([
    ['source_unreachable', 'unreachable'],
    ['source_unreachable', 'none'],
    ['source_credential_refused', 'credential'],
  ] as const)('%s: the provider answered %s', async (reason, fail) => {
    const w = world({ s3: { conditionalCreate: true, uniformParts: true, fail: { start: fail } } });
    expect(await reasonOf(w.start({ size: 40 * MiB }))).toBe(reason);
    expect(ended(w)).toEqual([{ kind: 'ended', outcome: reason }]);
  });

  it('a record that cannot be written after the provider started the upload aborts it at once', async () => {
    const w = world({ recordWriteFails: true });
    expect(await reasonOf(w.start({ size: 40 * MiB }))).toBe('source_unreachable');
    expect(w.s3.calls.map((c) => c.op)).toEqual(['status', 'start', 'abort']);
    expect(w.s3.uploads.size).toBe(0);
  });

  it('a later step refused for the connection leaves the session open, for its record to expire', async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    const later = world({ mode: 'read' });
    later.state.set(sourceUploadRecordKey(SESSION), w.record());
    expect(await reasonOf(later.step('status'))).toBe('source_write_refused');
    expect(ended(later)).toEqual([]);
  });
});

describe('relaySourceUpload: abort (§5.8)', () => {
  it("ends the provider's upload and the session, even once the folder is switched to read", async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    const read = world({ mode: 'read' });
    read.state.set(sourceUploadRecordKey(SESSION), w.record());
    read.s3.uploads.set('up-1', { key: 'team/clips/a.mov', parts: new Map() });
    expect(await read.step('abort')).toEqual({});
    expect(read.s3.uploads.size).toBe(0);
    expect(ended(read)).toEqual([{ kind: 'ended', outcome: 'aborted' }]);
    expect(read.record()).toBeUndefined();
  });

  it('a failed abort keeps the record, for the alarm to retry', async () => {
    const w = world({ s3: { conditionalCreate: true, uniformParts: true, fail: { abort: 'unreachable' } } });
    await w.start({ size: 40 * MiB });
    expect(await reasonOf(w.step('abort'))).toBe('source_unreachable');
    expect(w.record()).toBeDefined();
  });

  it('a single PUT already written is left where it is', async () => {
    const w = world();
    await w.start();
    w.s3.put('team/clips/a.mov', 10 * MiB);
    await w.step('abort');
    expect(w.s3.objects.has('team/clips/a.mov')).toBe(true);
    expect(w.s3.count('abort')).toBe(0);
  });
});

describe('cleanUpExpiredSourceUploads (§5.8, §12 step 12)', () => {
  it('aborts an expired multipart upload and settles it expired; leaves an upload it did not start, and one not yet expired', async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    w.s3.uploads.set('theirs', { key: 'team/clips/their.mov', parts: new Map() });
    expect(await w.cleanUp()).toEqual({ aborted: 0, landedBySync: 0, expired: 0, failed: 0, left: 0 });
    w.advance(25 * 3600_000);
    expect(await w.cleanUp()).toEqual({ aborted: 1, landedBySync: 0, expired: 0, failed: 0, left: 0 });
    expect([...w.s3.uploads.keys()]).toEqual(['theirs']);
    expect(ended(w)).toEqual([{ kind: 'ended', outcome: 'expired' }]);
    expect(w.record()).toBeUndefined();
  });

  it('a failed abort keeps its record and is retried at the next alarm', async () => {
    const w = world({ s3: { conditionalCreate: true, uniformParts: true, fail: { abort: 'unreachable' } } });
    await w.start({ size: 40 * MiB });
    w.advance(25 * 3600_000);
    expect((await w.cleanUp()).failed).toBe(1);
    expect(w.record()).toMatchObject({ aborts: 1 });
    delete w.s3.opts.fail;
    expect((await w.cleanUp()).aborted).toBe(1);
    expect(w.record()).toBeUndefined();
  });

  it('an upload whose binding or scope stays gone is retried a bounded number of alarms, then settled source_disconnected and left', async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    const gone = world({ prepared: 'disconnected' });
    gone.state.set(sourceUploadRecordKey(SESSION), w.record());
    gone.advance(25 * 3600_000);
    for (let i = 1; i < SOURCE_UPLOAD_GONE_ATTEMPTS; i++) expect((await gone.cleanUp()).failed).toBe(1);
    expect(await gone.cleanUp()).toEqual({ aborted: 0, landedBySync: 0, expired: 0, failed: 0, left: 1 });
    expect(ended(gone)).toEqual([{ kind: 'ended', outcome: 'source_disconnected' }]);
    expect(gone.record()).toBeUndefined();
  });

  it('a single PUT never completed: landed-by-sync when its file is there, expired when it is not; neither deletes anything', async () => {
    const there = world();
    await there.start();
    there.s3.put('team/clips/a.mov', 10 * MiB);
    there.advance(25 * 3600_000);
    expect((await there.cleanUp()).landedBySync).toBe(1);
    expect(ended(there)).toEqual([{ kind: 'ended', outcome: 'landed-by-sync' }]);
    expect(there.s3.objects.has('team/clips/a.mov')).toBe(true);

    const absent = world();
    await absent.start();
    absent.advance(25 * 3600_000);
    expect((await absent.cleanUp()).expired).toBe(1);
    expect(ended(absent)).toEqual([{ kind: 'ended', outcome: 'expired' }]);
  });
});

describe('endSourceUploads: abort before revoke, unbind, the switch to read, a team delete and an app archive (§5.8, §12 step 13)', () => {
  const records = (w: ReturnType<typeof world>) => [...w.state.keys()].filter((k) => k.startsWith('vc:upload:'));

  it("aborts every recorded upload and settles it aborted; a single PUT is ended with no call; the customer's own upload is not touched", async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    w.plant('S2');
    w.plant('S3', '01JZ0000000000000000SCP002' as ScopeId);
    w.s3.uploads.set('theirs', { key: 'team/clips/their.mov', parts: new Map() });
    expect(await w.end()).toEqual({ aborted: 3, left: 0, kept: 0 });
    expect(w.s3.calls.filter((c) => c.op === 'abort').map((c) => (c as { uploadId: string }).uploadId).sort()).toEqual(['up-1', 'up-S2', 'up-S3']);
    expect([...w.s3.uploads.keys()]).toEqual(['theirs']);
    expect(ended(w)).toEqual([0, 1, 2].map(() => ({ kind: 'ended', outcome: 'aborted' })));
    expect(records(w)).toEqual([]);

    const single = world();
    await single.start();
    expect(await single.end()).toEqual({ aborted: 1, left: 0, kept: 0 });
    expect(single.s3.count('abort')).toBe(0);
  });

  it('an app archive (or an unbind) ends only that scope\'s uploads', async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    w.plant('S2', '01JZ0000000000000000SCP002' as ScopeId);
    expect(await w.end({ scopeId: SCOPE })).toEqual({ aborted: 1, left: 0, kept: 0 });
    expect(records(w)).toEqual([sourceUploadRecordKey('S2')]);
  });

  it.each([
    ['refuses', { fail: { abort: 'unreachable' as const } }],
    ['never answers', { hang: 'abort' as const }],
  ])('a provider that %s: the upload is settled source_disconnected, left to the lifecycle rule, and counted; the wait is bounded', async (_, s3) => {
    const w = world({ s3: { conditionalCreate: true, uniformParts: true, ...s3 } });
    await w.start({ size: 40 * MiB });
    expect(await w.end({}, { ms: 20 })).toEqual({ aborted: 0, left: 1, kept: 0 });
    expect(ended(w)).toEqual([{ kind: 'ended', outcome: 'source_disconnected' }]);
    expect(records(w)).toEqual([]);
  });

  it('the switch to read: the door writes read, then its seam, filled as the control plane fills it, ends the upload', async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    const modeAtAbort: unknown[] = [];
    const view = await setSourceBindingMode(w.host, actor, { tenantId: TENANT, scopeId: SCOPE, connectionId: 'conn-1', mode: 'read', changedBy: 'P1' }, {
      uploader: w.prepared,
      now: () => NOW,
      // As apps/control-plane fills it: this binding's uploads, keeping a refused one for the alarm.
      abortOpenUploads: async (c, scopeId) => {
        modeAtAbort.push([(w.state.get(sourceBindingModeKey(scopeId)) as { mode: string }).mode, c.id]);
        await w.end({ scopeId, keep: true });
      },
    });
    expect(view).toMatchObject({ mode: 'read', changed: true });
    expect(modeAtAbort).toEqual([['read', 'conn-1']]);
    expect(w.s3.uploads.size).toBe(0);
    expect(ended(w)).toEqual([{ kind: 'ended', outcome: 'aborted' }]);
    expect(w.record()).toBeUndefined();
  });

  it('the switch to read keeps a failed abort, made due, for the next alarm to retry while the credential stays', async () => {
    const w = world({ s3: { conditionalCreate: true, uniformParts: true, fail: { abort: 'unreachable' } } });
    await w.start({ size: 40 * MiB });
    expect(await w.end({ keep: true })).toEqual({ aborted: 0, left: 0, kept: 1 });
    expect(ended(w)).toEqual([]);
    expect(w.record()).toMatchObject({ aborts: 1, expiresAt: new Date(NOW).toISOString() });
    delete w.s3.opts.fail;
    expect((await w.cleanUp()).aborted).toBe(1);
    expect(w.record()).toBeUndefined();
  });

  it('makes at most maxAborts provider calls; the rest are left, unasked', async () => {
    const w = world();
    await w.start({ size: 40 * MiB });
    w.plant('S2');
    w.plant('S3');
    expect(await w.end({}, { maxAborts: 2 })).toEqual({ aborted: 2, left: 1, kept: 0 });
    expect(w.s3.count('abort')).toBe(2);
    expect(records(w)).toEqual([]);
  });
});
