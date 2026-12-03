/**
 * #3473 (K-74): the staff read of one tenant's app, configured paths apart from #3810's journal
 * evidence, bounded, with coverage. The directory and the journal are fakes that count their reads.
 */
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { platformActorId, type PlatformRequestEntry, type Scope, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import {
  NOT_AN_INSTALL_EVIDENCE,
  READINESS_EVIDENCE_ROWS,
  ReadinessNotFound,
  readDeliveryReadiness,
  readinessQueryOf,
  type ReadinessReadDeps,
} from '../src/delivery-readiness-read.js';

const [a, b] = [ulid() as TenantId, ulid() as TenantId];
const CRM = 'acme/crm';
const ISSUER = 'acme/sign-in';
const actor = platformActorId.parse(ulid());

const scope = (over: Partial<Scope> & { tenantId: string }): Scope =>
  ({
    id: ulid(),
    vertical: CRM,
    status: 'active',
    kind: 'install',
    forkedFrom: null,
    slug: 'crm',
    verticalVersionId: 'v-new',
    servingRef: 'crm-serving',
    ...over,
  }) as Scope;
const settled = (result: unknown): PlatformRequestEntry =>
  ({ id: ulid(), kind: 'provision-reconcile', status: 'done', attempts: 1, requestedAt: '2026-12-03T10:00:00Z', payload: {}, result }) as never;
const UNDECODABLE = { undecodable: true, id: null, kind: null, status: null, attempts: null, requestedAt: null, decodeError: 'id' } as PlatformRequestEntry;

interface World {
  scopes: Scope[];
  manifests?: Record<string, string | Error>;
  journals?: Record<string, PlatformRequestEntry[] | Error>;
  reach?: Record<string, 'all' | 'own' | 'none' | Error>;
  switches?: ReadinessReadDeps['switches'];
}

/** The deps over a world, and how many reads each scope's journal and each version took. */
function depsOf(w: World) {
  const reads = { journal: [] as string[], filters: [] as unknown[], manifest: [] as string[] };
  const deps: ReadinessReadDeps = {
    actor,
    switches: w.switches ?? { DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_LAKE: a },
    shipsLakeFromDrainObject: true,
    admin: {
      listVerticals: async () => [{ slug: CRM }, { slug: ISSUER, provides: ['oidc-issuer'] }] as never,
      listScopes: async (_actor, f) =>
        w.scopes.filter((s) => s.tenantId === f?.tenantId && s.vertical === f?.vertical && s.status === f?.status),
      getScopeRecord: async (_actor, t, s) => w.scopes.find((x) => x.tenantId === t && x.id === s),
      connectionReach: async (_actor, _t, s) => {
        const r = w.reach?.[s] ?? 'none';
        if (r instanceof Error) throw r;
        return r;
      },
      verticalServing: async () => ({ ref: 'crm-serving', versionId: 'v-new', doClasses: [], migrationTag: 'v1', earlier: [{ ref: 'crm-v1', versionId: 'v-old' }] }),
      versionManifest: async (_actor, _slug, v) => {
        reads.manifest.push(v);
        const m = (w.manifests ?? { 'v-new': JSON.stringify({ platformBroker: true }) })[v];
        if (m instanceof Error) throw m;
        return m ?? null;
      },
    },
    journalFor: async (s) => ({
      listPlatformRequestHistory: async (_t, id, f) => {
        reads.journal.push(id);
        reads.filters.push(f);
        const j = w.journals?.[s.id] ?? [];
        if (j instanceof Error) throw j;
        return j;
      },
    }),
  };
  return { deps, reads };
}

describe('delivery retirement readiness, read for one tenant and app (#3473)', () => {
  it('keeps the configured path apart from the attributed evidence, and calls scopes on disagreeing versions mixed', async () => {
    const live = scope({ tenantId: a });
    const older = scope({ tenantId: a, servingRef: 'crm-v1', verticalVersionId: 'v-old' });
    const { deps, reads } = depsOf({
      scopes: [live, older, scope({ tenantId: b })],
      journals: {
        [live.id]: [
          settled({ outcome: 'up-to-date', versionId: 'v-new', deliveryPath: 'broker-kick' }),
          settled({ outcome: 'reconciled', versionId: 'v-new', deliveryPath: 'drain' }),
          settled({ outcome: 'reconciled', versionId: 'v-new' }),
          settled({ outcome: 'nonsense' }),
          UNDECODABLE,
        ],
      },
    });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
    const byId = new Map(r.scopes.map((s) => [s.scopeId, s]));
    expect(byId.get(live.id)).toMatchObject({
      mode: 'live',
      platformBroker: true,
      configured: { environment: 'prod', intents: { path: 'broker' }, lake: { path: 'broker' } },
      evidence: { read: 5, brokerKick: 1, drain: 1, unattributed: 1, unreadable: 2, limited: false },
    });
    expect(byId.get(older.id)).toMatchObject({
      platformBroker: null,
      configured: { intents: { path: 'drain', why: 'pushed-before-broker' } },
      evidence: { read: 0 },
    });
    expect(r).toMatchObject({
      verdict: 'unknown',
      adapters: 'mixed',
      evidence: { brokerKick: 1, drain: 1, unattributed: 1, unreadable: 2 },
      coverage: { complete: true, scopesRead: 2, scopesListed: 2 },
    });
    expect(r.scopes).toHaveLength(2);
    expect(reads.filters).toEqual([
      { kind: 'provision-reconcile', status: 'done', limit: READINESS_EVIDENCE_ROWS },
      { kind: 'provision-reconcile', status: 'done', limit: READINESS_EVIDENCE_ROWS },
    ]);
  });

  it('reads one tenant and app: a named scope of another tenant or app, or an app not registered, is not found', async () => {
    const ours = scope({ tenantId: a });
    const sibling = scope({ tenantId: a });
    const theirs = scope({ tenantId: b });
    const otherApp = scope({ tenantId: a, vertical: 'acme/books' });
    const { deps, reads } = depsOf({ scopes: [ours, sibling, theirs, otherApp] });
    for (const scopeIds of [[theirs.id], [otherApp.id], [ours.id, theirs.id]]) {
      await expect(readDeliveryReadiness(deps, { tenantId: a, app: CRM, scopeIds: scopeIds as ScopeId[] })).rejects.toThrow(ReadinessNotFound);
    }
    await expect(readDeliveryReadiness(deps, { tenantId: a, app: 'acme/nothing' })).rejects.toThrow(ReadinessNotFound);
    expect(reads.journal).toEqual([]);
    // A hand-picked subset does not cover the app: an active scope left unnamed makes it incomplete.
    const subset = await readDeliveryReadiness(deps, { tenantId: a, app: CRM, scopeIds: [ours.id as ScopeId] });
    expect(subset).toMatchObject({ verdict: 'incomplete', coverage: { complete: false, scopesRead: 1, scopesListed: 2, configured: ['named 1 of 2 active scopes'] } });
    const all = await readDeliveryReadiness(deps, { tenantId: a, app: CRM, scopeIds: [ours.id, sibling.id] as ScopeId[] });
    expect(all).toMatchObject({ verdict: 'broker-configured', coverage: { complete: true, scopesRead: 2, scopesListed: 2, configured: [] } });
  });

  it('is bounded: past the scope limit it is incomplete; at the evidence limit only the evidence is', async () => {
    const scopes = [scope({ tenantId: a }), scope({ tenantId: a }), scope({ tenantId: a })];
    const full = Array.from({ length: READINESS_EVIDENCE_ROWS }, () => settled({ outcome: 'up-to-date', versionId: 'v-new', deliveryPath: 'drain' }));
    const { deps, reads } = depsOf({ scopes, journals: { [scopes[0]!.id]: full } });
    const limited = await readDeliveryReadiness(deps, { tenantId: a, app: CRM, limit: 2 });
    expect(limited).toMatchObject({ verdict: 'incomplete', coverage: { complete: false, scopesRead: 2, scopesListed: 3 } });
    expect(limited.coverage.configured).toEqual(['scope limit: read 2 of 3 active scopes']);
    expect(reads.journal).toHaveLength(2);
    // One manifest read for the version both scopes run.
    expect(reads.manifest).toEqual(['v-new']);
    const whole = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
    expect(whole).toMatchObject({ verdict: 'broker-configured', coverage: { complete: false, configured: [] } });
    expect(whole.coverage.evidence).toEqual([expect.stringMatching(/evidence limit/)]);
    expect(whole.scopes.find((s) => s.scopeId === scopes[0]!.id)?.evidence).toMatchObject({ read: READINESS_EVIDENCE_ROWS, drain: READINESS_EVIDENCE_ROWS, limited: true });
  });

  it('says what it could not read: a failed reach or version makes the verdict incomplete, a failed journal only the evidence', async () => {
    const env = scope({ tenantId: a, kind: 'preview', slug: 'crm--staging' });
    const install = scope({ tenantId: a });
    const journalDown = depsOf({ scopes: [install], reach: {}, journals: { [install.id]: new Error('vertical 502') } });
    expect(await readDeliveryReadiness(journalDown.deps, { tenantId: a, app: CRM })).toMatchObject({
      verdict: 'broker-configured',
      scopes: [{ evidence: null, errors: ['journal: vertical 502'] }],
      coverage: { complete: false, configured: [], evidence: [`scope ${install.id}: journal: vertical 502`] },
    });
    const reachDown = depsOf({ scopes: [env, install], reach: { [env.id]: new Error('directory busy') } });
    const r = await readDeliveryReadiness(reachDown.deps, { tenantId: a, app: CRM });
    expect(r.verdict).toBe('incomplete');
    expect(r.scopes.find((s) => s.scopeId === env.id)).toMatchObject({ configured: null, errors: ['reach: directory busy'] });
    // A version that cannot be read fails every scope on it, from one read.
    const twin = scope({ tenantId: a });
    const versionDown = depsOf({ scopes: [install, twin], manifests: { 'v-new': new Error('registry down') } });
    const v = await readDeliveryReadiness(versionDown.deps, { tenantId: a, app: CRM });
    expect(v.verdict).toBe('incomplete');
    expect(v.scopes.map((s) => [s.platformBroker, s.configured, s.errors])).toEqual([
      ['unread', null, ['version v-new: registry down']],
      ['unread', null, ['version v-new: registry down']],
    ]);
    expect(versionDown.reads.manifest).toEqual(['v-new']);
  });

  it('reads no journal of an archive: not applicable rather than a gap, its configured path kept, the installs beside it read as before', async () => {
    const live = scope({ tenantId: a });
    const down = scope({ tenantId: a });
    // A snapshot of `live`: its journal carries the source's settled receipts, which must not count twice.
    const archive = scope({ tenantId: a, kind: 'archive', forkedFrom: live.id, slug: 'crm-snapshot' });
    const receipts = [settled({ outcome: 'reconciled', versionId: 'v-new', deliveryPath: 'broker-kick' })];
    const journals = { [live.id]: receipts, [down.id]: new Error('vertical 502'), [archive.id]: [...receipts, ...receipts] };
    const { deps, reads } = depsOf({ scopes: [live, down, archive], journals });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
    expect(r.scopes.find((s) => s.scopeId === archive.id)).toEqual({
      scopeId: archive.id,
      status: 'active',
      kind: 'archive',
      primary: false,
      mode: 'off',
      platformBroker: true,
      configured: { environment: null, intents: { path: 'drain', why: 'hands-off-nothing' }, lake: { path: 'drain', why: 'hands-off-nothing' } },
      evidence: null,
      evidenceNotApplicable: NOT_AN_INSTALL_EVIDENCE,
      errors: [],
    });
    expect(r.scopes.find((s) => s.scopeId === live.id)).toMatchObject({ evidence: { read: 1, brokerKick: 1 }, evidenceNotApplicable: null });
    expect(r.scopes.find((s) => s.scopeId === down.id)).toMatchObject({ evidence: null, evidenceNotApplicable: null, errors: ['journal: vertical 502'] });
    // The archive still configures the drain; only the unreadable install is an evidence gap.
    expect(r).toMatchObject({
      verdict: 'drain-required',
      evidence: { brokerKick: 1, drain: 0, unattributed: 0, unreadable: 0 },
      coverage: { complete: false, scopesRead: 3, scopesListed: 3, configured: [], evidence: [`scope ${down.id}: journal: vertical 502`] },
    });
    expect(reads.journal).toHaveLength(2);
    expect(reads.journal).not.toContain(archive.id);
    // Named, the archive answers the same; beside a readable install alone, coverage is whole.
    const whole = depsOf({ scopes: [live, archive], journals });
    expect(await readDeliveryReadiness(whole.deps, { tenantId: a, app: CRM, scopeIds: [live.id, archive.id] as ScopeId[] })).toMatchObject({
      coverage: { complete: true, configured: [], evidence: [] },
      evidence: { brokerKick: 1 },
    });
    expect(whole.reads.journal).toEqual([live.id]);
  });

  it('keeps mixed adapters and an unknown environment unknown with an archive among them', async () => {
    const live = scope({ tenantId: a });
    const archive = scope({ tenantId: a, kind: 'archive', forkedFrom: live.id, servingRef: 'crm-v1', verticalVersionId: 'v-old' });
    const staging = scope({ tenantId: a, kind: 'preview', slug: 'crm--staging' });
    const { deps, reads } = depsOf({ scopes: [live, archive, staging], reach: { [staging.id]: 'own' } });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
    expect(r).toMatchObject({ verdict: 'unknown', adapters: 'mixed', coverage: { complete: true, configured: [], evidence: [] } });
    const byId = new Map(r.scopes.map((s) => [s.scopeId, s]));
    expect(byId.get(archive.id)).toMatchObject({ platformBroker: null, configured: { intents: { path: 'drain' } }, evidenceNotApplicable: NOT_AN_INSTALL_EVIDENCE });
    expect(byId.get(staging.id)).toMatchObject({
      mode: 'live',
      configured: { environment: 'staging', intents: { path: 'unknown', why: 'environment-adapter-unrecorded' } },
      evidenceNotApplicable: NOT_AN_INSTALL_EVIDENCE,
    });
    expect(byId.get(live.id)).toMatchObject({ evidence: { read: 0 }, evidenceNotApplicable: null });
    expect(reads.journal).toEqual([live.id]);
  });

  it('answers a team issuer unsupported and reads no journal for it, an archive of it included', async () => {
    const issuer = scope({ tenantId: a, vertical: ISSUER, slug: 'sign-in' });
    const archive = scope({ tenantId: a, vertical: ISSUER, slug: 'sign-in-snapshot', kind: 'archive', forkedFrom: issuer.id });
    const { deps, reads } = depsOf({ scopes: [issuer, archive], switches: { DELIVERY_BROKER_LIVE: 'all', DELIVERY_BROKER_LAKE: 'all' } });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: ISSUER });
    expect(r).toMatchObject({ issuer: true, verdict: 'unsupported', coverage: { evidence: [] } });
    expect(r.scopes.map((s) => [s.scopeId, s.configured?.intents, s.evidence, s.evidenceNotApplicable])).toEqual(
      [issuer, archive].map((s) => [s.id, { path: 'unsupported', why: 'issuer-mail-shadow-only' }, null, null]),
    );
    expect(r.scopes.find((s) => s.scopeId === issuer.id)).toMatchObject({ mode: 'live' });
    expect(reads.journal).toEqual([]);
  });

  it('parses the query: a tenant and an app, then named scopes or a limit, never more than 25 scopes', () => {
    const at = (qs: string) => readinessQueryOf(new URL(`https://cp.test/x?${qs}`)).success;
    const ids = Array.from({ length: 26 }, () => `scopeId=${ulid()}`);
    expect(at(`tenantId=${a}&app=${CRM}`)).toBe(true);
    expect(at(`tenantId=${a}&app=${CRM}&${ids.slice(0, 25).join('&')}`)).toBe(true);
    expect(at(`tenantId=${a}&app=${CRM}&${ids.join('&')}`)).toBe(false);
    expect(at(`tenantId=${a}&app=${CRM}&${ids[0]}&limit=2`)).toBe(false);
    expect(at(`tenantId=${a}&app=${CRM}&limit=26`)).toBe(false);
    expect(at(`app=${CRM}`)).toBe(false);
    expect(at(`tenantId=${a}`)).toBe(false);
  });

  it('is staff only: refused without a credential and on the service token; a staff read of an unknown app is not found', async () => {
    const url = `https://cp.test/api/delivery-broker/retirement-readiness?tenantId=${a}&app=${CRM}`;
    expect((await SELF.fetch(url)).status).toBe(401);
    expect((await SELF.fetch(url, { headers: { [SERVICE_TOKEN_HEADER]: 'test-service-token' } })).status).toBe(403);
    const staff = { [DEV_ACTOR_HEADER]: ulid() };
    expect((await SELF.fetch(`https://cp.test/api/delivery-broker/retirement-readiness?app=${CRM}`, { headers: staff })).status).toBe(400);
    expect((await SELF.fetch(url, { headers: staff })).status).toBe(404);
  });
});
