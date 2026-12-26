import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  type Connection,
  type ScopeId,
  type SourcePresignAnswer,
  type SourcePresignRequest,
  type SourceReadRedeemed,
  type SourceReadSettleBody,
  type TenantId,
} from '@substrat-run/contracts';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ConnectionRelayError, platformS3UploadCalls, relaySourceItemPresign, type SourceItemPresignRelayOptions, type SourcePresignPrepared } from '../src/index.js';
import { UNSAFE_allowAllChecker, ulid, webCryptoSecretBox, type ScopeHost } from '@substrat-run/kernel';
import { connectionId, tenantId } from '@substrat-run/contracts';

/**
 * #4315 (§4.13): the presign relay's checks, in order, each with the reason it answers, what it
 * settles, and whether the connector was asked. The host is a fake of the three directory reads
 * the relay makes; the deployment's redeem and settle and the connector's signing are injected.
 */
const TENANT = '01JZ0000000000000000TEN001' as TenantId;
const SCOPE = '01JZ0000000000000000SCP001' as ScopeId;
const OTHER_SCOPE = '01JZ0000000000000000SCP002' as ScopeId;
const actor = platformActorId.parse('01JZ0000000000000000ACT001');
const NOW = Date.parse('2026-12-24T12:00:00Z');
const AMZ_DATE = '20261224T120000Z';
const ITEM = 'reports/report.pdf';
const DISPOSITION = `attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`;
const PROOF = 'sbsr_' + 'A'.repeat(43);

function link(over: { origin?: string; path?: string; query?: Record<string, string> } = {}): string {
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
  const query = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  return `${over.origin ?? 'https://files.example.net'}${over.path ?? '/archive/team/reports/report.pdf'}?${query}`;
}

const resolved = { itemId: ITEM, path: 'team/reports/report.pdf', size: 2048, contentType: 'text/html', etag: null };
const signedOk = (over: Partial<Extract<SourcePresignAnswer, { ok: true }>> = {}): SourcePresignAnswer => ({
  ok: true,
  resolved,
  url: link(),
  expiresAt: '2026-12-24T12:01:00.000Z',
  ...over,
});

const connection = (over: Partial<Connection> = {}): Connection =>
  ({
    id: 'conn-1',
    tenantId: TENANT,
    vertical: 'files',
    provider: 'acme.files',
    status: 'active',
    ownerScopeId: null,
    externalAccountRef: null,
    ...over,
  }) as Connection;

