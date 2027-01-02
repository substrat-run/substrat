import { createControlPlaneApi } from './setup/build-fixtures.js';
/**
 * RFC wire-signing follow-on 4, the readiness report: `POST /wire-auth/readiness` and its gate
 * predicates (what blocks `signed-only`, a key drop and the withdrawal of the shared credential).
 * The confirmation it reads from the walk's rows is judged on its own first; then the route is driven
 * over a fleet pushed through the real uploader (Cloudflare stubbed at `fetch`) and walked through a
 * fake of the script-settings endpoint, as the walk's own suite does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { LIST_PAGE_MAX, platformActorId, scopeId, tenantId, type DeploymentWireAuth, type TenantId } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair, scopeStoreKeyId } from '@substrat-run/contracts/scope-store-envelope';
import { WIRE_STATE_VAR } from '@substrat-run/contracts/wire-signing';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { createWfpUploader, deploymentRefFor, DEV_ACTOR_HEADER, stableDeploymentRefFor, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { PLATFORM_ENTRY_MODULE } from '../src/platform-entry.js';
import {
  WIRE_CONFIRM_ROWS_MAX,
  WIRE_READINESS_ADVISORY,
  WIRE_READINESS_AS_OF,
  WIRE_READINESS_BOUNDS,
  WIRE_READINESS_REASONS as R,
  wireConfirmation,
  wireKeyDropSince,
  type WireBlocker,
  type WireReadinessReport,
} from '../src/wire-readiness.js';
import type { ScriptBinding, WireSettingsApi } from '../src/wire-settings.js';
import { WIRE_VERSION2_HOLDS as H, wireVersion2Preflight } from '../src/wire-version2-preflight.js';
import { WIRE_SIGNED_ONLY_SCRIPT_HOLDS, type WireUploadSettings } from '../src/wire-upload.js';
import { wireCountsCache, wireScriptWindow, WIRE_COUNTS_TTL_MS, WIRE_CUTOVER_WINDOW_DAYS, WIRE_DOWN_CHANNEL_HOLDS as F, WIRE_SCRIPT_WINDOW_HOLDS, type WireCountRow, type WireCountsCache } from '../src/wire-down-channel.js';
import type { ObservabilityReader } from '../src/observability.js';
import type { WireWalkPass } from '../src/wire-walk.js';
import { heldManifest } from './held-manifest.js';

/** What a bundle whose scope host keeps nonces carries (RFC §4): the claim the entry asks for, and the table. */
const NONCE = " class Host { claimWireNonceLocal() {} } globalThis[Symbol.for('substrat.scope-sweep-host')] = () => new Host(); const ddl = 'CREATE TABLE IF NOT EXISTS _substrat_wire_nonces (nonce TEXT)';";

const T0 = '2026-10-01T10:00:00.000Z';
const T1 = '2026-10-01T10:01:00.000Z';
const T2 = '2026-10-01T10:02:00.000Z';
/** A walk row as the route writes it. */
const pass = (over: Record<string, unknown>) => ({
  after: { apply: true, confirm: true, startedAt: T0, from: null, next: null, walked: 1, updated: [], held: [], released: [], skipped: [], failed: [], ...over },
});

describe('the last confirming walk, read from the walk’s rows (newest first); it fails closed', () => {
  it('a whole confirming walk, its passes chained from the start of the fleet to its end, confirms from when it began', () => {
    const rows = [pass({ from: 'b|', next: null, startedAt: T2 }), pass({ from: 'a|', next: 'b|', startedAt: T1 }), pass({ from: null, next: 'a|', startedAt: T0 })];
    expect(wireConfirmation(rows)).toEqual({ status: 'confirmed', startedAt: T0, passes: 3 });
    // Dry runs between its passes change nothing, and are passed over.
    const withDry = [rows[0]!, pass({ apply: false, confirm: false, from: 'x|', next: 'y|' }), rows[1]!, rows[2]!];
    expect(wireConfirmation(withDry)).toEqual({ status: 'confirmed', startedAt: T0, passes: 3 });
    // A single pass that walked the whole fleet.
    expect(wireConfirmation([pass({})])).toEqual({ status: 'confirmed', startedAt: T0, passes: 1 });
  });

  it('is unknown with no walk, or when the last applied walk was not a confirming one', () => {
    expect(wireConfirmation([])).toMatchObject({ status: 'unknown' });
    expect(wireConfirmation([pass({ apply: false })])).toMatchObject({ status: 'unknown' });
    expect(wireConfirmation([pass({ confirm: false }), pass({})])).toMatchObject({ status: 'unknown', reason: 'the last applied walk was not a confirming one' });
  });

  it('is unknown when an applied walk that was not confirming ran inside it', () => {
    const rows = [pass({ from: 'a|', next: null }), pass({ confirm: false, from: null, next: 'a|' }), pass({ from: null, next: 'a|' })];
    expect(wireConfirmation(rows)).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/not confirming ran inside/) });
  });

  it('is unknown with a gap between its passes, or when it did not reach the end of the fleet or back to its start', () => {
    expect(wireConfirmation([pass({ from: 'b|', next: null }), pass({ from: null, next: 'a|' })])).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/gap/) });
    expect(wireConfirmation([pass({ next: 'a|' })])).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/end of the fleet/) });
    expect(wireConfirmation([pass({ from: 'a|' })])).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/start of the fleet/) });
  });

  it('is unknown when a pass in it was refused or ended in an error', () => {
    expect(wireConfirmation([pass({ refused: 'rollout-refused: x' })])).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/refused or ended/) });
    expect(wireConfirmation([pass({ from: 'a|' }), pass({ next: 'a|', error: 'stopped' })])).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/refused or ended/) });
  });

  it('is unknown for a row it cannot read, and for a pass that does not record when it began', () => {
    expect(wireConfirmation([pass({}), { after: { apply: 'yes' } }])).toMatchObject({ status: 'unknown', reason: 'a fleet walk row could not be read' });
    expect(wireConfirmation([{ after: null }])).toMatchObject({ status: 'unknown' });
    expect(wireConfirmation([pass({ startedAt: undefined })])).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/when it began/) });
    expect(wireConfirmation([pass({ startedAt: 'yesterday' })])).toMatchObject({ status: 'unknown', reason: 'a fleet walk row could not be read' });
  });

  it('is unknown when the walk runs past the rows read, and confirmed when it ends inside them', () => {
    // A walk of more passes than the report reads: its start is beyond the read.
    const long = Array.from({ length: WIRE_CONFIRM_ROWS_MAX + 1 }, (_, i) =>
      pass({ from: `v${WIRE_CONFIRM_ROWS_MAX - i}|`, next: i === 0 ? null : `v${WIRE_CONFIRM_ROWS_MAX - i + 1}|` }),
    );
    expect(wireConfirmation(long)).toMatchObject({ status: 'unknown', reason: 'the last confirming walk runs past the rows read' });
    // More rows than the read, but the walk is whole inside it.
    const older = Array.from({ length: WIRE_CONFIRM_ROWS_MAX }, () => pass({ apply: false }));
    expect(wireConfirmation([pass({}), ...older])).toEqual({ status: 'confirmed', startedAt: T0, passes: 1 });
    // A read cut before any applied walk.
    expect(wireConfirmation(Array.from({ length: WIRE_CONFIRM_ROWS_MAX + 1 }, () => pass({ apply: false })))).toMatchObject({
      status: 'unknown',
      reason: 'no applied walk is among the rows read',
    });
  });
});

describe('a key drop’s since', () => {
  const now = new Date('2026-10-02T00:00:00.000Z');
  it('is refused missing, unreadable or in the future, each with a fixed sentence; an instant in the past is taken', () => {
    expect(wireKeyDropSince(undefined, now)).toEqual({ refused: 'a key drop names since: when the control plane’s list stopped naming the key' });
    expect(wireKeyDropSince('', now)).toMatchObject({ refused: expect.stringMatching(/names since/) });
    expect(wireKeyDropSince('last tuesday', now)).toEqual({ refused: 'since is an ISO 8601 instant' });
    expect(wireKeyDropSince(42, now)).toEqual({ refused: 'since is an ISO 8601 instant' });
    expect(wireKeyDropSince('2026-10-03T00:00:00.000Z', now)).toEqual({ refused: 'since is not in the future' });
    expect(wireKeyDropSince(T0, now)).toBe(T0);
  });
});

