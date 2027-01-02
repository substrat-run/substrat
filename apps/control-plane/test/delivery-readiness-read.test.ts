/**
 * #3473 (K-74): the staff read of one tenant's app, configured paths apart from #3810's journal
 * evidence, bounded, with coverage. The directory and the journal are fakes that count their reads.
 */
import { SELF, env } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { isUndecodablePlatformRequest, platformActorId, type PlatformRequestEntry, type Scope, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, mintTenantToken } from '@substrat-run/control-plane-api';
import { mintSession, type OidcEnv } from '@substrat-run/oidc-rp';
import worker from '../src/worker.js';
import { ulid } from '@substrat-run/kernel';
import {
  NOT_AN_INSTALL_EVIDENCE,
  KIND_RECORDS_NO_PATH,
  KIND_SETTLED_BY_CONSENT_PAGE,
  KIND_WINDOW_OMISSIONS,
  READINESS_EVIDENCE_ROWS,
  READINESS_KIND_ROWS,
  READINESS_PAGES,
  READINESS_MAX_SUBREQUESTS,
  READINESS_OTHER_READS,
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
const settled = (result: unknown, kind = 'provision-reconcile', status = 'done'): PlatformRequestEntry =>
  ({ id: ulid(), kind, status, attempts: 1, requestedAt: '2026-12-03T10:00:00Z', payload: {}, result }) as never;
const UNDECODABLE = { undecodable: true, id: null, kind: null, status: null, attempts: null, requestedAt: null, decodeError: 'id' } as PlatformRequestEntry;

interface World {
  scopes: Scope[];
  manifests?: Record<string, string | Error>;
  journals?: Record<string, PlatformRequestEntry[] | Error>;
  reach?: Record<string, 'all' | 'own' | 'none' | Error>;
  switches?: ReadinessReadDeps['switches'];
  /** Scopes whose any-kind read (no `kind` filter) fails while the `provision-reconcile` read works. */
  kindReadDown?: string[];
  /** A deployment from before the journal read paged: it answers the newest page whatever `before` says. */
  ignoresBefore?: boolean;
  /** K-74: the control plane's word on an issuer scope's mail; absent, the dependency is not given. */
  issuerMail?: boolean;
  /** K-74: each issuer scope's own word on its mode; absent, its deployment is from before the read (null). */
  issuerModes?: Record<string, { on: boolean; issuerMailLive: boolean } | Error>;
}

/** The deps over a world, and how many reads each scope's journal and each version took. */
function depsOf(w: World) {
  const reads = { journal: [] as string[], filters: [] as unknown[], manifest: [] as string[], issuerModes: [] as string[] };
  const deps: ReadinessReadDeps = {
    actor,
    switches: w.switches ?? { DELIVERY_BROKER_LAKE: a },
    shipsLakeFromDrainObject: true,
    admin: {
      listVerticals: async () => [{ slug: CRM }, { slug: ISSUER, provides: ['oidc-issuer'] }] as never,
      listScopes: async (_actor, f) =>
        w.scopes.filter((s) => s.tenantId === f?.tenantId && s.vertical === f?.vertical && [f?.status].flat().includes(s.status)),
      getScopeRecord: async (_actor, t, s) => w.scopes.find((x) => x.tenantId === t && x.id === s),
      connectionReach: async (_actor, _t, s) => {
        const r = w.reach?.[s] ?? 'none';
        if (r instanceof Error) throw r;
        return r;
      },
      verticalServing: async () => ({ ref: 'crm-serving', versionId: 'v-new', doClasses: [], migrationTag: 'v1', earlier: [{ ref: 'crm-v1', versionId: 'v-old' }] }),
      versionManifest: async (_actor, _slug, v) => {
        reads.manifest.push(v);
        const m = (w.manifests ?? { 'v-new': JSON.stringify({ platformBroker: true, platformBrokerSweepHandOff: true }) })[v];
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
        if (!f?.kind && w.kindReadDown?.includes(s.id)) throw new Error('vertical 503');
        // As the journal's SQL would: an exact kind, a status. A row whose identity does not decode is handed back as is.
        // Newest first, `before` an exclusive id bound and `limit` a page, unless the world is a deployment that ignores `before`.
        const rows = j.filter((r) => isUndecodablePlatformRequest(r) || ((!f?.kind || r.kind === f.kind) && (!f?.status || r.status === f.status)));
        const older = w.ignoresBefore ? rows : rows.filter((r) => !f?.before || (r.id !== null && r.id < f.before));
        return [...older].sort((x, y) => String(y.id).localeCompare(String(x.id))).slice(0, f?.limit ?? 200);
      },
      issuerDeliveryMode: async (_t, id) => {
        reads.issuerModes.push(id);
        const m = w.issuerModes?.[id];
        if (m instanceof Error) throw m;
        return m ?? null;
      },
    }),
    ...(w.issuerMail !== undefined ? { issuerMailFor: async () => w.issuerMail! } : {}),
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
    const reconcileRead = { kind: 'provision-reconcile', status: 'done', limit: READINESS_EVIDENCE_ROWS };
    const kindRead = { status: 'done', limit: READINESS_KIND_ROWS };
    expect(reads.filters).toEqual([reconcileRead, kindRead, reconcileRead, kindRead]);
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
    const full = Array.from({ length: READINESS_EVIDENCE_ROWS * READINESS_PAGES + 1 }, () => settled({ outcome: 'up-to-date', versionId: 'v-new', deliveryPath: 'drain' }));
    const { deps, reads } = depsOf({ scopes, journals: { [scopes[0]!.id]: full } });
    const limited = await readDeliveryReadiness(deps, { tenantId: a, app: CRM, limit: 2 });
    expect(limited).toMatchObject({ verdict: 'incomplete', coverage: { complete: false, scopesRead: 2, scopesListed: 3 } });
    expect(limited.coverage.configured).toEqual(['scope limit: read 2 of 3 active scopes']);
    // The busy scope's two windows take every page they may; the quiet one's take one read each.
    expect(reads.journal).toHaveLength(2 * READINESS_PAGES + 2);
    // One manifest read for the version both scopes run.
    expect(reads.manifest).toEqual(['v-new']);
    const whole = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
    expect(whole).toMatchObject({ verdict: 'broker-configured', coverage: { complete: false, configured: [] } });
    expect(whole.coverage.evidence).toEqual([expect.stringMatching(/evidence limit/)]);
    expect(whole.scopes.find((s) => s.scopeId === scopes[0]!.id)?.evidence).toMatchObject({ read: READINESS_EVIDENCE_ROWS * READINESS_PAGES, drain: READINESS_EVIDENCE_ROWS * READINESS_PAGES, limited: true });
  });

  it('pages a busy scope back to its older rows, and says so when the journal cannot page', async () => {
    const rows = (n: number) => Array.from({ length: n }, () => settled({ outcome: 'up-to-date', versionId: 'v-new', deliveryPath: 'broker-kick' }));
    // 2.5 pages: three reads, the last short, so the window is whole and nothing is limited.
    const busy = scope({ tenantId: a });
    const paged = depsOf({ scopes: [busy], journals: { [busy.id]: rows(READINESS_EVIDENCE_ROWS * 2 + 25) } });
    const r = await readDeliveryReadiness(paged.deps, { tenantId: a, app: CRM });
    expect(r.scopes[0]!.evidence).toMatchObject({ read: READINESS_EVIDENCE_ROWS * 2 + 25, brokerKick: READINESS_EVIDENCE_ROWS * 2 + 25, limited: false });
    expect(paged.reads.filters.filter((f) => (f as { kind?: string }).kind === 'provision-reconcile')).toHaveLength(3);
    // A deployment that ignores `before` is named, not looped on, and stays limited.
    const old = scope({ tenantId: a });
    const stale = depsOf({ scopes: [old], journals: { [old.id]: rows(READINESS_EVIDENCE_ROWS * 2) }, ignoresBefore: true });
    const s = await readDeliveryReadiness(stale.deps, { tenantId: a, app: CRM });
    expect(s.scopes[0]!.evidence).toMatchObject({ limited: true });
    expect(s.coverage.evidence.join(' ')).toMatch(/does not page/);
  });

  it('names a deployment that does not serve the journal read, rather than a bare status', async () => {
    const trial = scope({ tenantId: a });
    const { deps } = depsOf({ scopes: [trial], journals: { [trial.id]: Object.assign(new Error('not implemented: GET /internal/platform-requests/history'), { status: 501 }) } });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
    expect(r.coverage.evidence).toEqual([expect.stringMatching(/does not serve the journal read \(answered 501\)/)]);
  });

  it('is bounded in calls and in time: the worst read stays under its stated subrequest count, and a deadline ends a window as limited with its reason', async () => {
    const rows = Array.from({ length: READINESS_EVIDENCE_ROWS * READINESS_PAGES + 10 }, () => settled({ outcome: 'up-to-date', versionId: 'v-new', deliveryPath: 'drain' }));
    const scopes = Array.from({ length: 25 }, () => scope({ tenantId: a }));
    const worst = depsOf({ scopes, journals: Object.fromEntries(scopes.map((s) => [s.id, rows])) });
    await readDeliveryReadiness(worst.deps, { tenantId: a, app: CRM, limit: 25 });
    // Journal pages only: 2 windows x READINESS_PAGES x 25 scopes; the other reads are READINESS_OTHER_READS per scope and 2 listings.
    expect(worst.reads.journal).toHaveLength(2 * READINESS_PAGES * 25);
    expect(worst.reads.journal.length + 25 * READINESS_OTHER_READS + 2).toBeLessThanOrEqual(READINESS_MAX_SUBREQUESTS);
    // A deadline already passed: no page of any window is asked for, in any scope, and each is named as a gap.
    const some = [scope({ tenantId: a }), scope({ tenantId: a })];
    const slow = depsOf({ scopes: some, journals: Object.fromEntries(some.map((s) => [s.id, rows])) });
    const r = await readDeliveryReadiness({ ...slow.deps, deadlineMs: 0 }, { tenantId: a, app: CRM });
    expect(slow.reads.journal).toHaveLength(0);
    expect(r.scopes.every((s) => s.evidence?.limited === true && s.evidence.read === 0)).toBe(true);
    expect(r.coverage.evidence.join(' ')).toMatch(/the read deadline passed; journal not read/);
    // Partway: a clock that passes the deadline after the first page ends the window there, with the rows it holds.
    let t = 0;
    const one = scope({ tenantId: a });
    const mid = depsOf({ scopes: [one], journals: { [one.id]: rows } });
    const m = await readDeliveryReadiness({ ...mid.deps, deadlineMs: 1, now: () => t++ }, { tenantId: a, app: CRM });
    expect(mid.reads.journal.length).toBeLessThan(2 * READINESS_PAGES);
    expect(m.scopes[0]!.evidence?.limited).toBe(true);
  });

  it('reads no evidence of an install recorded with no kernel scope, and sees an error where its scope host answers anyway', async () => {
    const trial = scope({ tenantId: a });
    const manifests = { 'v-new': JSON.stringify({ platformBroker: false, platformKernelScope: false }) };
    // The expected answer of an app with no scope: the journal read is refused.
    const quiet = depsOf({ scopes: [trial], manifests, journals: { [trial.id]: Object.assign(new Error('not implemented'), { status: 501 }) } });
    const r = await readDeliveryReadiness(quiet.deps, { tenantId: a, app: CRM });
    expect(r.scopes[0]).toMatchObject({ configured: { intents: { path: 'none', why: 'no-kernel-scope' } }, evidence: null, evidenceByKind: null, evidenceNotApplicable: expect.stringMatching(/no kernel scope/), errors: [] });
    expect(r.coverage.evidence).toEqual([]);
    // A second, independent signal: a scope host that answers the journal read is a kernel scope the upload read missed. An error, never silent.
    const loud = depsOf({ scopes: [trial], manifests, journals: { [trial.id]: [] } });
    const wrong = await readDeliveryReadiness(loud.deps, { tenantId: a, app: CRM });
    expect(wrong.scopes[0]!.errors.join()).toMatch(/recorded as carrying no kernel scope, but its scope host answers/);
    expect(wrong.coverage.evidence.join()).toMatch(/answers the journal read/);
  });

  it('names an inactive install: listed and judged by its version, its journal not read, never a copy', async () => {
    const live = scope({ tenantId: a });
    const paused = scope({ tenantId: a, status: 'suspended' });
    const { deps, reads } = depsOf({ scopes: [live, paused] });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
    expect(r.coverage.scopesListed).toBe(2);
    const row = r.scopes.find((x) => x.scopeId === paused.id)!;
    expect(row).toMatchObject({ primary: true, evidence: null, evidenceNotApplicable: expect.stringMatching(/inactive install/) });
    expect(row.configured?.intents).not.toMatchObject({ why: 'copy-record-kinds' });
    expect(reads.journal).not.toContain(paused.id);
    // Not a gap: its version decides, so a new one leaves the evidence complete.
    expect(r.coverage.evidence).toEqual([]);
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
      configured: { environment: null, intents: { path: 'drain', why: 'copy-record-kinds' }, lake: { path: 'drain', why: 'hands-off-nothing' } },
      evidence: null,
      evidenceNotApplicable: NOT_AN_INSTALL_EVIDENCE,
      evidenceByKind: null,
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
    expect(new Set(reads.journal)).toEqual(new Set([live.id, down.id]));
    // Named, the archive answers the same; beside a readable install alone, coverage is whole.
    const whole = depsOf({ scopes: [live, archive], journals });
    expect(await readDeliveryReadiness(whole.deps, { tenantId: a, app: CRM, scopeIds: [live.id, archive.id] as ScopeId[] })).toMatchObject({
      coverage: { complete: true, configured: [], evidence: [] },
      evidence: { brokerKick: 1 },
    });
    expect(whole.reads.journal).toEqual([live.id, live.id]);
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
    expect(reads.journal).toEqual([live.id, live.id]);
  });

  it('reads a version as the drain does: live only for an install whose version hands everything to the broker', async () => {
    const install = scope({ tenantId: a });
    const staging = scope({ tenantId: a, kind: 'preview', slug: 'crm--staging' });
    const read = async (manifest: object) => {
      const { deps } = depsOf({
        scopes: [install, staging],
        reach: { [staging.id]: 'own' },
        switches: {},
        manifests: { 'v-new': JSON.stringify(manifest) },
      });
      const r = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
      return [install, staging].map((s) => r.scopes.find((x) => x.scopeId === s.id)?.mode);
    };
    // A named environment is live unjudged; the install only once its version leaves the drain.
    expect(await read({})).toEqual(['off', 'live']);
    expect(await read({ platformBroker: true })).toEqual(['off', 'live']);
    expect(await read({ platformBroker: true, platformBrokerSweepHandOff: true })).toEqual(['live', 'live']);
  });

  it('reads only a primary issuer’s settled mail receipts and keeps its configuration verdict', async () => {
    const issuer = scope({ tenantId: a, vertical: ISSUER, slug: 'sign-in' });
    const archive = scope({ tenantId: a, vertical: ISSUER, slug: 'sign-in-snapshot', kind: 'archive', forkedFrom: issuer.id });
    const { deps, reads } = depsOf({
      scopes: [issuer, archive],
      switches: { DELIVERY_BROKER_LAKE: 'all' },
      journals: {
        [issuer.id]: [
          settled({ messageId: 'private-provider-reference', deliveryPath: 'broker-kick' }, 'send-email'),
          settled({ deliveryPath: 'drain' }, 'send-email'),
          settled({}, 'send-email'),
          settled({ deliveryPath: 'unknown' }, 'send-email'),
          settled(null, 'send-email', 'pending'),
          settled({ outcome: 'up-to-date', versionId: 'v-new', deliveryPath: 'broker-kick' }),
        ],
        [archive.id]: [settled({ deliveryPath: 'broker-kick' }, 'send-email')],
      },
    });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: ISSUER });
    expect(r).toMatchObject({
      issuer: true,
      verdict: 'unsupported',
      evidence: { brokerKick: 0, drain: 0, unattributed: 0, unreadable: 0 },
      coverage: { evidence: [] },
    });
    expect(r.scopes.map((s) => [s.scopeId, s.configured?.intents, s.evidence, s.evidenceNotApplicable])).toEqual(
      [issuer, archive].map((s) => [s.id, { path: 'unsupported', why: 'issuer-mail-shadow-only' }, null, null]),
    );
    const kinds = [{ kind: 'send-email', attribution: 'send-email', settled: 4, brokerKick: 1, broker: 0, drain: 1, unattributed: 1, unreadable: 1, why: null }];
    // Its mail is not routed to its broker here, so it is told off, as the drain tells it.
    expect(r.scopes.find((s) => s.scopeId === issuer.id)).toMatchObject({ mode: 'off', evidenceByKind: { read: 4, limited: false, kinds } });
    expect(r.scopes.find((s) => s.scopeId === archive.id)?.evidenceByKind).toBeNull();
    expect(r.evidenceByKind.kinds).toEqual(kinds);
    expect(r.evidenceByKind.omitted).toContain(`scope ${archive.id}: journal not read: not an install`);
    expect(JSON.stringify(r)).not.toContain('private-provider-reference');
    expect(reads.journal).toEqual([issuer.id]);
    expect(reads.filters).toEqual([{ kind: 'send-email', status: 'done', limit: READINESS_KIND_ROWS }]);
  });

  // K-74: issuer mail is the broker's only when the control plane routes it there AND the issuer says it holds the live fence.
  it.each<[string, Partial<World>, unknown, string]>([
    ['configured and acknowledged', { issuerMail: true, issuerModes: { ISSUER_SCOPE: { on: true, issuerMailLive: true } } }, { path: 'broker' }, 'broker-configured'],
    ['configured, the issuer still in shadow', { issuerMail: true, issuerModes: { ISSUER_SCOPE: { on: true, issuerMailLive: false } } }, { path: 'unsupported', why: 'issuer-mail-not-acknowledged' }, 'unsupported'],
    ['configured, an issuer from before the read', { issuerMail: true }, { path: 'unsupported', why: 'issuer-mail-not-acknowledged' }, 'unsupported'],
    ['not configured: the issuer is not asked', { issuerMail: false, issuerModes: { ISSUER_SCOPE: { on: true, issuerMailLive: true } } }, { path: 'unsupported', why: 'issuer-mail-shadow-only' }, 'unsupported'],
  ])('issuer mail %s', async (_name, world, intents, verdict) => {
    const issuer = scope({ tenantId: a, vertical: ISSUER });
    const modes = world.issuerModes ? { [issuer.id]: world.issuerModes.ISSUER_SCOPE! } : undefined;
    const { deps, reads } = depsOf({ scopes: [issuer], ...world, ...(modes ? { issuerModes: modes } : { issuerModes: {} }) });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: ISSUER });
    expect([r.verdict, r.scopes[0]?.configured?.intents]).toEqual([verdict, intents]);
    expect(reads.issuerModes).toEqual(world.issuerMail ? [issuer.id] : []);
  });

  it('counts an issuer mode that cannot be read as a configured gap, never as acknowledged', async () => {
    const issuer = scope({ tenantId: a, vertical: ISSUER });
    const { deps } = depsOf({ scopes: [issuer], issuerMail: true, issuerModes: { [issuer.id]: new Error('issuer 503') } });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: ISSUER });
    expect([r.verdict, r.scopes[0]?.configured, r.coverage.configured]).toEqual(['unsupported', null, [`scope ${issuer.id}: issuer mail: issuer 503`]]);
  });

  it('reports an unreadable issuer journal without claiming reconcile evidence is missing', async () => {
    const issuer = scope({ tenantId: a, vertical: ISSUER });
    const { deps } = depsOf({ scopes: [issuer], journals: { [issuer.id]: new Error('vertical 503') } });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: ISSUER });
    expect(r.verdict).toBe('unsupported');
    expect(r.coverage.evidence).toEqual([]);
    expect(r.scopes[0]?.evidenceByKind).toBeNull();
    expect(r.evidenceByKind.omitted).toContain(`scope ${issuer.id}: journal: vertical 503`);
  });

  it('accounts for every settled kind by its own receipt writer: connectors and every path-recording kind attributed, the rest never inferred', async () => {
    const live = scope({ tenantId: a });
    const { deps } = depsOf({
      scopes: [live],
      journals: {
        [live.id]: [
          settled({ outcome: 'reconciled', versionId: 'v-new', deliveryPath: 'broker-kick' }),
          settled({ eventId: 'e1', deliveryPath: 'drain' }, 'connector:scrive'),
          settled({ eventId: 'e2', deliveryPath: 'broker-kick' }, 'connector:acme.crm-sync'),
          settled({ eventId: 'e3' }, 'connector:acme.crm-sync'),
          settled(null, 'connector:acme.crm-sync'),
          settled({ eventId: 'e4', deliveryPath: 'courier' }, 'connector:scrive'),
          // #3473: a sent mail and a sweep-runs landing record the drain's path; one from before, or not live, none.
          settled({ sent: true, sender: 'platform', messageId: 'm1' }, 'send-email'),
          settled({ sent: true, sender: 'platform', messageId: 'm2', deliveryPath: 'broker-kick' }, 'send-email'),
          settled({ recorded: 3, deliveryPath: 'drain' }, 'sweep-runs'),
          settled({ recorded: 1 }, 'sweep-runs'),
          // #3473: a recorded usage line records the drain's path; one from before, or not live, none.
          settled({ recorded: true, model: 'anthropic:claude-opus-5', listUsd: '0.75', deliveryPath: 'broker-kick' }, 'model-usage'),
          settled({ recorded: false, model: 'anthropic:claude-opus-5', listUsd: '0.75' }, 'model-usage'),
          // #3473: a delivered peer call records the drain's path; one from before, or not live, none.
          settled({ invoked: 'customer/list', result: null, deliveryPath: 'drain' }, 'peer-invoke'),
          settled({ invoked: 'customer/list', result: null }, 'peer-invoke'),
          // D-90 (§5): a call the broker delivered itself records `broker`, apart from a drain the broker asked for.
          settled({ invoked: 'customer/list', result: null, deliveryPath: 'broker' }, 'peer-invoke'),
          // #3473: the provisioning family records the drain's path; one from before, or not live, none.
          settled({ archived: 's1', deliveryPath: 'broker-kick' }, 'archive-scope'),
          settled({ scopeId: 's2', deliveryPath: 'drain' }, 'provision-sibling'),
          settled({ scopeId: 's3' }, 'provision-child'),
          settled({ tenantId: 't2', scopeId: 's4', hostname: null, deliveryPath: 'broker-kick' }, 'provision-tenant'),
          settled({ tenantId: 't2', plan: 'pro', deliveryPath: 'drain' }, 'set-entitlements'),
          // #3473: a relay write records the drain's path beside what its relay answered; one from before, none.
          settled({ connectionId: 'c1', scopeId: 's5', options: {}, boundAt: '2026-12-03T10:00:00Z', deliveryPath: 'broker-kick' }, 'connection-bind'),
          settled({ connectionId: 'c1', scopeId: 's5', unbound: true }, 'connection-unbind'),
          settled({ linkId: 'l1', status: 'revoked', deliveryPath: 'drain' }, 'connect-link-revoke'),
          settled({ action: 'request', active: true, deliveryPath: 'drain' }, 'mail-in-address'),
          // A redeemed consent request was settled by the consent page, not a drain: a field named like a
          // path in it is not read as one, and the reason says no path applies.
          settled({ deliveryPath: 'broker-kick' }, 'connect-provider'),
          // A kind with no receipt writer at all: unattributed, its result not read.
          settled({ deliveryPath: 'drain' }, 'acme.future-kind'),
          // Not settled done: no receipt, so not counted anywhere.
          settled(null, 'send-email', 'failed'),
          settled(null, 'connector:scrive', 'pending'),
        ],
      },
    });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
    const kinds = [
      { kind: 'acme.future-kind', attribution: 'none', settled: 1, brokerKick: 0, broker: 0, drain: 0, unattributed: 1, unreadable: 0, why: KIND_RECORDS_NO_PATH },
      { kind: 'archive-scope', attribution: 'archive-scope', settled: 1, brokerKick: 1, broker: 0, drain: 0, unattributed: 0, unreadable: 0, why: null },
      { kind: 'connect-link-revoke', attribution: 'connect-link-revoke', settled: 1, brokerKick: 0, broker: 0, drain: 1, unattributed: 0, unreadable: 0, why: null },
      { kind: 'connect-provider', attribution: 'consent-page', settled: 1, brokerKick: 0, broker: 0, drain: 0, unattributed: 1, unreadable: 0, why: KIND_SETTLED_BY_CONSENT_PAGE },
      { kind: 'connection-bind', attribution: 'connection-bind', settled: 1, brokerKick: 1, broker: 0, drain: 0, unattributed: 0, unreadable: 0, why: null },
      { kind: 'connection-unbind', attribution: 'connection-unbind', settled: 1, brokerKick: 0, broker: 0, drain: 0, unattributed: 1, unreadable: 0, why: null },
      { kind: 'connector:acme.crm-sync', attribution: 'connector', settled: 3, brokerKick: 1, broker: 0, drain: 0, unattributed: 2, unreadable: 0, why: null },
      { kind: 'connector:scrive', attribution: 'connector', settled: 2, brokerKick: 0, broker: 0, drain: 1, unattributed: 0, unreadable: 1, why: null },
      { kind: 'mail-in-address', attribution: 'mail-in-address', settled: 1, brokerKick: 0, broker: 0, drain: 1, unattributed: 0, unreadable: 0, why: null },
      { kind: 'model-usage', attribution: 'model-usage', settled: 2, brokerKick: 1, broker: 0, drain: 0, unattributed: 1, unreadable: 0, why: null },
      { kind: 'peer-invoke', attribution: 'peer-invoke', settled: 3, brokerKick: 0, broker: 1, drain: 1, unattributed: 1, unreadable: 0, why: null },
      { kind: 'provision-child', attribution: 'provision-child', settled: 1, brokerKick: 0, broker: 0, drain: 0, unattributed: 1, unreadable: 0, why: null },
      { kind: 'provision-reconcile', attribution: 'provision-reconcile', settled: 1, brokerKick: 1, broker: 0, drain: 0, unattributed: 0, unreadable: 0, why: null },
      { kind: 'provision-sibling', attribution: 'provision-sibling', settled: 1, brokerKick: 0, broker: 0, drain: 1, unattributed: 0, unreadable: 0, why: null },
      { kind: 'provision-tenant', attribution: 'provision-tenant', settled: 1, brokerKick: 1, broker: 0, drain: 0, unattributed: 0, unreadable: 0, why: null },
      { kind: 'send-email', attribution: 'send-email', settled: 2, brokerKick: 1, broker: 0, drain: 0, unattributed: 1, unreadable: 0, why: null },
      { kind: 'set-entitlements', attribution: 'set-entitlements', settled: 1, brokerKick: 0, broker: 0, drain: 1, unattributed: 0, unreadable: 0, why: null },
      { kind: 'sweep-runs', attribution: 'sweep-runs', settled: 2, brokerKick: 0, broker: 0, drain: 1, unattributed: 1, unreadable: 0, why: null },
    ];
    expect(r.scopes[0]!.evidenceByKind).toEqual({ read: 26, limited: false, kinds });
    expect(r.evidenceByKind).toEqual({ window: READINESS_KIND_ROWS, kinds, omitted: [...KIND_WINDOW_OMISSIONS] });
    // The provision-reconcile evidence, the verdict and the coverage are what they were.
    expect(r).toMatchObject({
      verdict: 'broker-configured',
      evidence: { kind: 'provision-reconcile', brokerKick: 1, drain: 0, unattributed: 0, unreadable: 0 },
      coverage: { complete: true, configured: [], evidence: [] },
    });
    expect(r.scopes[0]!.evidence).toEqual({ read: 1, brokerKick: 1, drain: 0, unattributed: 0, unreadable: 0, limited: false });
  });

  it('names what the kind window misses without touching coverage: a failed read, a full window, a scope not read', async () => {
    const [down, busy] = [scope({ tenantId: a }), scope({ tenantId: a })];
    const archive = scope({ tenantId: a, kind: 'archive', forkedFrom: down.id });
    const full = Array.from({ length: READINESS_KIND_ROWS * READINESS_PAGES + 1 }, () => settled({ messageId: 'm' }, 'send-email'));
    const { deps } = depsOf({ scopes: [down, busy, archive], journals: { [busy.id]: full }, kindReadDown: [down.id] });
    const r = await readDeliveryReadiness(deps, { tenantId: a, app: CRM });
    const byId = new Map(r.scopes.map((s) => [s.scopeId, s]));
    expect(byId.get(down.id)).toMatchObject({ evidence: { read: 0 }, evidenceByKind: null, errors: [] });
    expect(byId.get(busy.id)?.evidenceByKind).toMatchObject({ read: READINESS_KIND_ROWS * READINESS_PAGES, limited: true });
    expect(r.evidenceByKind.kinds).toEqual([expect.objectContaining({ kind: 'send-email', settled: READINESS_KIND_ROWS * READINESS_PAGES, unattributed: READINESS_KIND_ROWS * READINESS_PAGES })]);
    expect(new Set(r.evidenceByKind.omitted)).toEqual(
      new Set([
        ...KIND_WINDOW_OMISSIONS,
        `scope ${down.id}: journal: vertical 503`,
        `scope ${busy.id}: window full, older settled intents not read`,
        `scope ${archive.id}: journal not read: not an install`,
      ]),
    );
    expect(r.coverage).toMatchObject({ complete: true, evidence: [] });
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

describe('the census says whether this control plane holds a key to seal the lake with, to staff alone', () => {
  const url = 'https://cp.test/api/delivery-broker/retirement-census';
  const staff = { [DEV_ACTOR_HEADER]: ulid() };

  it('answers a boolean, never the key', async () => {
    const res = await SELF.fetch(url, { headers: staff });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect((JSON.parse(body) as { lakeSeal: unknown }).lakeSeal).toEqual({ wrappingKey: true });
    expect(body).not.toContain(env.SECRET_BOX_KEY as string);
    const without = await worker.fetch(new Request(url, { headers: staff }), { ...env, SECRET_BOX_KEY: undefined } as never);
    expect(((await without.json()) as { lakeSeal: unknown }).lakeSeal).toEqual({ wrappingKey: false });
  });

  it("is refused to a tenant's token, a builder's session, the service token and no credential", async () => {
    // Staff auth reads the roster; the table must exist for it to fail closed on a non-staff caller.
    await env.AUTH_DB.exec(
      'CREATE TABLE IF NOT EXISTS staff_actor (email TEXT PRIMARY KEY, actor TEXT NOT NULL, name TEXT, added_at TEXT NOT NULL, added_by TEXT, revoked_at TEXT)',
    );
    // A tenant token the environment would accept elsewhere, since it holds the secret it is signed with.
    const tenantEnv = { ...env, TENANT_TOKEN_SECRET: 'test-tenant-secret' } as never;
    const tenant = await mintTenantToken('test-tenant-secret', { tenantId: a });
    expect((await worker.fetch(new Request(url, { headers: { authorization: `Bearer ${tenant}` } }), tenantEnv)).status).toBe(401);
    const session = await mintSession({ SESSION_SECRET: env.SESSION_SECRET } as unknown as OidcEnv, { id: ulid(), email: 'builder@acme.example', name: 'Builder' });
    expect((await SELF.fetch(url, { headers: { authorization: `Bearer ${session}` } })).status).toBe(401);
    expect((await SELF.fetch(url, { headers: { [SERVICE_TOKEN_HEADER]: 'test-service-token' } })).status).toBe(403);
    expect((await SELF.fetch(url)).status).toBe(401);
  });
});

describe('the read of the switch line, to staff alone', () => {
  it('answers staff the line and is refused without a credential and on the service token', async () => {
    const read = (headers: Record<string, string>) =>
      worker.fetch(new Request('https://cp.test/api/switches', { headers }), { ...env, SWITCHES: 'BROKER_FACETS=acme/todo' } as never);
    expect((await read({})).status).toBe(401);
    expect((await read({ [SERVICE_TOKEN_HEADER]: 'test-service-token' })).status).toBe(403);
    const res = await read({ [DEV_ACTOR_HEADER]: ulid() });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ line: 'BROKER_FACETS=acme/todo', switches: expect.arrayContaining([{ setting: 'BROKER_FACETS', value: 'acme/todo', from: 'line' }]) });
  });
});