function world(
  over: {
    proven?: boolean;
    kind?: string;
    conn?: Connection | null;
    redeemed?: Partial<SourceReadRedeemed> | null;
    prepared?: SourcePresignPrepared | 'disconnected' | 'unsupported';
    root?: unknown;
    verified?: boolean | 'throws';
    sign?: () => { ok: true; answer: SourcePresignAnswer } | { ok: false };
    capped?: boolean;
    /** The people whose hourly share of the install is used. */
    shareUsed?: string[];
    /** Caps that keep their counts across worlds (`hourCounts`). */
    caps?: Pick<SourceItemPresignRelayOptions, 'installCap' | 'withinPersonCap'>;
  } = {},
) {
  const redeems: unknown[] = [];
  const settled: SourceReadSettleBody[] = [];
  const signs: SourcePresignRequest[] = [];
  const faults: string[] = [];
  const installs: unknown[] = [];
  const people: { tenantId: string; vertical: string; person: string }[] = [];
  const host = {
    admin: {
      getScopeRecord: async (_: unknown, __: unknown, id: ScopeId) => ({ id, tenantId: TENANT, vertical: 'files', status: 'active', kind: over.kind ?? 'install', forkedFrom: null }),
      connectionReach: async () => 'none',
      listConnections: async () => (over.conn === null ? [] : [over.conn ?? connection()]),
    },
  } as unknown as ScopeHost;
  const prepared: SourcePresignPrepared =
    over.prepared === 'disconnected' || over.prepared === 'unsupported'
      ? { ok: false, why: over.prepared }
      : over.prepared ?? {
          ok: true,
          binding: {
            scopeId: SCOPE,
            operation: 'files/land',
            permission: 'files:land',
            options: { fileSourceRoot: over.root === undefined ? { bucket: 'archive', prefix: 'team' } : over.root },
            declared: {},
            boundAt: '2026-12-01T00:00:00.000Z',
          } as never,
          presign: { scheme: 's3-sigv4', urlStyle: 'path' },
          typedHost: 'files.example.net',
          sign: async (request) => {
            signs.push(request);
            return over.sign?.() ?? { ok: true, answer: signedOk() };
          },
          sample: async () => ({ ok: true, itemId: null }),
        };
  const options: SourceItemPresignRelayOptions = {
    proven: over.proven ?? true,
    redeem: async (_, body) => {
      redeems.push(body);
      return over.redeemed === null ? null : { readId: 'R1', mintedBy: 'P1', entity: { entityType: 'file', entityId: 'f1' }, audience: 'browser', inline: false, ...over.redeemed };
    },
    settle: async (_, body) => void settled.push(body),
    presigner: async () => prepared,
    headersVerified: async (_, p) => {
      if (p.typedHost !== 'files.example.net') throw new Error('the check was handed another connection');
      if (over.verified === 'throws') throw new Error('the check could not run');
      return over.verified ?? true;
    },
    isActive: (t) => t === 'text/html',
    now: () => NOW,
    linkRefused: (_, why) => void faults.push(why),
    ...(over.capped !== undefined
      ? { installCap: { hasRoom: async () => !over.capped, count: async (install) => void installs.push(install) } }
      : {}),
    ...(over.shareUsed !== undefined
      ? { withinPersonCap: async (at) => (people.push(at), !over.shareUsed!.includes(at.person)) }
      : {}),
    ...over.caps,
  };
  const body = (itemId = ITEM, scopeId = SCOPE) => ({ tenantId: TENANT, scopeId, proof: PROOF, connectionId: 'conn-1', itemId });
  const run = (itemId?: string, scopeId?: ScopeId) => relaySourceItemPresign(host, actor, body(itemId, scopeId), options);
  return { run, redeems, settled, signs, faults, installs, people };
}

/** The install's hour and each person's share of it, counted as the control plane counts them, at small lines. */
function hourCounts(lines: { install: number; person: number }, used: { install?: number } = {}) {
  const counts = { install: used.install ?? 0, people: new Map<string, number>() };
  const caps: Pick<SourceItemPresignRelayOptions, 'installCap' | 'withinPersonCap'> = {
    installCap: { hasRoom: async () => counts.install < lines.install, count: async () => void counts.install++ },
    withinPersonCap: async ({ person }) => {
      const n = counts.people.get(person) ?? 0;
      if (n >= lines.person) return false;
      counts.people.set(person, n + 1);
      return true;
    },
  };
  return { caps, counts };
}

const refusedWith = async (p: Promise<unknown>) => {
  const e = await p.then(() => undefined, (err: unknown) => err);
  expect(e).toBeDefined();
  return e as { extensions?: { reason?: string }; message: string; status?: number };
};