describe('the readiness report', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const person = platformActorId.parse(ulid());
  let scripts: Map<string, ScriptBinding[]>;
  let settingsCalls: number;
  let moduleFetches: number;
  /** The vertical's own module as last pushed, which the stubbed module read hands back, as the runtime would. */
  let pushedWorker: string;
  let keys: { router: string[]; platform: string[] };
  let kids: { router: string[]; platform: string[] };
  const tenants: string[] = [];

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-wire-readiness-'));
    host = new SqliteScopeHost({ dir });
    scripts = new Map();
    settingsCalls = 0;
    moduleFetches = 0;
    pushedWorker = `export default {};${NONCE}`;
    tenants.length = 0;
    const pairs = await Promise.all([1, 2, 3, 4, 5].map(() => generateScopeStoreKeyPair()));
    keys = { router: [pairs[0]!.publicKey, pairs[1]!.publicKey, pairs[4]!.publicKey], platform: [pairs[2]!.publicKey, pairs[3]!.publicKey] };
    kids = { router: await Promise.all(keys.router.map(scopeStoreKeyId)), platform: await Promise.all(keys.platform.map(scopeStoreKeyId)) };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string; body?: FormData }) => {
        if (init?.method === 'PUT' && init.body instanceof FormData) {
          const meta = JSON.parse(await (init.body.get('metadata') as File).text());
          scripts.set(decodeURIComponent(url.split('/scripts/')[1]!.split('/')[0]!), meta.bindings ?? []);
        }
        return new Response('{}', { status: 200 });
      }),
    );
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const settingsApi: WireSettingsApi = {
    async read(script) {
      settingsCalls++;
      return (scripts.get(script) ?? []).map((b) => ({ ...b }));
    },
    async write(script, body) {
      settingsCalls++;
      const kept = (scripts.get(script) ?? []).filter((b) => body.keep_bindings.includes(b.type));
      scripts.set(script, [...body.bindings.map((b) => ({ ...b })), ...kept]);
    },
  };
  const appWith = (wireUpload: WireUploadSettings, observability?: ObservabilityReader, wireCountsCache?: WireCountsCache, more: Record<string, unknown> = {}) =>
    createControlPlaneApi({
      ...more,
      ...(observability ? { observability } : {}),
      ...(wireCountsCache ? { wireCountsCache } : {}),
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' , legacyCredentialNames: { router: 'ROUTER_SECRET', platform: 'PLATFORM_SECRET' } }),
      fetchVerticalModules: async () => {
        moduleFetches++;
        const kind = 'application/javascript+module';
        return [
          { name: PLATFORM_ENTRY_MODULE, content: new TextEncoder().encode('export default {}'), contentType: kind },
          { name: 'worker.js', content: new TextEncoder().encode(pushedWorker), contentType: kind },
        ];
      },
      wireSettings: settingsApi,
      wireUpload,
    });
  /** The lists as given: the key in use and its standby for each issuer. */
  /** With the environment's gate open for the forward move (`WIRE_DOWN_CHANNEL`), as an environment that may flip has it. */
  const fleet = (router = keys.router.slice(0, 2), platform = keys.platform): WireUploadSettings => ({ routerKeys: router.join(','), platformKeys: platform.join(','), downChannel: 'signed-only' });

  /** Moves the clock on, so a version pushed before it has run that long. */
  const hoursPass = (hours: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + hours * 3_600_000 + 1_000 });

  /** A live scope bound to a version, as a preview of it is: what makes that version's script live. */
  const bindTo = async (tenant: TenantId, vertical: string, versionId: string, tag = ulid().toLowerCase()) => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(person, { tenantId: tenant, scopeId: id, vertical, kind: 'preview', slug: previewScopeSlug(vertical, tag) });
    await host.admin.activateScope(person, tenant, id);
    await host.admin.bindScopeVersion(person, tenant, id, versionId);
    return id;
  };
  /** The script whose signed lines the fixtures' counts carry: one of the fleet's own, set once a vertical is pushed. */
  const signedBy = { ref: 'any' };
  const vertical = async (app: ReturnType<typeof createControlPlaneApi>, slug: string, worker = `export default {};${NONCE}`, everyMinutes?: number) => {
    const id = tenantId.parse(ulid());
    tenants.push(id);
    await host.admin.createTenant(person, { id, slug, name: slug });
    const push = async (source = worker) => {
      pushedWorker = source;
      const fd = new FormData();
      const manifest = await heldManifest({
        version: `0.1.${ulid().toLowerCase()}`,
        entry: 'worker.js',
        compatibilityDate: '2025-01-01',
        doClasses: ['ScopeDO', ...(everyMinutes ? ['SweeperDO'] : [])],
        bindings: ['SCOPE:ScopeDO', ...(everyMinutes ? ['SWEEPER:SweeperDO'] : [])].map((b) => ({ type: 'durable_object_namespace', name: b.split(':')[0]!, class_name: b.split(':')[1]! })),
        digests: { manifest: 'm1', permission: 'p1', migration: 'g1' },
        registry: { permissions: [], roles: [], entityGrants: [] },
        ...(everyMinutes ? { schedules: [{ moduleId: '@acme/jobs', operation: 'jobs/run', cadence: { everyMinutes } }], sweeperClasses: ['SweeperDO'] } : {}),
      });
      fd.set('manifest', JSON.stringify(manifest));
      fd.set('tenant', slug);
      fd.set('worker.js', new Blob([source], { type: 'application/javascript+module' }), 'worker.js');
      const res = await app.request('/verticals/crm/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: person }, body: fd });
      expect(res.status, await res.clone().text()).toBe(201);
      const pushed = (await res.json()) as { id: string; verticalSlug: string };
      await bindTo(id, pushed.verticalSlug, pushed.id);
      return pushed;
    };
    /** A push and its promote: the serving script, uploaded again. */
    const release = async (source?: string) => {
      const served = await push(source);
      const res = await app.request(`/verticals/${encodeURIComponent(served.verticalSlug)}/channels/prod/promote`, {
        method: 'POST',
        headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' },
        body: JSON.stringify({ versionId: served.id }),
      });
      expect(res.status, await res.clone().text()).toBe(200);
      return served;
    };
    const served = await release();
    const preview = await push();
    const s = served.verticalSlug;
    signedBy.ref = stableDeploymentRefFor(s);
    return { slug: s, release, scripts: [stableDeploymentRefFor(s), deploymentRefFor(s, served.id), deploymentRefFor(s, preview.id)] };
  };
  const post = (app: ReturnType<typeof createControlPlaneApi>, path: string, body: unknown, headers: Record<string, string> = { [DEV_ACTOR_HEADER]: person }) =>
    app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const walkAll = async (app: ReturnType<typeof createControlPlaneApi>, body: Record<string, unknown>) => {
    let cursor: string | null = null;
    do {
      const res = await post(app, '/wire-auth/walk', { limit: 2, ...body, ...(cursor ? { cursor } : {}) });
      expect(res.status, await res.clone().text()).toBe(200);
      cursor = ((await res.json()) as WireWalkPass).next;
    } while (cursor !== null);
  };
  const confirmWalk = (app: ReturnType<typeof createControlPlaneApi>) => walkAll(app, { apply: true, confirm: true });
  /** Every page of the report, from the start of the fleet, joined. */
  const report = async (app: ReturnType<typeof createControlPlaneApi>, body: Record<string, unknown> = {}) => {
    const pages: WireReadinessReport[] = [];
    let cursor: string | null = null;
    do {
      const res = await post(app, '/wire-auth/readiness', { limit: 2, ...body, ...(cursor ? { cursor } : {}) });
      expect(res.status, await res.clone().text()).toBe(200);
      const page = (await res.json()) as WireReadinessReport;
      pages.push(page);
      cursor = page.next;
    } while (cursor !== null && pages.length < 50);
    const scriptBlockers = (pick: (p: WireReadinessReport) => readonly WireBlocker[] | undefined) =>
      pages.flatMap((p) => (pick(p) ?? []).filter((b) => b.kind === 'script'));
    return {
      pages,
      first: pages[0]!,
      scripts: pages.flatMap((p) => p.scripts),
      signedOnly: scriptBlockers((p) => p.blockers.signedOnly),
      keyDrop: scriptBlockers((p) => p.blockers.keyDrop),
      withdrawal: scriptBlockers((p) => p.blockers.credentialWithdrawal),
      version2: scriptBlockers((p) => p.blockers.version2),
      fleetWide: (pick: (p: WireReadinessReport) => readonly WireBlocker[] | undefined) => (pick(pages[0]!) ?? []).filter((b) => b.kind !== 'script'),
    };
  };
  const reasonsFor = (blockers: readonly WireBlocker[], ref: string) => blockers.filter((b) => b.deploymentRef === ref).map((b) => b.reason);
  /** One accepted signed call on each of an app's scripts, at the version it runs: counts that say something about each. */
  const signedLinesOf = (v: { slug: string; scripts: readonly string[] }): Promise<WireCountRow[]> =>
    Promise.all(
      v.scripts.map(async (s) => ({ deploymentRef: s, versionId: (await recordOf(v.slug, s)).versionId, outcome: 'signed-accepted', reason: null, fault: null, legacy: 'valid', count: 9 })),
    );
  const directory = () => new Database(join(dir, '_directory.sqlite'));
  const recordOf = async (slug: string, ref: string) =>
    (await host.admin.listWireAuth!(person, { reach: { fleet: true }, verticalSlug: slug, limit: LIST_PAGE_MAX })).find((r) => r.deploymentRef === ref)!;
  // A rewritten record stands for another upload: one from before the withdrawal, on the shared values,
  // unless the test gives it values of its own.
  const onShared = ({ perDeployment: _own, ...record }: DeploymentWireAuth['record']) => record;
  const rewrite = (r: DeploymentWireAuth, record: Partial<DeploymentWireAuth['record']>, recordedAt = new Date().toISOString()) =>
    host.admin.recordWireAuth!(person, { deploymentRef: r.deploymentRef, verticalSlug: r.verticalSlug, versionId: r.versionId, record: { ...onShared(r.record), ...record }, recordedAt });
  /** No reason, anywhere in a report, names a key, a key id or a tenant. */
  const expectNothingSecret = (pages: readonly WireReadinessReport[]) => {
    const reasons = JSON.stringify(pages.flatMap((p) => [...p.blockers.signedOnly, ...(p.blockers.keyDrop ?? []), ...p.blockers.credentialWithdrawal, ...p.blockers.version2].map((b) => b.reason)));
    for (const value of [...keys.router, ...keys.platform, ...kids.router, ...kids.platform, ...tenants]) expect(reasons).not.toContain(value);
  };

  it('over a clean, confirmed fleet: only what is fleet-wide, the unread counts and the down-channel not flipped; read-only, writing nothing', async () => {
    const app = appWith(fleet());
    const v = await vertical(app, 'ready-clean');
    await confirmWalk(app);
    const rowsBefore = (await host.admin.auditLog(person)).length;
    const [calls, fetches] = [settingsCalls, moduleFetches];
    const r = await report(app);
    expect(r.first.advisory).toBe(WIRE_READINESS_ADVISORY);
    expect(r.first.advisory).toMatch(/^the signed-only gate is enforced: .* \(follow-on 7\)/);
    // Judged as a walk asking for the flip would judge it: held, here, by counts it cannot read.
    expect(r.first.downChannel).toEqual({ asked: 'signed-only', admitted: false, give: 'dual', held: [F.noReader] });
    expect(r.first.counts).toEqual({ unread: F.noReader });
    expect(r.first.traffic).toEqual({ unread: R.trafficNoReader });
    expect(r.first.upCallCounts).toEqual({ unread: R.upCallsNoReader });
    expect(r.first.confirmation).toMatchObject({ status: 'confirmed' });
    expect(r.scripts.map((s) => [s.deploymentRef, s.status, s.state, s.confirmed])).toEqual(v.scripts.map((s) => [s, 'verifies', 'dual', true]));
    expect([r.signedOnly, r.withdrawal, r.version2]).toEqual([[], [], []]);
    // Version 2 has no standing blocker: every entry here verifies both versions.
    expect(r.fleetWide((p) => p.blockers.version2)).toEqual([]);
    // No standing blocker of signed-only is left: the streamed upload is signed with a stream marker and
    // each record says whether its bundle keeps nonces (RFC §3.6, §4). What is left is fleet-wide: no
    // counts to judge here (no reader, cutover or per deployment), and, for the withdrawal, a
    // down-channel nobody flipped.
    expect(r.fleetWide((p) => p.blockers.signedOnly).map((b) => [b.kind, b.reason])).toEqual([['counters', F.noReader], ['counters', R.trafficNoReader]]);
    expect(r.fleetWide((p) => p.blockers.credentialWithdrawal).map((b) => b.reason)).toEqual([F.noReader, R.trafficNoReader, R.notSignedOnly, R.upCallsNoReader]);
    // Each upload recorded what its bundle can call: nothing, here.
    expect(r.scripts.map((s) => s.upCalls)).toEqual([[], [], []]);
    // Read-only: no admin row, no settings call, no module read.
    expect((await host.admin.auditLog(person)).length).toBe(rowsBefore);
    expect([settingsCalls, moduleFetches]).toEqual([calls, fetches]);
    expectNothingSecret(r.pages);
  });

  /** A window with nothing refused in it: the preflight reads the lines as well as the records. */
  const cleanLines = { wireCounts: async ({ since, until }: { since: string; until: string }) => ({ since, until, rows: [], sampled: false, complete: true }) };

  it('the version 2 preflight over the real pages: activate only for a whole, confirmed walk; hold for a v1 entry, a missing page or a page that failed', async () => {
    const app = appWith(fleet(), cleanLines);
    const v = await vertical(app, 'ready-v2');
    await confirmWalk(app);
    const r = await report(app);
    expect(r.pages).toHaveLength(2);
    const confirmedAt = (r.first.confirmation as { startedAt: string }).startedAt;
    expect(wireVersion2Preflight(r.pages)).toEqual({ recommend: 'activate', confirmedAt, pages: 2, scripts: 3 });
    // A walk cut short at either end, or with a page that could not be read, is not the fleet.
    expect(wireVersion2Preflight(r.pages.slice(0, 1))).toEqual({ recommend: 'hold', reasons: [H.notToEnd] });
    expect(wireVersion2Preflight(r.pages.slice(1))).toEqual({ recommend: 'hold', reasons: [H.notFromStart] });
    expect(wireVersion2Preflight([r.pages[0]!, { failed: 'HTTP 502' }])).toEqual({ recommend: 'hold', reasons: [H.failed] });
    // An entry that verifies version 1 only holds it, by name, with the report's own sentence.
    const [, served] = v.scripts as [string, string];
    await rewrite(await recordOf(v.slug, served), { envelope: 1, mcpLineCaller: undefined });
    expect(wireVersion2Preflight((await report(app)).pages)).toEqual({ recommend: 'hold', reasons: [`${v.slug} (${served}): ${R.versionOneOnly}`] });
  });

  it('the MCP line caller row (#4159): an upload records that its entry admits it; one recorded before the row holds that switch and not version 2', async () => {
    const app = appWith(fleet(), cleanLines);
    const v = await vertical(app, 'ready-mcp-line');
    await confirmWalk(app);
    const r = await report(app);
    expect(wireVersion2Preflight(r.pages, 'mcpLineCaller')).toMatchObject({ recommend: 'activate', scripts: 3 });
    const [, served] = v.scripts as [string, string];
    await rewrite(await recordOf(v.slug, served), { mcpLineCaller: undefined });
    const after = await report(app);
    expect(wireVersion2Preflight(after.pages)).toMatchObject({ recommend: 'activate' });
    expect(wireVersion2Preflight(after.pages, 'mcpLineCaller')).toEqual({ recommend: 'hold', reasons: [`${v.slug} (${served}): ${R.noMcpLineCaller}`] });
  });

  it('a script the walk holds, one it could not verify, and one with no record are unknown, and block every gate', async () => {
    const app = appWith(fleet());
    const v = await vertical(app, 'ready-unknown');
    await confirmWalk(app);
    const [serving, served, preview] = v.scripts as [string, string, string];
    await rewrite(await recordOf(v.slug, serving), { walkHold: { reason: 'verify', bindings: ['SUBSTRAT_WIRE_STATE'], at: new Date().toISOString() as never } });
    await rewrite(await recordOf(v.slug, served), {
      state: 'legacy-only', audience: null, routerKids: [], platformKids: [], withheld: 'unverified',
      walkHold: { reason: 'serve-in-flight', bindings: [], at: new Date().toISOString() as never },
    });
    const db = directory();
    db.prepare('DELETE FROM vertical_wire_auth WHERE deployment_ref = ?').run(preview);
    db.close();
    const r = await report(app, { keyDrop: { issuer: 'router', kid: kids.router[2], since: new Date(Date.now() - 60_000).toISOString() } });
    expect(r.scripts.map((s) => [s.deploymentRef, s.status, s.confirmed, s.perDeployment])).toEqual([[serving, 'unknown', null, undefined], [served, 'unknown', null, undefined], [preview, 'unknown', null, undefined]]);
    expect(r.pages.reduce((n, p) => n + p.perDeployment.unknown, 0)).toBe(3);
    for (const blockers of [r.signedOnly, r.keyDrop, r.withdrawal, r.version2]) {
      expect(reasonsFor(blockers, serving)).toEqual([R.held]);
      // A held record that says unverified reads as held: either way, unknown.
      expect(reasonsFor(blockers, served)).toEqual([R.held]);
      expect(reasonsFor(blockers, preview)).toEqual([R.noRecord]);
    }
    // Its twin: the same scripts released by a fresh record read as fact again.
    await rewrite(await recordOf(v.slug, serving), { walkHold: undefined });
    expect(reasonsFor((await report(app)).signedOnly, serving)).toEqual([]);
    // Unverified with no hold cannot be written (the record refuses it), so unverified is always held.
    await expect(rewrite(await recordOf(v.slug, serving), { state: 'legacy-only', audience: null, routerKids: [], platformKids: [], withheld: 'unverified' })).rejects.toThrow();
  });

  it('names each script whose bundle can make an up-call with the shared credential on the withdrawal alone, and one whose record predates the reading as unknown', async () => {
    const app = appWith(fleet());
    const worker = `export default { fetch: () => fetch(\`\${base}/internal/email/send\`) }; const m = '/internal/mail-in/address';${NONCE}`;
    const v = await vertical(app, 'ready-up-calls', worker);
    // The walk changes no code, so it carries what the upload read.
    await confirmWalk(app);
    const [serving, served, preview] = v.scripts as [string, string, string];
    // Each pushed script can hold values of its own, so it was given them: these stand for uploads before that.
    for (const ref of [serving, served]) await rewrite(await recordOf(v.slug, ref), {});
    await rewrite(await recordOf(v.slug, preview), { upCalls: undefined });
    const r = await report(app);
    expect(r.scripts.map((s) => [s.deploymentRef, s.upCalls])).toEqual([[serving, ['email-relay', 'mail-in']], [served, ['email-relay', 'mail-in']], [preview, undefined]]);
    const named = `${R.upCalls} (email-relay, mail-in)`;
    expect([reasonsFor(r.withdrawal, serving), reasonsFor(r.withdrawal, served), reasonsFor(r.withdrawal, preview)]).toEqual([[named], [named], [R.upCallsUnknown]]);
    // Not a down-channel matter: signed-only is untouched.
    expect(r.signedOnly).toEqual([]);
    expectNothingSecret(r.pages);
    // #3374 (c), Q10: a script whose record holds per-deployment values makes its up-calls with them.
    await rewrite(await recordOf(v.slug, served), { perDeployment: { routerDigest: 'a'.repeat(64), platformDigest: 'b'.repeat(64) } });
    const own = await report(app);
    expect(reasonsFor(own.withdrawal, served)).toEqual([]);
    // K-58 step 7: each script says whether it holds values of its own, as a flag and a count per page, never the digest.
    expect(own.scripts.map((s) => [s.deploymentRef, s.perDeployment])).toEqual([[serving, false], [served, true], [preview, false]]);
    const sum = (k: 'holding' | 'shared' | 'unknown') => own.pages.reduce((n, p) => n + p.perDeployment[k], 0);
    expect([sum('holding'), sum('shared'), sum('unknown')]).toEqual([1, 2, 0]);
    expect(JSON.stringify(own.pages)).not.toContain('b'.repeat(64));
  });

  it('a record written before the last confirming walk began is unconfirmed, and blocks signed-only, a key drop and version 2', async () => {
    const app = appWith(fleet());
    const v = await vertical(app, 'ready-unconfirmed');
    await confirmWalk(app);
    const [serving] = v.scripts as [string];
    await rewrite(await recordOf(v.slug, serving), {}, '2020-01-01T00:00:00.000Z');
    const r = await report(app, { keyDrop: { issuer: 'router', kid: kids.router[2], since: '2020-01-01T00:00:00.000Z' } });
    expect(r.scripts.find((s) => s.deploymentRef === serving)).toMatchObject({ status: 'verifies', confirmed: false });
    expect(reasonsFor(r.signedOnly, serving)).toEqual([R.unconfirmed]);
    expect(reasonsFor(r.keyDrop, serving)).toEqual([R.unconfirmed]);
    expect(reasonsFor(r.version2, serving)).toEqual([R.unconfirmed]);
    // The others, written by the walk, are confirmed.
    expect(r.scripts.filter((s) => s.deploymentRef !== serving).map((s) => s.confirmed)).toEqual([true, true]);
  });

  it('with no confirming walk, or one a later applied walk followed, confirmation is unknown and blocks signed-only, a key drop and version 2', async () => {
    const app = appWith(fleet());
    await vertical(app, 'ready-no-confirm');
    const since = new Date(Date.now() - 60_000).toISOString();
    const none = await report(app, { keyDrop: { issuer: 'router', kid: kids.router[2], since } });
    expect(none.first.confirmation).toEqual({ status: 'unknown', reason: 'no applied confirming walk is recorded' });
    for (const gate of [none.fleetWide((p) => p.blockers.signedOnly), none.fleetWide((p) => p.blockers.keyDrop), none.fleetWide((p) => p.blockers.version2)]) {
      expect(gate.filter((b) => b.kind === 'confirmation').map((b) => b.reason)).toEqual([`${R.confirmationUnknown}: no applied confirming walk is recorded`]);
    }
    expect(none.scripts.every((s) => s.confirmed === null)).toBe(true);
    // Confirmed, then walked again without confirming: unknown again until the next confirming walk.
    await confirmWalk(app);
    expect((await report(app)).first.confirmation).toMatchObject({ status: 'confirmed' });
    await walkAll(app, { apply: true });
    expect((await report(app)).first.confirmation).toEqual({ status: 'unknown', reason: 'the last applied walk was not a confirming one' });
    // A dry run after it changes nothing.
    await confirmWalk(app);
    await walkAll(app, { confirm: true });
    expect((await report(app)).first.confirmation).toMatchObject({ status: 'confirmed' });
  });

  it('keeps the last confirming walk once the admin log no longer holds its rows, and reads unknown on a host with no record of it (K-70)', async () => {
    const app = appWith(fleet());
    await vertical(app, 'ready-pruned');
    await confirmWalk(app);
    const confirmed = (await report(app)).first.confirmation;
    expect(confirmed).toMatchObject({ status: 'confirmed' });
    // The window prunes the walk's rows; its own record keeps what the judgement reads.
    const directory = new Database(join(dir, '_directory.sqlite'));
    const pruned = directory.prepare(`DELETE FROM _substrat_admin_log WHERE action = 'walkWireAuth'`).run();
    directory.close();
    expect(pruned.changes).toBeGreaterThan(0);
    expect((await report(app)).first.confirmation).toEqual(confirmed);
    // A host without the record: unknown, never confirmed.
    const admin = { ...host.admin, wireWalkPasses: undefined };
    const bare = new Proxy(host, { get: (target, key) => (key === 'admin' ? admin : Reflect.get(target, key, target)) });
    const without = createControlPlaneApi({
      host: bare,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
      wireUpload: fleet(),
    });
    expect((await report(without)).first.confirmation).toEqual({ status: 'unknown', reason: 'this control plane keeps no record of the fleet walk' });
  });

  it('a key drop: the key still listed, still trusted, the key in use missing, a confirming walk from before; then clean once walked and confirmed', async () => {
    const before = fleet([keys.router[0]!, keys.router[1]!]);
    const v = await vertical(appWith(before), 'ready-drop');
    await confirmWalk(appWith(before));
    const dropped = kids.router[1]!;
    const later = async () => (await new Promise((r) => setTimeout(r, 5)), new Date().toISOString());
    // Asked while the control plane still lists it, after the confirming walk began.
    const listed = await report(appWith(before), { keyDrop: { issuer: 'router', kid: dropped, since: await later() } });
    expect(listed.fleetWide((p) => p.blockers.keyDrop).map((b) => b.reason)).toEqual([R.stillListed, R.confirmedBeforeSince]);
    for (const s of v.scripts) expect(reasonsFor(listed.keyDrop, s), s).toEqual([R.stillTrusted]);
    // The list moved on: the key dropped, a new standby beside the key in use.
    const after = fleet([keys.router[0]!, keys.router[2]!]);
    const since = await later();
    const moved = await report(appWith(after), { keyDrop: { issuer: 'router', kid: dropped, since } });
    expect(moved.first.keyDrop).toEqual({ issuer: 'router', since });
    expect(moved.fleetWide((p) => p.blockers.keyDrop).map((b) => b.reason)).toEqual([R.confirmedBeforeSince]);
    for (const s of v.scripts) expect(reasonsFor(moved.keyDrop, s), s).toEqual([R.stillTrusted, R.lacksKeyInUse]);
    // signed-only reads them as not carrying what is given now.
    for (const s of v.scripts) expect(reasonsFor(moved.signedOnly, s), s).toEqual([R.stale]);
    // Walked (applied) but not confirmed: confirmation is unknown, which blocks.
    await walkAll(appWith(after), { apply: true });
    const walked = await report(appWith(after), { keyDrop: { issuer: 'router', kid: dropped, since } });
    expect(walked.fleetWide((p) => p.blockers.keyDrop).map((b) => b.kind)).toEqual(['confirmation']);
    expect(walked.keyDrop).toEqual([]);
    // Confirmed: nothing blocks the drop.
    await confirmWalk(appWith(after));
    const clean = await report(appWith(after), { keyDrop: { issuer: 'router', kid: dropped, since } });
    expect(clean.pages.flatMap((p) => p.blockers.keyDrop ?? [])).toEqual([]);
    expectNothingSecret([...listed.pages, ...moved.pages, ...clean.pages]);
    // The issuer's only key cannot be dropped.
    const single = fleet([keys.router[0]!]);
    const only = await report(appWith(single), { keyDrop: { issuer: 'router', kid: kids.router[0], since } });
    expect(only.fleetWide((p) => p.blockers.keyDrop).map((b) => b.reason)).toEqual(expect.arrayContaining([R.stillListed, R.listWouldEmpty]));
  });

  it('a script with no standby key, one uploaded without the entry, and one whose entry verifies version 1 only, block signed-only by name', async () => {
    const single = fleet([keys.router[0]!], [keys.platform[0]!]);
    const app = appWith(single);
    const v = await vertical(app, 'ready-standby');
    await confirmWalk(app);
    const r = await report(app);
    for (const s of v.scripts) expect(reasonsFor(r.signedOnly, s), s).toEqual([R.noRouterStandby, R.noPlatformStandby]);
    const [serving] = v.scripts as [string];
    await rewrite(await recordOf(v.slug, serving), { envelope: null, entrySkipped: 'it writes its own invocation line', streamMarker: undefined, nonceStore: undefined, mcpLineCaller: undefined });
    const unwrapped = await report(app);
    expect(unwrapped.scripts.find((s) => s.deploymentRef === serving)).toMatchObject({ status: 'not-verifying' });
    expect(reasonsFor(unwrapped.signedOnly, serving)).toEqual([R.noEntry]);
    expect(reasonsFor(unwrapped.withdrawal, serving)).toEqual([R.noEntry]);
    // An entry that verifies nothing is not judged on which version it verifies (K-66, #3373).
    expect(reasonsFor(unwrapped.version2, serving)).toEqual([]);
    // One uploaded before version 2 existed still verifies version 1. It refuses the signers' version 2,
    // so the shared credential is all that serves it: it blocks the switch and signed-only alike.
    const [, served] = v.scripts as [string, string];
    await rewrite(await recordOf(v.slug, served), { envelope: 1, mcpLineCaller: undefined });
    const older = await report(app);
    expect(older.scripts.find((s) => s.deploymentRef === served)).toMatchObject({ status: 'verifies' });
    expect(reasonsFor(older.version2, served)).toEqual([R.versionOneOnly]);
    expect(reasonsFor(older.signedOnly, served)).toEqual([R.versionOneOnly, R.noRouterStandby, R.noPlatformStandby]);
    expect(reasonsFor(older.withdrawal, served)).toContain(R.versionOneOnly);
    // An entry built before the stream marker refuses the signed streamed upload, so it blocks signed-only by name.
    await rewrite(await recordOf(v.slug, served), { streamMarker: undefined });
    const unmarked = await report(app);
    expect(reasonsFor(unmarked.signedOnly, served)).toEqual([R.noStreamMarker, R.versionOneOnly, R.noRouterStandby, R.noPlatformStandby]);
    expect(reasonsFor(unmarked.withdrawal, served)).toContain(R.noStreamMarker);
  });

  it('no list, or refused settings, block at the settings', async () => {
    const v = await vertical(appWith({}), 'ready-settings');
    const none = await report(appWith({}));
    expect(none.fleetWide((p) => p.blockers.signedOnly).map((b) => b.reason)).toContain(F.listsUnloaded);
    for (const s of v.scripts) expect(reasonsFor(none.signedOnly, s)[0], s).toBe(`${R.noLists} (unconfigured)`);
    const refused = await report(appWith({ routerKeys: 'not-a-key', platformKeys: keys.platform.join(',') }));
    const settings = refused.fleetWide((p) => p.blockers.signedOnly).filter((b) => b.kind === 'settings');
    expect(settings.map((b) => b.reason)).toEqual([expect.stringMatching(/^the control plane’s wire settings are refused \(lists-refused\): WIRE_ROUTER_PUBLIC_KEYS/)]);
    expect(refused.fleetWide((p) => p.blockers.credentialWithdrawal).map((b) => b.kind)).toContain('settings');
  });

  it('every script blocker of signed-only blocks the credential withdrawal too: a script that does not carry and verify signed calls still needs the credential', async () => {
    const lists = fleet();
    // A script given lists: what blocks its withdrawal is what blocks its signed-only.
    const given = await vertical(appWith(lists), 'ready-given');
    const givenReport = await report(appWith(lists));
    for (const s of given.scripts) expect(reasonsFor(givenReport.withdrawal, s), s).toEqual(reasonsFor(givenReport.signedOnly, s));
    // No list: no deployment is given lists, and that holds the withdrawal fleet-wide too.
    const off = await vertical(appWith({}), 'ready-off');
    const offReport = await report(appWith({}));
    for (const s of off.scripts) expect(reasonsFor(offReport.withdrawal, s), s).toEqual([`${R.noLists} (unconfigured)`]);
    expect(offReport.fleetWide((p) => p.blockers.credentialWithdrawal).map((b) => b.reason)).toEqual(expect.arrayContaining([F.listsUnloaded]));
    // Lists withheld because they were refused at upload.
    const refusedLists: WireUploadSettings = { routerKeys: 'not-a-key', platformKeys: lists.platformKeys! };
    const withheld = await vertical(appWith(refusedLists), 'ready-withheld');
    const withheldReport = await report(appWith(refusedLists));
    for (const s of withheld.scripts) expect(reasonsFor(withheldReport.withdrawal, s), s).toEqual([`${R.noLists} (lists-refused)`]);
    // No standby, and a record before the confirming walk: each blocks the withdrawal as it blocks signed-only.
    const single = fleet([keys.router[0]!], [keys.platform[0]!]);
    const standby = await vertical(appWith(single), 'ready-w-standby');
    await confirmWalk(appWith(single));
    await rewrite(await recordOf(standby.slug, standby.scripts[0]!), {}, '2020-01-01T00:00:00.000Z');
    const standbyReport = await report(appWith(single));
    expect(reasonsFor(standbyReport.withdrawal, standby.scripts[0]!)).toEqual([R.noRouterStandby, R.noPlatformStandby, R.unconfirmed]);
    for (const s of standby.scripts.slice(1)) expect(reasonsFor(standbyReport.withdrawal, s), s).toEqual([R.noRouterStandby, R.noPlatformStandby]);
    // And the confirmation unknown blocks it too (an applied walk that was not confirming ran last).
    await walkAll(appWith(single), { apply: true });
    const unconfirmedReport = await report(appWith(single));
    expect(unconfirmedReport.fleetWide((p) => p.blockers.credentialWithdrawal).map((b) => b.kind)).toContain('confirmation');
  });

  it('refused settings are reported alone: the list state they hide is not', async () => {
    await vertical(appWith(fleet()), 'ready-refused-alone');
    for (const settings of [{ routerKeys: fleet().routerKeys! }, { routerKeys: 'not-a-key', platformKeys: fleet().platformKeys! }]) {
      const r = await report(appWith(settings));
      const reasons = r.fleetWide((p) => p.blockers.signedOnly).filter((b) => b.kind === 'settings').map((b) => b.reason);
      expect(reasons, JSON.stringify(settings)).toEqual([expect.stringMatching(/^the control plane’s wire settings are refused/)]);
      expect(reasons).not.toContain(F.listsUnloaded);
    }
    // Its twin: no list at all is named as such, and is not a refusal.
    const none = await report(appWith({}));
    expect(none.fleetWide((p) => p.blockers.signedOnly).filter((b) => b.kind === 'settings').map((b) => b.reason)).toEqual([F.listsUnloaded]);
  });

  it('says its answer is as of each record, not live, on every page', async () => {
    const app = appWith(fleet());
    await vertical(app, 'ready-as-of');
    const r = await report(app, { limit: 1 });
    for (const p of r.pages) expect(p.asOf).toBe(WIRE_READINESS_AS_OF);
    expect(WIRE_READINESS_AS_OF).toMatch(/not live: run the confirming pass immediately before any flip or drop, and run the report after it/);
  });

  it('the flip: a walk gives signed-only script by script, on each one’s own counts; an upload follows the walk, a bundle without the nonce store stays dual, and a walk asking for dual takes it back', async () => {
    let rows: WireCountRow[] = [];
    const observability = {
      wireCounts: async ({ since, until }: { since: string; until: string }) => ({ since, until, rows, sampled: false, complete: true }),
    } as unknown as ObservabilityReader;
    const asked: WireUploadSettings = { ...fleet(), cutoverWindowHours: '1' };
    const forward = { downChannel: 'signed-only' };
    const app = appWith(asked, observability);
    const stateOf = async (slug: string, ref: string) => [(await recordOf(slug, ref)).record.state, scripts.get(ref)?.find((b) => b.name === WIRE_STATE_VAR)?.text];
    const statesOf = (v: { slug: string; scripts: readonly string[] }) => Promise.all(v.scripts.map(async (s) => (await stateOf(v.slug, s)).join()));
    const lastRow = async () => (await host.admin.auditLog(person, { action: 'walkWireAuth', order: 'desc', limit: 1 }))[0]?.after as Record<string, unknown>;
    const [dual, signed] = ['dual,dual', 'signed-only,signed-only'];
    // No walk admitted it: an upload gives dual, and reads no count.
    const v = await vertical(app, 'flip-a');
    expect(await statesOf(v)).toEqual([dual, dual, dual]);
    // No signed traffic at all shows nothing yet: the whole flip is held, and the walk's row says why.
    await walkAll(app, { apply: true, confirm: true, ...forward });
    expect(await lastRow()).toMatchObject({ downChannel: 'dual', downChannelHeld: [F.noSigned] });
    expect(await statesOf(v)).toEqual([dual, dual, dual]);
    // The serving script's own lines hold it. The served script's fault is another version's (the other
    // environment's, say), and is not its own: each of the other two accepted signed calls, and is not held.
    const [serving, served, preview] = v.scripts as [string, string, string];
    const running = (await recordOf(v.slug, serving)).versionId;
    const line = (deploymentRef: string, versionId: string | null, outcome: string, legacy: string, count: number, reason: string | null = null): WireCountRow => ({ deploymentRef, versionId, outcome, reason, fault: null, legacy, count });
    const signedOn = async (ref: string) => line(ref, (await recordOf(v.slug, ref)).versionId, 'signed-accepted', 'valid', 1);
    rows = [
      line(serving, running, 'signed-accepted', 'valid', 40),
      line(serving, running, 'legacy-accepted', 'valid', 2, 'missing'),
      line(served, 'another-version', 'fault', 'valid', 9),
      await signedOn(served),
      await signedOn(preview),
    ];
    // Pushed just now, no script has run for the window: a walk holds each on that alone.
    const young = (await (await post(app, '/wire-auth/walk', { limit: 50, ...forward })).json()) as WireWalkPass;
    expect(young.scripts.map((s) => s.signedOnlyHeld)).toEqual([expect.arrayContaining([WIRE_SCRIPT_WINDOW_HOLDS.young]), [WIRE_SCRIPT_WINDOW_HOLDS.young], [WIRE_SCRIPT_WINDOW_HOLDS.young]]);
    hoursPass(1);
    const unflipped = await report(app);
    expect(unflipped.first.counts).toMatchObject({ tally: { signedAccepted: 42, legacyAccepted: 2, refused: 2, fault: 9 } });
    const ownLines = [expect.stringMatching(/^2 legacy acceptances/), expect.stringMatching(/^2 refused envelopes/)];
    // The other two are due for the walk that gives it to them.
    expect([serving, served, preview].map((s) => reasonsFor(unflipped.signedOnly, s))).toEqual([ownLines, [R.stale], [R.stale]]);
    // Only the per-deployment counts this reader does not read are left for the fleet.
    expect(unflipped.fleetWide((p) => p.blockers.signedOnly).filter((b) => b.kind === 'counters').map((b) => b.reason)).toEqual([R.trafficNoReader]);
    const dry = (await (await post(app, '/wire-auth/walk', { limit: 50, ...forward })).json()) as WireWalkPass;
    expect(dry.scripts.map((s) => s.signedOnlyHeld)).toEqual([ownLines, undefined, undefined]);
    // A walk asking nothing gives nothing new: only an ask moves forward.
    await walkAll(app, { apply: true, confirm: true });
    expect(await statesOf(v)).toEqual([dual, dual, dual]);
    await walkAll(app, { apply: true, confirm: true, ...forward });
    expect(await lastRow()).toMatchObject({ downChannel: 'signed-only' });
    expect(await statesOf(v)).toEqual([dual, signed, signed]);
    // Pushed again, it starts from no lines, but an upload reads no counts: it waits for the walk, which
    // follows the one that admitted the flip without asking again, and gives it once it has run clean.
    await v.release();
    expect(await statesOf(v)).toEqual([dual, signed, signed]);
    hoursPass(1);
    rows = [await signedOn(serving)];
    await walkAll(app, { apply: true, confirm: true });
    expect(await statesOf(v)).toEqual([signed, signed, signed]);
    // Flipped: its counts are not judged again, by a walk or an upload, and nor is a new app's.
    rows = v.scripts.map((s) => line(s, null, 'legacy-accepted', 'valid', 3));
    rows.push(line(serving, (await recordOf(v.slug, serving)).versionId, 'fault', 'valid', 3));
    await walkAll(app, { apply: true, confirm: true });
    await v.release();
    expect(await statesOf(v)).toEqual([signed, signed, signed]);
    const late = await vertical(app, 'flip-b');
    expect(await statesOf(late)).toEqual([signed, signed, signed]);
    // Nor is the window: a refused one holds a flip not yet given, never one a walk already gave.
    const typo = appWith({ ...asked, cutoverWindowHours: '24h' }, observability);
    const kept = await vertical(typo, 'flip-e');
    for (const s of kept.scripts) expect(await stateOf(kept.slug, s), s).toEqual(['signed-only', 'signed-only']);
    const typoed = await report(typo);
    expect(typoed.first.downChannel).toEqual({ asked: 'signed-only', admitted: true, give: 'signed-only', held: [] });
    expect(typoed.fleetWide((p) => p.blockers.signedOnly).map((b) => b.reason)).not.toContainEqual(expect.stringContaining('WIRE_CUTOVER_WINDOW_HOURS'));
    // Flipped while its record said it keeps nonces, then pushed on a bundle that only names the store, as an
    // auth server's does: the upload reads the new bundle, so the script is back in dual, and says so.
    const wasFlipped = late.scripts[0]!;
    expect((await recordOf(late.slug, wasFlipped)).record.nonceStore).toBe(1);
    await late.release("export default {}; /** Kept by `claimWireNonceLocal`. */ const NAMES = ['_substrat_wire_nonces'];");
    expect(await stateOf(late.slug, wasFlipped)).toEqual(['dual', 'dual']);
    expect((await recordOf(late.slug, wasFlipped)).record.nonceStore).toBeUndefined();
    // A bundle whose scope host keeps no nonces cannot serve it, and is given dual, by name.
    const bare = await vertical(app, 'flip-c', 'export default {}');
    for (const s of bare.scripts) expect(await stateOf(bare.slug, s), s).toEqual(['dual', 'dual']);
    // An idle app whose entry verifies version 1 only: no line holds it, and it would refuse every call
    // the signers send on version 2, so its bundle holds it, by name.
    const older = await vertical(app, 'flip-v1');
    for (const s of older.scripts) await rewrite(await recordOf(older.slug, s), { envelope: 1, mcpLineCaller: undefined });
    // Past the window, so its age holds nothing and the bundle is what is left.
    hoursPass(1);
    const flipped = await report(app);
    expect(flipped.first.downChannel).toEqual({ asked: 'signed-only', admitted: true, give: 'signed-only', held: [] });
    // Neither app has a line in the window: each is held for that too (Q2), beside what its bundle lacks.
    const quiet = 'no signed call accepted in the last 1 hour, so its counts say nothing about it';
    for (const s of bare.scripts) {
      expect(reasonsFor(flipped.signedOnly, s), s).toEqual([R.noNonceStore, quiet]);
      expect(reasonsFor(flipped.withdrawal, s), s).toEqual([R.noNonceStore, quiet, R.stillDual]);
    }
    for (const s of v.scripts) expect(reasonsFor(flipped.withdrawal, s), s).toEqual([]);
    // Asked without the counts: none is read, none reads as zero, and every gate is blocked on it,
    // though the admitted flip no longer judges them.
    const read = vi.spyOn(observability as Required<ObservabilityReader>, 'wireCounts');
    const uncounted = await report(app, { counts: false, keyDrop: { issuer: 'router', kid: kids.router[0], since: T0 } });
    expect(read).not.toHaveBeenCalled();
    expect(uncounted.first.counts).toEqual({ unread: R.countsNotAsked });
    for (const gate of ['signedOnly', 'credentialWithdrawal', 'keyDrop', 'version2', 'mcpLineCaller'] as const) {
      expect(uncounted.fleetWide((p) => p.blockers[gate]).filter((b) => b.reason === R.countsNotAsked), gate).toHaveLength(1);
    }
    read.mockRestore();
    expect(flipped.fleetWide((p) => p.blockers.credentialWithdrawal).map((b) => b.reason)).not.toContain(R.notSignedOnly);
    const pass = (await (await post(app, '/wire-auth/walk', { limit: 50 })).json()) as WireWalkPass;
    for (const s of bare.scripts) expect(pass.scripts.find((x) => x.deploymentRef === s)?.signedOnlyHeld, s).toEqual([WIRE_SIGNED_ONLY_SCRIPT_HOLDS.nonceStore, quiet]);
    for (const s of older.scripts) {
      expect(reasonsFor(flipped.signedOnly, s), s).toContain(R.versionOneOnly);
      expect(pass.scripts.find((x) => x.deploymentRef === s)?.signedOnlyHeld, s).toEqual([WIRE_SIGNED_ONLY_SCRIPT_HOLDS.versionOne]);
    }
    // The way back is a walk asking for dual, on the same settings, with no deploy. Nothing holds it,
    // here every hold at once: a window that does not parse, a list with no standby, counts unread.
    // And the environment's gate shut: the way back never needs it.
    const worst = appWith({ ...fleet(keys.router.slice(0, 1)), downChannel: undefined, cutoverWindowHours: '24h' });
    const ownBefore = await Promise.all(v.scripts.map(async (s) => (await recordOf(v.slug, s)).record.perDeployment));
    expect(ownBefore.filter(Boolean).length).toBeGreaterThan(0);
    // A dry run writes nothing, not even its record.
    const dryBack = (await (await post(worst, '/wire-auth/walk', { limit: 50, downChannel: 'dual' })).json()) as WireWalkPass & { revert?: unknown };
    expect(dryBack.downChannel).toEqual({ asked: 'dual', admitted: false, give: 'dual', held: [], revert: true });
    expect(await host.admin.wireDownChannel!(person)).toMatchObject({ downChannel: 'signed-only' });
    // Its record comes before any script is touched: the first settings write already sees dual.
    const seen: unknown[] = [];
    const write = settingsApi.write.bind(settingsApi);
    vi.spyOn(settingsApi, 'write').mockImplementation(async (script, body) => {
      seen.push((await host.admin.wireDownChannel!(person))?.downChannel);
      return write(script, body);
    });
    const first = await post(worst, '/wire-auth/walk', { apply: true, limit: 1, downChannel: 'dual' });
    expect(first.status, await first.clone().text()).toBe(200);
    const firstPass = (await first.json()) as WireWalkPass & { revert: { returned: number; failed: number; done: boolean } };
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['dual']));
    // It says how far it got, and where the next pass starts.
    expect(firstPass.revert).toEqual({ returned: 1, failed: 0, done: false });
    expect(firstPass.next).not.toBeNull();
    // Part way through, an upload already gives dual.
    const after = await vertical(app, 'flip-d');
    for (const s of after.scripts) expect(await stateOf(after.slug, s), s).toEqual(['dual', 'dual']);
    // The rest of the fleet, pass by pass, from where it stopped.
    await walkAll(worst, { apply: true, downChannel: 'dual', cursor: firstPass.next });
    expect(await lastRow()).toMatchObject({ downChannel: 'dual' });
    for (const [slug, s] of [...v.scripts.map((s) => [v.slug, s] as const), ...late.scripts.map((s) => [late.slug, s] as const)]) {
      expect(await stateOf(slug, s), s).toEqual(['dual', 'dual']);
    }
    // Each keeps the values of its own it held: the way back changes the state, never the credentials.
    expect(await Promise.all(v.scripts.map(async (s) => (await recordOf(v.slug, s)).record.perDeployment))).toEqual(ownBefore);
    // A walk asking nothing afterwards keeps dual, on clean counts: only an ask moves forward again.
    vi.restoreAllMocks();
    rows = v.scripts.map((s) => line(s, null, 'signed-accepted', 'valid', 3));
    await walkAll(app, { apply: true });
    for (const s of v.scripts) expect(await stateOf(v.slug, s), s).toEqual(['dual', 'dual']);
  });

  it('the way back is not refused by settings the control plane refuses: it records dual first and writes no script', async () => {
    const v = await vertical(appWith(fleet()), 'back-refused');
    const refused = appWith({ routerKeys: 'not a key', platformKeys: fleet().platformKeys });
    // Asking nothing, or asking forward, the pass is refused before it walks anything, as before.
    expect((await post(refused, '/wire-auth/walk', { apply: true, limit: 50, downChannel: 'signed-only' })).status).toBe(409);
    const before = await Promise.all(v.scripts.map((s) => recordOf(v.slug, s)));
    const res = await post(refused, '/wire-auth/walk', { apply: true, limit: 50, downChannel: 'dual' });
    expect(res.status, await res.clone().text()).toBe(200);
    const pass = (await res.json()) as WireWalkPass & { revert: { returned: number; failed: number; done: boolean } };
    expect(await host.admin.wireDownChannel!(person)).toMatchObject({ downChannel: 'dual' });
    for (const s of v.scripts) expect(pass.scripts.find((x) => x.deploymentRef === s), s).toMatchObject({ action: 'failed', reason: 'settings-refused' });
    expect(pass.revert).toMatchObject({ returned: 0, failed: v.scripts.length });
    // Nothing was written to any script or its record.
    expect(await Promise.all(v.scripts.map((s) => recordOf(v.slug, s)))).toEqual(before);
  });

  it('an app with a schedule slower than the window is held by name, and goes over a window that holds a run of it', async () => {
    let rows: WireCountRow[] = [];
    const observability = {
      wireCounts: async ({ since, until }: { since: string; until: string }) => ({ since, until, rows, sampled: false, complete: true }),
    } as unknown as ObservabilityReader;
    const over = (hours: string) => appWith({ ...fleet(), cutoverWindowHours: hours }, observability);
    const v = await vertical(over('2'), 'flip-slow', undefined, 180);
    rows = await signedLinesOf(v);
    hoursPass(3);
    const held = async (hours: string) => ((await (await post(over(hours), '/wire-auth/walk', { limit: 50, downChannel: 'signed-only' })).json()) as WireWalkPass).scripts.map((s) => s.signedOnlyHeld);
    expect(await held('2')).toEqual(v.scripts.map(() => [WIRE_SCRIPT_WINDOW_HOLDS.schedule]));
    expect(await held('3')).toEqual(v.scripts.map(() => undefined));
  });

  it('a version is as old on a script as the serve that put it there, however long ago it was pushed or promoted', async () => {
    const app = appWith(fleet());
    const v = await vertical(app, 'flip-served');
    const [servingRef, servedRef] = v.scripts as [string, string];
    const versionId = (await recordOf(v.slug, servingRef)).versionId!;
    const environment = { tenantId: tenants.at(-1)!, vertical: v.slug, name: 'staging' };
    await bindTo(environment.tenantId, v.slug, versionId, 'staging');
    await host.admin.defineEnvironment(person, environment);
    const own = { vertical: v.slug, versionId, kind: 'serving' } as const;
    const all = [{ ...own, deploymentRef: servingRef }, { ...own, deploymentRef: `${servingRef}_e1`, tenantId: environment.tenantId }, { ...own, deploymentRef: servedRef, kind: 'version' as const }];
    const held = async () => {
      const windowOf = wireScriptWindow(host.admin, person, { since: new Date(Date.now() - 2 * 3_600_000).toISOString() }, 2);
      return Promise.all(all.map((script) => windowOf(script)));
    };
    // Ten hours on, the version is served again into both: no promote, and a push long past.
    hoursPass(10);
    const state = { versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' };
    await host.admin.setEnvironmentServing(person, environment, { ...state, ref: `${servingRef}_e1` }, null);
    await host.admin.setVerticalServing(person, v.slug, { ...state, ref: servingRef });
    hoursPass(1);
    expect(await held()).toEqual([[WIRE_SCRIPT_WINDOW_HOLDS.young], [WIRE_SCRIPT_WINDOW_HOLDS.young], []]);
    hoursPass(1);
    expect(await held()).toEqual([[], [], []]);
    // A stored manifest that does not parse holds its scripts by name, and fails no page.
    vi.spyOn(host.admin, 'versionManifest').mockResolvedValue('{');
    expect(await held()).toEqual(all.map(() => [WIRE_SCRIPT_WINDOW_HOLDS.manifest]));
  });

  it('the walk and the report read the window’s counts once within five minutes, through the isolate’s cache', async () => {
    let at = 0;
    const read = { fleet: 0, traffic: 0 };
    const observability = {
      wireCounts: async ({ since, until }: { since: string; until: string }) => (read.fleet++, {
        since,
        until,
        rows: [{ deploymentRef: signedBy.ref, versionId: 'any', outcome: 'signed-accepted', reason: null, fault: null, legacy: 'valid', count: 9 }],
        sampled: false,
        complete: true,
      }),
      wireDeploymentCounts: async ({ since, until }: { since: string; until: string }) => (read.traffic++, { since, until, rows: [], sampled: false, complete: true }),
      wireFaults: async () => ({ points: [], sampled: false, complete: true }),
    } as unknown as ObservabilityReader;
    const app = appWith({ ...fleet(), cutoverWindowHours: '2' }, observability, wireCountsCache({ now: () => at }));
    await vertical(app, 'flip-cached');
    read.fleet = read.traffic = 0;
    const pass = async () => {
      expect((await post(app, '/wire-auth/walk', { limit: 50, downChannel: 'signed-only' })).status).toBe(200);
      const res = await post(app, '/wire-auth/readiness', { limit: 50 });
      expect(res.status).toBe(200);
      // The faults are read up to where the counts end, kept counts included: one window, not two.
      const { counts, faults } = (await res.json()) as { counts: { since: string; until: string }; faults: { since: string; until: string } };
      expect([faults.since, faults.until]).toEqual([counts.since, counts.until]);
    };
    await pass();
    // The window's two hours, read once; the page's scripts, once.
    expect(read).toEqual({ fleet: 2, traffic: 1 });
    at = WIRE_COUNTS_TTL_MS - 1;
    await pass();
    expect(read).toEqual({ fleet: 2, traffic: 1 });
    at = WIRE_COUNTS_TTL_MS;
    await pass();
    expect(read).toEqual({ fleet: 4, traffic: 2 });
  });

  it('kept counts judge a version by the window they were read over: one served after it began is young until they are read again', async () => {
    const observability = {
      wireCounts: async ({ since, until }: { since: string; until: string }) => ({
        since,
        until,
        rows: [{ deploymentRef: signedBy.ref, versionId: 'any', outcome: 'signed-accepted', reason: null, fault: null, legacy: 'valid', count: 9 }],
        sampled: false,
        complete: true,
      }),
    } as unknown as ObservabilityReader;
    const app = appWith({ ...fleet(), cutoverWindowHours: '2' }, observability, wireCountsCache({ now: () => Date.now() }));
    const v = await vertical(app, 'flip-edge');
    const young = async () => {
      const walked = (await (await post(app, '/wire-auth/walk', { limit: 50, downChannel: 'signed-only' })).json()) as WireWalkPass;
      const { signedOnly } = await report(app);
      return v.scripts.map((ref) => [
        walked.scripts.find((s) => s.deploymentRef === ref)?.signedOnlyHeld?.includes(WIRE_SCRIPT_WINDOW_HOLDS.young) ?? false,
        reasonsFor(signedOnly, ref).includes(WIRE_SCRIPT_WINDOW_HOLDS.young),
      ]);
    };
    const [held, clear] = [v.scripts.map(() => [true, true]), v.scripts.map(() => [false, false])];
    // Two minutes short of the window, the counts are read and kept. Three minutes on, the version is two
    // hours old, and the kept counts still hold only its first hours: young, to the walk and the report.
    hoursPass(118 / 60);
    expect(await young()).toEqual(held);
    hoursPass(3 / 60);
    expect(await young()).toEqual(held);
    hoursPass(WIRE_COUNTS_TTL_MS / 3_600_000);
    expect(await young()).toEqual(clear);
  });

  it('the flip is held by the settings: no list, a list with no standby key, or a window it cannot read', async () => {
    const windows: number[] = [];
    let rows: WireCountRow[] = [];
    const observability = {
      wireCounts: async ({ since, until }: { since: string; until: string }) => (windows.push(Date.parse(until) - Date.parse(since)), { since, until, rows, sampled: false, complete: true }),
    } as unknown as ObservabilityReader;
    const v = await vertical(appWith(fleet()), 'flip-settings');
    rows = await signedLinesOf(v);
    const held = async (settings: WireUploadSettings) => {
      await walkAll(appWith(settings, observability), { apply: true, downChannel: 'signed-only' });
      for (const s of v.scripts) expect((await recordOf(v.slug, s)).record.state, s).not.toBe('signed-only');
      return ((await host.admin.auditLog(person, { action: 'walkWireAuth', order: 'desc', limit: 1 }))[0]?.after as { downChannelHeld?: string[] }).downChannelHeld;
    };
    expect(await held(fleet(keys.router.slice(0, 1)))).toEqual([F.noRouterStandby]);
    // No list at all holds the flip.
    expect(await held({ downChannel: 'signed-only' })).toEqual([F.listsUnloaded]);
    // The environment's gate holds the forward move alone, and says so.
    expect(await held({ ...fleet(), downChannel: undefined })).toEqual([F.forwardGate]);
    // A window it cannot read holds the flip, and the counts are read over the week meanwhile.
    windows.length = 0;
    expect(await held({ ...fleet(), cutoverWindowHours: '1h' })).toEqual(['WIRE_CUTOVER_WINDOW_HOURS is a whole number of hours from 1 to 168']);
    expect(windows.reduce((sum, w) => sum + w, 0) % (168 * 3_600_000)).toBe(0);
    // Its twin: the same settings fleet-wide flip it, judged over the hour the setting names.
    windows.length = 0;
    hoursPass(1);
    await walkAll(appWith({ ...fleet(), cutoverWindowHours: '1' }, observability), { apply: true, downChannel: 'signed-only' });
    expect(new Set(windows)).toEqual(new Set([3_600_000]));
    for (const s of v.scripts) expect((await recordOf(v.slug, s)).record.state, s).toBe('signed-only');
  });

  it('names a script the router dispatched to whose entry wrote no wire line, from the page’s own per-deployment counts; unread or partial counts hold signed-only', async () => {
    let answer: (refs: readonly string[]) => { rows: { deploymentRef: string; routed: number; judged: number }[]; complete?: boolean; sampled?: boolean } = () => ({ rows: [] });
    const asked: string[][] = [];
    const observability = {
      wireDeploymentCounts: async ({ since, until, deploymentRefs }: { since: string; until: string; deploymentRefs: readonly string[] }) => {
        asked.push([...deploymentRefs]);
        const { rows, complete = true, sampled = false } = answer(deploymentRefs);
        return { since, until, rows, sampled, complete };
      },
    } as unknown as ObservabilityReader;
    const app = appWith(fleet(), observability);
    const v = await vertical(app, 'ready-traffic');
    await confirmWalk(app);
    const [serving, served, preview] = v.scripts as [string, string, string];
    const counts: Record<string, [routed: number, judged: number]> = { [serving]: [12, 12], [served]: [5, 0] };
    answer = (refs) => ({ rows: refs.flatMap((ref) => (counts[ref] ? [{ deploymentRef: ref, routed: counts[ref]![0], judged: counts[ref]![1] }] : [])) });
    const r = await report(app);
    // Asked once per page, for that page's scripts alone.
    expect(asked).toEqual([[serving, served], [preview]]);
    expect(r.first.traffic).toEqual({ since: expect.any(String), until: expect.any(String), sampled: false, complete: true });
    expect(r.scripts.map((s) => [s.deploymentRef, s.traffic])).toEqual([
      [serving, { routed: 12, judged: 12 }],
      [served, { routed: 5, judged: 0 }],
      [preview, { routed: 0, judged: 0 }],
    ]);
    const unjudged = `${R.unjudged} (5 routed in the last ${WIRE_CUTOVER_WINDOW_DAYS} days)`;
    expect([reasonsFor(r.signedOnly, serving), reasonsFor(r.signedOnly, served), reasonsFor(r.signedOnly, preview)]).toEqual([[], [unjudged], []]);
    expect(reasonsFor(r.withdrawal, served)).toEqual([unjudged]);
    // Nothing fleet-wide but the cutover counts this reader does not read.
    expect(r.pages.flatMap((p) => p.blockers.signedOnly.filter((b) => b.kind === 'counters').map((b) => b.reason))).toEqual([F.noReader, F.noReader]);
    expectNothingSecret(r.pages);
    // A script that verifies nothing writes no line by design: it is not asked about.
    await rewrite(await recordOf(v.slug, served), { envelope: null, entrySkipped: 'it writes its own invocation line', streamMarker: undefined, nonceStore: undefined, mcpLineCaller: undefined });
    asked.length = 0;
    const unwrapped = await report(app);
    expect(asked).toEqual([[serving], [preview]]);
    expect(reasonsFor(unwrapped.signedOnly, served)).toEqual([R.noEntry]);
    // Counts estimated from sampled lines can miss an entry's few lines: shown, held, and nobody named.
    answer = (refs) => ({ rows: refs.map((ref) => ({ deploymentRef: ref, routed: 40, judged: 0 })), sampled: true });
    const sampled = await report(app);
    expect(sampled.first.traffic).toMatchObject({ sampled: true, complete: true });
    expect(sampled.scripts.find((s) => s.deploymentRef === serving)?.traffic).toEqual({ routed: 40, judged: 0 });
    expect(sampled.first.blockers.signedOnly.map((b) => b.reason)).toContain(R.trafficSampled);
    expect(sampled.signedOnly.map((b) => b.reason)).not.toContainEqual(expect.stringContaining(R.unjudged));
    // Counts that do not hold the whole page, or that cannot be read, hold signed-only and name nobody.
    answer = () => ({ rows: [], complete: false });
    const partial = await report(app);
    expect(partial.first.traffic).toMatchObject({ complete: false });
    expect(partial.first.blockers.signedOnly.map((b) => b.reason)).toContain(R.trafficIncomplete);
    expect(partial.scripts.every((s) => s.traffic === undefined)).toBe(true);
    answer = () => {
      throw new Error('the log store answered 504: upstream detail');
    };
    const unread = await report(app);
    expect(unread.first.traffic).toEqual({ unread: R.trafficUnread });
    expect(unread.first.blockers.signedOnly.map((b) => b.reason)).toContain(R.trafficUnread);
    expect(JSON.stringify(unread.pages)).not.toContain('upstream detail');
  });

  it('W3: names the up-calls that arrived on the shared credential beside each script’s text, from the page’s own counts; unattributed, sampled or unread counts hold the withdrawal', async () => {
    let answer: (refs: readonly string[]) => { rows: { deploymentRef: string; path: string; count: number; ownValue?: true; proof?: true }[]; unattributed?: number; sampled?: boolean } = () => ({ rows: [] });
    const asked: string[][] = [];
    const observability = {
      wireUpCallCounts: async ({ since, until, deploymentRefs }: { since: string; until: string; deploymentRefs: readonly string[] }) => {
        asked.push([...deploymentRefs]);
        const { rows, unattributed = 0, sampled = false } = answer(deploymentRefs);
        return { since, until, rows, unattributed, unattributedOnProof: 1, sampled, complete: true };
      },
    } as unknown as ObservabilityReader;
    const app = appWith(fleet(), observability);
    const v = await vertical(app, 'ready-up-calls');
    await confirmWalk(app);
    const [serving, served, preview] = v.scripts as [string, string, string];
    // The serving script's text names two families; only one of them arrives. The preview's names none.
    await rewrite(await recordOf(v.slug, serving), { upCalls: ['drain-prompt', 'consent'] });
    // The others stand for uploads before the withdrawal too, on the shared values.
    for (const ref of [served, preview]) await rewrite(await recordOf(v.slug, ref), {});
    const counts: Record<string, { path: string; count: number; ownValue?: true; proof?: true }[]> = {
      [serving]: [{ path: '/internal/drain-scope', count: 3 }],
      // On the script's own value, and on the gateway's proof: shown, and no blocker of the shared credential's withdrawal.
      [served]: [{ path: '/internal/email/send', count: 2, ownValue: true }, { path: '/internal/connections/bindings', count: 5, proof: true }],
      [preview]: [{ path: '/internal/connections/connect-url', count: 1 }, { path: '/internal/connections/connect-links', count: 1 }, { path: '/internal/unlisted', count: 1 }],
    };
    answer = (refs) => ({ rows: refs.flatMap((ref) => (counts[ref] ?? []).map((c) => ({ deploymentRef: ref, ...c }))), unattributed: 4 });
    const r = await report(app);
    // Asked once per page, for that page's scripts alone.
    expect(asked).toEqual([[serving, served], [preview]]);
    expect(r.first.upCallCounts).toEqual({ since: expect.any(String), until: expect.any(String), unattributed: 4, unattributedOnProof: 1, sampled: false, complete: true });
    expect(r.scripts.map((s) => [s.deploymentRef, s.upCallsArrived, s.upCallsOnOwnValue, s.upCallsOnProof])).toEqual([
      [serving, { 'drain-prompt': 3 }, {}, {}],
      [served, {}, { 'email-relay': 2 }, { 'synchronous-read': 5 }],
      [preview, { consent: 2, '/internal/unlisted': 1 }, {}, {}],
    ]);
    const week = `in the last ${WIRE_CUTOVER_WINDOW_DAYS} days`;
    expect([reasonsFor(r.withdrawal, serving), reasonsFor(r.withdrawal, served), reasonsFor(r.withdrawal, preview)]).toEqual([
      [`${R.upCalls} (drain-prompt, consent); arrived ${week}: drain-prompt 3; named, not called: consent`],
      [],
      [`${R.upCallsArrived} (${week}: consent 2, /internal/unlisted 1)`],
    ]);
    expect(r.fleetWide((p) => p.blockers.credentialWithdrawal).map((b) => b.reason)).toContain(`${R.upCallsUnattributed} (4 ${week})`);
    // The up-call counts block the withdrawal only: signed-only does not read them.
    expect(r.signedOnly.map((b) => b.reason)).toEqual([]);
    expectNothingSecret(r.pages);
    // Sampled counts can miss a call and read it as none: held, and nobody named on them.
    answer = (refs) => ({ rows: refs.map((ref) => ({ deploymentRef: ref, path: '/internal/drain-scope', count: 9 })), sampled: true });
    const sampled = await report(app);
    expect(sampled.first.blockers.credentialWithdrawal.map((b) => b.reason)).toContain(R.upCallsSampled);
    expect(sampled.scripts.every((s) => s.upCallsArrived === undefined)).toBe(true);
    expect(reasonsFor(sampled.withdrawal, serving)).toEqual([`${R.upCalls} (drain-prompt, consent)`]);
    expect(reasonsFor(sampled.withdrawal, preview)).toEqual([]);
    answer = () => {
      throw new Error('the log store answered 504: upstream detail');
    };
    const unread = await report(app);
    expect(unread.first.upCallCounts).toEqual({ unread: R.upCallsUnread });
    expect(unread.first.blockers.credentialWithdrawal.map((b) => b.reason)).toContain(R.upCallsUnread);
    expect(JSON.stringify(unread.pages)).not.toContain('upstream detail');
  });

  it('the first page shows what the relay caller requirement covers, and the unproven relay calls per route and app of its own scripts', async () => {
    const window: string[] = [];
    let shape = { sampled: false, complete: true };
    let own: string[] = [];
    const observability = {
      relayUnprovenCounts: async ({ since, until }: { since: string; until: string }) => {
        window.push(since, until);
        return {
          since,
          until,
          ...shape,
          rows: [
            { path: '/internal/email/send', vertical: 'app-b', deploymentRef: own[1], count: 1 },
            { path: '/internal/email/send', vertical: 'app-a', deploymentRef: own[0], count: 2 },
            { path: '/internal/email/send', vertical: null, deploymentRef: null, count: 1 },
            { path: '/internal/drain-scope', vertical: null, deploymentRef: null, count: 5 },
            // Another fleet's script, in the same account's log: counted apart, never under a route.
            { path: '/internal/email/send', vertical: 'app-a', deploymentRef: 'not-this-fleet', count: 7 },
          ],
        };
      },
    } as unknown as ObservabilityReader;
    const relayCaller = { setting: { all: false, routes: ['/internal/email/send'], unknown: 1 }, covers: (path: string) => path === '/internal/email/send' };
    const app = appWith(fleet(), observability, undefined, { relayCaller });
    own = (await vertical(app, 'ready-relay-caller')).scripts as string[];
    const r = await report(app);
    expect(r.first.relayCaller).toEqual({
      setting: { all: false, routes: ['/internal/email/send'], unknown: 1 },
      unproven: {
        since: window[0],
        until: window[1],
        sampled: false,
        complete: true,
        notes: [R.relayUnprovenSpelling],
        notThisFleet: 7,
        routes: [
          { path: '/internal/drain-scope', required: false, count: 5, apps: {}, unattributed: 5 },
          { path: '/internal/email/send', required: true, count: 4, apps: { 'app-a': 2, 'app-b': 1 }, unattributed: 1 },
        ],
      },
    });
    // The first page alone; a later page is the fleet's next scripts, not the setting again.
    expect(r.pages.length).toBeGreaterThan(1);
    expect(r.pages.slice(1).every((p) => p.relayCaller === undefined)).toBe(true);
    // Sampled or incomplete counts say so in words, beside the flags.
    shape = { sampled: true, complete: false };
    const partial = await report(appWith(fleet(), observability, undefined, { relayCaller }));
    const partialCounts = partial.first.relayCaller?.unproven;
    expect(partialCounts && 'notes' in partialCounts ? partialCounts.notes : null).toEqual([R.relayUnprovenSampled, R.relayUnprovenIncomplete, R.relayUnprovenSpelling]);
    // A plane that says nothing of its setting, and reads no counts: both shown as unread, the report still answers.
    const bare = await report(appWith(fleet()));
    expect(bare.first.relayCaller).toEqual({ setting: { unread: R.relayCallerSettingUnread }, unproven: { unread: R.relayUnprovenNoReader } });
  });

  it('K-78: asked for the bindings, says per script whether signals for reads are bound, by name, one settings read per script of the page', async () => {
    const app = appWith(fleet());
    const v = await vertical(app, 'ready-signals');
    const [bound, unbound, unread] = v.scripts as [string, string, string];
    // The uploader binds signals on every app, so each script starts bound: set the two cases the report must tell apart.
    const without = (name: string) => (scripts.get(name) ?? []).filter((b) => b.name !== 'SUBSTRAT_READ_SIGNALS');
    scripts.set(bound, [...without(bound), { type: 'plain_text', name: 'SUBSTRAT_READ_SIGNALS', text: 'on' } as ScriptBinding]);
    // The same name as another type is not the binding the uploader gives.
    scripts.set(unbound, [...without(unbound), { type: 'secret_text', name: 'SUBSTRAT_READ_SIGNALS' } as ScriptBinding]);
    const read = settingsApi.read.bind(settingsApi);
    vi.spyOn(settingsApi, 'read').mockImplementation(async (script) => {
      if (script === unread) throw new Error('the settings could not be read (503)');
      return read(script);
    });
    // Unasked: no settings read, and nothing said about signals.
    const before = settingsCalls;
    const plain = await report(app);
    expect(settingsCalls).toBe(before);
    expect(plain.pages.map((p) => p.readSignals)).toEqual(plain.pages.map(() => undefined));
    expect(plain.scripts.map((s) => s.readSignalsBound)).toEqual([undefined, undefined, undefined]);

    const r = await report(app, { bindings: true });
    expect(Object.fromEntries(r.scripts.map((s) => [s.deploymentRef, s.readSignalsBound ?? 'unknown']))).toEqual({ [bound]: true, [unbound]: false, [unread]: 'unknown' });
    // One read per script of each page, so at most its limit, and none of a script's values in the answer.
    expect(r.pages.map((p) => p.readSignals!.reads)).toEqual(r.pages.map((p) => p.scripts.length));
    expect(settingsCalls - before).toBe(2);
    const sum = r.pages.reduce((a, p) => ({ bound: a.bound + p.readSignals!.bound, unbound: a.unbound + p.readSignals!.unbound, unknown: a.unknown + p.readSignals!.unknown }), { bound: 0, unbound: 0, unknown: 0 });
    expect(sum).toEqual({ bound: 1, unbound: 1, unknown: 1 });
    expect(r.scripts.find((s) => s.deploymentRef === unread)!.readSignalsUnread).toBe(R.settingsUnread);
    // Left out before any flip, the counts are still named as a blocker once, not once more as unread.
    const uncounted = await report(app, { counts: false });
    expect(uncounted.first.blockers.signedOnly.filter((b) => b.reason === R.countsNotAsked)).toHaveLength(1);
    expect(JSON.stringify(r.pages)).not.toContain('"text"');
    expectNothingSecret(r.pages);

    // Asked of a control plane that reads no script settings: 501, never a page that reads as unbound.
    const bare = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), humanStaffActor: async (q) => (q.headers.get(DEV_ACTOR_HEADER) === person ? person : null), wireUpload: fleet() });
    const refused = await post(bare, '/wire-auth/readiness', { bindings: true });
    expect(refused.status).toBe(501);
    expect(await refused.text()).toContain('reads no script settings');
    expect((await post(app, '/wire-auth/readiness', { faults: {}, bindings: true })).status).toBe(422);
    expect((await post(app, '/wire-auth/readiness', { faults: {}, counts: false })).status).toBe(422);
  });

  it('reads a page’s settings several at once, never more than the bound, and answers in walk order', async () => {
    expect(WIRE_READINESS_BOUNDS).toEqual({ reads: 5, readMs: 10_000, pageMs: 50_000 });
    const app = appWith(fleet(), undefined, undefined, { wireReadinessBounds: { reads: 2 } });
    const v = await vertical(app, 'ready-wide');
    const order = (await report(app, { limit: 50 })).scripts.map((s) => s.deploymentRef);
    expect(order).toHaveLength(v.scripts.length);
    scripts.set(order[0]!, (scripts.get(order[0]!) ?? []).filter((b) => b.name !== 'SUBSTRAT_READ_SIGNALS'));
    const read = settingsApi.read.bind(settingsApi);
    let inFlight = 0;
    let most = 0;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(settingsApi, 'read').mockImplementation(async (script) => {
      most = Math.max(most, ++inFlight);
      // The first script's read answers only once the third's has started, so two are in flight on any
      // machine and the answer is still in walk order. The second's lingers, so that a third started
      // beside both would be counted; a slow machine can only miss that, never fail on it.
      if (script === order[2]) release();
      if (script === order[0]) await held;
      if (script === order[1]) await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight--;
      return read(script);
    });
    const r = await report(app, { limit: 50, bindings: true });
    expect(most).toBe(2);
    expect(r.scripts.map((s) => [s.deploymentRef, s.readSignalsBound])).toEqual(order.map((ref, i) => [ref, i > 0]));
  });

  it('lists a script whose settings do not answer in time as unknown, with why, and the page still answers', async () => {
    const app = appWith(fleet(), undefined, undefined, { wireReadinessBounds: { readMs: 20 } });
    const v = await vertical(app, 'ready-slow');
    const slow = v.scripts[1]!;
    const read = settingsApi.read.bind(settingsApi);
    let aborted = false;
    vi.spyOn(settingsApi, 'read').mockImplementation((script, signal) => {
      if (script !== slow) return read(script);
      signal!.addEventListener('abort', () => (aborted = true));
      return new Promise<never>(() => {});
    });
    const r = await report(app, { limit: 50, bindings: true });
    expect(r.scripts.find((s) => s.deploymentRef === slow)).toMatchObject({ readSignalsUnread: R.settingsSlow });
    expect(r.scripts.find((s) => s.deploymentRef === slow)!.readSignalsBound).toBeUndefined();
    expect(r.first.readSignals).toEqual({ bound: 2, unbound: 0, unknown: 1, reads: 3 });
    expect(aborted).toBe(true);
  });

  it('ends a page past its time with a next page, and the pages still cover the fleet once, in order', async () => {
    const app = appWith(fleet());
    await vertical(app, 'ready-long');
    const whole = await report(app, { limit: 50, bindings: true });
    const short = await report(appWith(fleet(), undefined, undefined, { wireReadinessBounds: { reads: 1, pageMs: 0 } }), { limit: 50, bindings: true });
    expect(short.pages.map((p) => p.scripts.length)).toEqual([1, 1, 1]);
    expect(short.scripts).toEqual(whole.scripts);
    // Past its time, a page still takes as many scripts as it reads at once.
    const floor = await report(appWith(fleet(), undefined, undefined, { wireReadinessBounds: { reads: 2, pageMs: 0 } }), { limit: 50 });
    expect(floor.pages.map((p) => p.scripts.length)).toEqual([2, 1]);
  });

  it('counts a page’s time from when the request began, the counts read included', async () => {
    await vertical(appWith(fleet()), 'ready-late');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    const observability = {
      // The counts read takes two minutes of the page's time.
      wireCounts: async ({ since, until }: { since: string; until: string }) => {
        vi.setSystemTime(Date.now() + 120_000);
        return { since, until, rows: [], sampled: false, complete: true };
      },
    } as unknown as ObservabilityReader;
    const app = appWith({ ...fleet(), cutoverWindowHours: '1' }, observability, undefined, { wireReadinessBounds: { reads: 1, pageMs: 60_000 } });
    const res = await post(app, '/wire-auth/readiness', { limit: 50 });
    expect(((await res.json()) as WireReadinessReport).scripts).toHaveLength(1);
  });

  it('answers 501 on a host that keeps no capability records', async () => {
    const admin = { ...host.admin, listWireAuth: undefined };
    const bare = new Proxy(host, { get: (target, key) => (key === 'admin' ? admin : Reflect.get(target, key, target)) });
    const app = createControlPlaneApi({
      host: bare,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
      wireUpload: fleet(),
    });
    const res = await post(app, '/wire-auth/readiness', {});
    expect(res.status).toBe(501);
    expect(await res.text()).toContain('this control plane does not keep capability records');
    // Its twin: the same request on the host that keeps them.
    expect((await post(appWith(fleet()), '/wire-auth/readiness', {})).status).toBe(200);
  });

  it('is bounded and resumable: a limit out of range is refused, not clamped; a cursor it did not answer is refused; pages cover the fleet once', async () => {
    const app = appWith(fleet());
    const a = await vertical(app, 'ready-page-a');
    const b = await vertical(app, 'ready-page-b');
    for (const limit of [0, 51, 1.5, '10']) {
      const res = await post(app, '/wire-auth/readiness', { limit });
      expect(res.status, String(limit)).toBe(400);
    }
    expect((await post(app, '/wire-auth/readiness', { limit: 50 })).status).toBe(200);
    expect((await post(app, '/wire-auth/readiness', { cursor: 'no-bar' })).status).toBe(422);
    expect((await post(app, '/wire-auth/readiness', { extra: true })).status).toBe(400);
    const one = await report(app, { limit: 1 });
    expect(one.pages.map((p) => p.scripts.length)).toEqual(one.pages.map(() => 1));
    expect(one.scripts.map((s) => s.deploymentRef).sort()).toEqual([...a.scripts, ...b.scripts].sort());
    expect(one.pages.at(-1)!.next).toBeNull();
    // What is fleet-wide rides every page: here, the counts no reader gave.
    for (const p of one.pages) expect(p.blockers.signedOnly.filter((x) => x.kind === 'counters').map((x) => x.reason)).toEqual([F.noReader, R.trafficNoReader]);
  });

  it('a key drop’s since is refused missing, unreadable or in the future, with its fixed sentence; staff only, never a service token', async () => {
    const app = appWith(fleet());
    await vertical(app, 'ready-since');
    for (const [since, sentence] of [
      [undefined, 'a key drop names since: when the control plane’s list stopped naming the key'],
      ['soon', 'since is an ISO 8601 instant'],
      [new Date(Date.now() + 3_600_000).toISOString(), 'since is not in the future'],
    ] as const) {
      const res = await post(app, '/wire-auth/readiness', { keyDrop: { issuer: 'router', kid: kids.router[0], ...(since !== undefined ? { since } : {}) } });
      expect(res.status).toBe(422);
      expect(await res.text()).toContain(sentence);
    }
    expect((await post(app, '/wire-auth/readiness', { keyDrop: { issuer: 'both', kid: 'k', since: T0 } })).status).toBe(400);
    // Not a person: refused.
    const service = await post(app, '/wire-auth/readiness', {}, { [DEV_ACTOR_HEADER]: platformActorId.parse(ulid()) });
    expect(service.status).toBe(403);
    // No key drop asked: none answered.
    const plain = (await (await post(app, '/wire-auth/readiness', {})).json()) as WireReadinessReport;
    expect(plain.keyDrop).toBeUndefined();
    expect(plain.blockers.keyDrop).toBeUndefined();
  });
});