describe('the read of which apps hold back which old path, to staff alone', () => {
  const url = 'https://cp.test/api/old-build-paths';

  it('answers staff one row per running version, each path counted, and is refused without a credential and on the service token', async () => {
    expect((await SELF.fetch(url)).status).toBe(401);
    expect((await SELF.fetch(url, { headers: { [SERVICE_TOKEN_HEADER]: 'test-service-token' } })).status).toBe(403);
    const res = await SELF.fetch(url, { headers: { [DEV_ACTOR_HEADER]: ulid() } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { byPath: Record<string, unknown>; versions: unknown[]; notRecorded: string[]; clear: boolean };
    expect(Object.keys(body.byPath)).toEqual(['drain', 'unwoken', 'reconcile', 'sweeper', 'self-visit', 'peer-write', 'shared-credential', 'envelope-v1', 'old-spelling']);
    expect(Array.isArray(body.versions)).toBe(true);
    expect(body.notRecorded.length).toBeGreaterThan(0);
    // What the switches say here, as states and never as values.
    const { dueWorkOwners, switches } = body as unknown as { dueWorkOwners: { kind: string; owner: string }[]; switches: { setting: string; state: string }[] };
    expect(dueWorkOwners.map((o) => o.kind)).toContain('hostname');
    expect(switches.map((s) => s.setting)).toEqual(expect.arrayContaining(['WAITED_DEPLOYS', 'LAKE_PASS_NET']));
  });

  it('answers `?only=switches` from the environment alone, to staff alone, and walks no directory', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const only = (headers: Record<string, string>) => worker.fetch(new Request(`${url}?only=switches`, { headers }), env as never);
    expect((await only({})).status).toBe(401);
    expect((await only({ [SERVICE_TOKEN_HEADER]: 'test-service-token' })).status).toBe(403);
    const res = await only({ [DEV_ACTOR_HEADER]: ulid() });
    expect(res.status).toBe(200);
    expect(Object.keys((await res.json()) as object).sort()).toEqual(['dueWorkOwners', 'switches']);
    // The full read writes its counts line after it has walked the directory; this one never gets that far.
    expect(log.mock.calls.filter((c) => String(c[0]).startsWith('old-build-paths'))).toEqual([]);
    log.mockRestore();
  });
});