describe('relaySourceItemPresign (#4315, §4.13)', () => {
  it('redeems, signs, judges and answers the link, settling the row issued with its expiry and size', async () => {
    const w = world();
    expect(await w.run()).toEqual({ url: link(), expiresAt: '2026-12-24T12:01:00.000Z' });
    expect(w.redeems).toEqual([{ tenantId: TENANT, scopeId: SCOPE, proof: PROOF, provider: 'acme.files', connectionId: 'conn-1', itemId: ITEM }]);
    // The platform chose the headers: by name, never the stored (active) type the connector reported.
    expect(w.signs).toEqual([{ itemId: ITEM, method: 'GET', expiresInSeconds: 60, respond: { contentType: 'application/pdf', contentDisposition: DISPOSITION } }]);
    expect(w.settled).toEqual([{ scopeId: SCOPE, readId: 'R1', outcome: 'issued', linkExpiresAt: '2026-12-24T12:01:00.000Z', size: 2048 }]);
  });

  it("refuses a proof minted for the app's server ('process'), settling it, and signs nothing", async () => {
    const w = world({ redeemed: { audience: 'process' } });
    expect((await refusedWith(w.run())).extensions?.reason).toBe('source_read_refused');
    expect(w.settled).toEqual([{ scopeId: SCOPE, readId: 'R1', outcome: 'source_read_refused' }]);
    expect(w.signs).toEqual([]);
  });

  it("counts each call against the install's hourly cap, and over it answers rate_limited, redeeming nothing (§4.14)", async () => {
    const counted = world({ capped: false });
    await counted.run();
    expect(counted.installs).toEqual([{ tenantId: TENANT, vertical: 'files' }]);
    const over = world({ capped: true });
    expect(errorCodeOf(await refusedWith(over.run()))).toBe('rate_limited');
    expect(over.redeems).toEqual([]);
    expect(over.settled).toEqual([]);
  });

  it("holds one person to their share of the install's hour across its scopes, while another person is served (§4.14)", async () => {
    const heavy = world({ shareUsed: ['P1'] });
    expect(errorCodeOf(await refusedWith(heavy.run()))).toBe('rate_limited');
    expect(heavy.people).toEqual([{ tenantId: TENANT, vertical: 'files', person: 'P1' }]);
    // Counted at redemption, the only place the person is known: the proof is spent and its row settled.
    expect(heavy.settled).toEqual([{ scopeId: SCOPE, readId: 'R1', outcome: 'source_read_refused' }]);
    expect(heavy.signs).toEqual([]);
    const other = world({ shareUsed: ['P1'], redeemed: { mintedBy: 'P2' } });
    expect(await other.run()).toEqual({ url: link(), expiresAt: '2026-12-24T12:01:00.000Z' });
    expect(other.people).toEqual([{ tenantId: TENANT, vertical: 'files', person: 'P2' }]);
  });

  it("does not count a call refused for the person against the install's hour, so another person still gets through (§4.14)", async () => {
    const hour = hourCounts({ install: 3, person: 1 });
    const heavy = world({ caps: hour.caps, redeemed: { mintedBy: 'P1' } });
    expect(await heavy.run(ITEM, SCOPE)).toEqual({ url: link(), expiresAt: '2026-12-24T12:01:00.000Z' });
    // Over their share, in the same scope and in another: refused for the person, never for the install.
    for (const scope of [SCOPE, OTHER_SCOPE, OTHER_SCOPE]) expect(errorCodeOf(await refusedWith(heavy.run(ITEM, scope)))).toBe('rate_limited');
    expect(hour.counts.install).toBe(1);
    const other = world({ caps: hour.caps, redeemed: { mintedBy: 'P2' } });
    expect(await other.run(ITEM, OTHER_SCOPE)).toEqual({ url: link(), expiresAt: '2026-12-24T12:01:00.000Z' });
    expect(hour.counts.install).toBe(2);
  });

  it("refuses a call at the install's line without spending its proof or counting its person (§4.14)", async () => {
    const hour = hourCounts({ install: 3, person: 1 }, { install: 3 });
    const w = world({ caps: hour.caps, redeemed: { mintedBy: 'P3' } });
    expect(errorCodeOf(await refusedWith(w.run()))).toBe('rate_limited');
    expect(w.redeems).toEqual([]);
    expect(w.settled).toEqual([]);
    expect(hour.counts.people.size).toBe(0);
    expect(hour.counts.install).toBe(3);
  });

  it('2: refuses a caller not proven to be the scope, and a preview, redeeming nothing', async () => {
    for (const w of [world({ proven: false }), world({ kind: 'preview' })]) {
      const e = await refusedWith(w.run());
      expect(e).toBeInstanceOf(ConnectionRelayError);
      expect(e.status).toBe(403);
      expect(w.redeems).toEqual([]);
    }
  });

  it('3: answers an unknown connection and a refused proof as source_read_refused, settling nothing', async () => {
    for (const w of [world({ conn: null }), world({ redeemed: null })]) {
      const e = await refusedWith(w.run());
      expect(errorCodeOf(e)).toBe('forbidden');
      expect(e.extensions?.reason).toBe('source_read_refused');
      expect(w.settled).toEqual([]);
      expect(w.signs).toEqual([]);
    }
    expect(world({ conn: null }).redeems).toEqual([]);
  });

  it.each([
    ['5: a connection that is withdrawn', { conn: connection({ status: 'revoked' } as never) }, 'forbidden', 'source_disconnected'],
    ['5: a connection whose grant lapsed', { conn: connection({ status: 'expired' }) }, 'forbidden', 'source_disconnected'],
    ["5: another scope's own connection", { conn: connection({ ownerScopeId: OTHER_SCOPE }) }, 'forbidden', 'source_disconnected'],
    ['5: no binding to this scope', { prepared: 'disconnected' as const }, 'forbidden', 'source_disconnected'],
    ['6: a first-party provider', { conn: connection({ provider: 'planima' } as never) }, 'conflict', 'source_presign_unsupported'],
    ['6: a connector that declares no presign, or no typed host', { prepared: 'unsupported' as const }, 'conflict', 'source_presign_unsupported'],
    ['6: a server that has not passed the header check, for a browser', { verified: false }, 'conflict', 'source_presign_unsupported'],
    ['6: a header check that could not run, for a browser', { verified: 'throws' }, 'conflict', 'source_presign_unsupported'],
    ['6: a binding with no root', { root: null }, 'conflict', 'source_presign_unsupported'],
  ])('%s is refused and settled before the connector is asked', async (_, over, code, reason) => {
    const w = world(over as never);
    const e = await refusedWith(w.run());
    expect(errorCodeOf(e)).toBe(code);
    expect(e.extensions?.reason).toBe(reason);
    expect(w.signs).toEqual([]);
    expect(w.settled).toEqual([{ scopeId: SCOPE, readId: 'R1', outcome: reason }]);
  });

  it('7: an item outside the grammar is gone, and the provider is never asked', async () => {
    const w = world();
    const e = await refusedWith(w.run('reports/../secret.pdf'));
    expect(errorCodeOf(e)).toBe('not_found');
    expect(e.extensions?.reason).toBe('source_item_gone');
    expect(w.signs).toEqual([]);
  });

  it.each([
    ['8: a call that did not complete', () => ({ ok: false as const }), 'unavailable', 'source_unreachable'],
    ['8: the storage did not answer', () => ({ ok: true as const, answer: { ok: false as const, refused: 'unreachable' as const } }), 'unavailable', 'source_unreachable'],
    ['9: the storage refused the credential', () => ({ ok: true as const, answer: { ok: false as const, refused: 'credential' as const } }), 'unavailable', 'source_credential_refused'],
    ['10: the item is missing', () => ({ ok: true as const, answer: { ok: false as const, refused: 'gone' as const } }), 'not_found', 'source_item_gone'],
    ['10: the item resolved outside the root', () => ({ ok: true as const, answer: signedOk({ resolved: { ...resolved, path: 'other/reports/report.pdf' } }) }), 'not_found', 'source_item_gone'],
    ['10: the item resolved under a sibling with the root as a prefix', () => ({ ok: true as const, answer: signedOk({ resolved: { ...resolved, path: 'teamwork/report.pdf' } }) }), 'not_found', 'source_item_gone'],
    ['10: another item resolved', () => ({ ok: true as const, answer: signedOk({ resolved: { ...resolved, itemId: 'reports/other.pdf' } }) }), 'not_found', 'source_item_gone'],
  ])('%s is refused and settled', async (_, sign, code, reason) => {
    const w = world({ sign });
    const e = await refusedWith(w.run());
    expect(errorCodeOf(e)).toBe(code);
    expect(e.extensions?.reason).toBe(reason);
    expect(w.settled).toEqual([{ scopeId: SCOPE, readId: 'R1', outcome: reason }]);
    expect(JSON.stringify(e)).not.toContain('report.pdf');
  });

  it.each([
    ['another host', link({ origin: 'https://attacker.example.org' })],
    ['a listing of the bucket', link({ path: '/archive', query: { 'list-type': '2' } })],
    ['another key in the bucket', link({ path: '/archive/team/payroll.xlsx' })],
    ['the stored type instead of the chosen one', link({ query: { 'response-content-type': 'text/html' } })],
    ['a longer life than asked', link({ query: { 'X-Amz-Expires': '3600' } })],
    ['an x-id for another action', link({ query: { 'x-id': 'ListObjectsV2' } })],
  ])('11: a link for %s is dropped unseen as source_unreachable, and counted against the connector', async (_, url) => {
    const w = world({ sign: () => ({ ok: true, answer: signedOk({ url }) }) });
    const e = await refusedWith(w.run());
    expect(errorCodeOf(e)).toBe('unavailable');
    expect(e.extensions?.reason).toBe('source_unreachable');
    expect(w.settled).toEqual([{ scopeId: SCOPE, readId: 'R1', outcome: 'source_unreachable' }]);
    expect(w.faults).toHaveLength(1);
    for (const said of [JSON.stringify(e), e.message, ...w.faults, JSON.stringify(w.settled)]) {
      expect(said).not.toContain('X-Amz');
      expect(said).not.toContain('example.org');
    }
  });
});

/**
 * A connection whose last use failed is in `error`, which says how that use went and closes nothing: a
 * read link is still signed. The status comes from the real directory, set by an upload start as the
 * platform makes it (`platformS3UploadCalls`, its uses recorded as `verticalConnectorUploader` records
 * them), and the next good use sets it `active` again.
 */
describe('a connection in error after a failed upload start (#4315)', () => {
  const START = { op: 'start', key: 'team/a.mp4', plan: { kind: 'multipart', partSize: 5 * 1024 * 1024, partCount: 3 }, contentType: 'video/mp4' } as const;
  const target = {
    typedHost: 'files.example.net', urlStyle: 'path', bucket: 'archive', prefix: 'team', region: 'eu-test-1',
    credentials: { accessKeyId: 'AKIDPLATFORM', secretAccessKey: 'not-a-key' },
  } as const;

  it('still signs a read link, an upload start that works sets the connection active again, and a revoke is refused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'source-error-'));
    const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    try {
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(actor, { id: t, slug: `se-${t.toLowerCase()}`, name: 'Source error' });
      const id = connectionId.parse(ulid());
      await host.admin.createConnection(actor, { id, tenantId: t, vertical: 'files', provider: 'acme.files', label: 'Files', secret: { k: 'v' } });
      const row = async () => (await host.admin.listConnections(actor, { tenantId: t })).find((c) => c.id === id)!;
      const startWith = async (fetch: () => Promise<Response>) => {
        const recorded: Promise<unknown>[] = [];
        const calls = platformS3UploadCalls(target, {
          fetch, platformDomains: ['substrat.test'], now: () => NOW, timeoutMs: 20,
          onUse: (use) => void recorded.push(host.admin.recordConnectionUse(id, use, { tenantId: t })),
        });
        const answer = await calls.call(START);
        await Promise.all(recorded);
        return answer;
      };

      // An answer never read: the start is refused, and the connection is in error with the reason kept.
      expect(await startWith(() => new Promise<Response>(() => undefined))).toEqual({ ok: true, answer: { ok: false, refused: 'unreachable' } });
      const failed = await row();
      expect(failed).toMatchObject({ status: 'error', lastError: expect.stringMatching(/did not answer in time/) });
      const w = world({ conn: connection({ status: failed.status }) });
      expect(await w.run()).toEqual({ url: link(), expiresAt: '2026-12-24T12:01:00.000Z' });
      expect(w.signs).toHaveLength(1);

      const ok = '<InitiateMultipartUploadResult><Bucket>archive</Bucket><Key>team/a.mp4</Key><UploadId>up-1</UploadId></InitiateMultipartUploadResult>';
      expect(await startWith(async () => new Response(ok, { status: 200 }))).toEqual({ ok: true, answer: { ok: true, uploadId: 'up-1' } });
      expect(await row()).toMatchObject({ status: 'active', lastError: null });

      // Withdrawn, the connection leaves the listing every source route reads it through, so it is
      // answered as an unknown one, and nothing is signed.
      await host.admin.revokeConnection(actor, id);
      expect((await host.admin.listConnections(actor, { tenantId: t })).some((c) => c.id === id)).toBe(false);
      const gone = world({ conn: (await host.admin.listConnections(actor, { tenantId: t })).find((c) => c.id === id) ?? null });
      const e = await refusedWith(gone.run());
      expect(errorCodeOf(e)).toBe('forbidden');
      expect(e.extensions?.reason).toBe('source_read_refused');
      expect(gone.signs).toEqual([]);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
