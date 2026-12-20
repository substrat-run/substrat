import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import {
  platformActorId,
  principalId,
  scopeId,
  settingsRevision,
  STORE_DRIVER_PLATFORM_REPOSITORY,
  tenantId,
  type AdminLogEntry,
  type ScopeId,
  type StoreDriverRegistration,
} from '@substrat-run/contracts';
import {
  ControlPlaneClient,
  ControlPlaneError,
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  mintTenantToken,
  platformScopeStoresFor,
  SERVICE_TOKEN_HEADER,
  tenantTokenAuth,
  unreachablePlatformScopeStores,
  UNSAFE_devPlatformActorAuth,
  type PlatformScopeStores,
} from '../src/index.js';
import { platformOver, storeObject } from './helpers/store-fakes.js';

/**
 * A scope store's settings through the control plane (D-100): what the three routes refuse before
 * anything is signed, how each answer of the store reaches the caller, and the admin row every signed
 * write leaves. The driver here keeps documents as D-100 says a driver does; the dispatch counts what
 * reaches it, so "unsent" is asserted, not assumed.
 */
describe('a scope store’s settings routes (D-100)', () => {
  const SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  const impersonator = platformActorId.parse(ulid());
  const A = tenantId.parse(ulid());
  const B = tenantId.parse(ulid());
  const member = principalId.parse(ulid());
  const VERTICAL = 'docs';
  const BUILDER_HEADER = 'x-test-builder';
  const drivers: StoreDriverRegistration[] = [{ driver: 'graph', isolationBasis: { kind: 'writtenInRepo' }, dumpPageMaxBytes: 900_000 }];
  const MARKER = 'marker-3f9c-never-on-the-log';
  /** The namespaces the driver takes. */
  const TAKEN = ['cap', 'index'];
  /** A binding the manifest allows and the admin log does not keep: longer than 64 characters. */
  const LONG = `L${'_'.repeat(64)}`;

  let dir: string;
  let host: SqliteScopeHost;
  let s: ScopeId;
  let long: ScopeId;
  let asMember: Record<string, string>;
  let asImpersonating: Record<string, string>;
  let asOther: Record<string, string>;
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const asBuilder = { [BUILDER_HEADER]: '1' };

  /** The documents the driver keeps, by object and namespace, byte for byte. */
  const kept = new Map<string, string>();
  /** Every call that reached the store scripts. */
  const sent: { operation: string; objectName: string; input: Record<string, unknown> }[] = [];
  /** Answers one call instead of the driver: a `Response`, or a throw for a call lost on the way. */
  let answer: ((call: { operation: string; input: Record<string, unknown> }) => Response | 'throw' | undefined) | undefined;

  const storeError = (status: number, code: string, body?: unknown) => Response.json({ error: { code, status, ...(body === undefined ? {} : { body }) } });
  /** The driver: it takes `cap` and `index`, judged as D-100 orders it; a document must hold `"ok": true`. */
  const driverAnswer = async (objectName: string, operation: string, input: Record<string, unknown>): Promise<Response> => {
    const key = (namespace: string) => `${objectName} ${namespace}`;
    if (operation === 'substrat.read-settings') {
      if (!TAKEN.includes(input.namespace as string)) return storeError(404, 'settings_unknown');
      const document = kept.get(key(input.namespace as string)) ?? null;
      return Response.json({ result: { document, revision: document === null ? null : await settingsRevision(document), ...(document ? { status: 'indexing' } : {}) } });
    }
    if (operation === 'substrat.write-settings') {
      const { namespace, document, ifRevision } = input as { namespace: string; document: string | null; ifRevision: string | null };
      if (!TAKEN.includes(namespace)) return storeError(404, 'settings_unknown');
      const stored = kept.get(key(namespace)) ?? null;
      const current = stored === null ? null : await settingsRevision(stored);
      if (document === stored) return Response.json({ result: { revision: current, changed: false } });
      if (ifRevision !== current) return storeError(409, 'settings_conflict', { revision: current });
      if (document !== null && (JSON.parse(document) as { ok?: unknown }).ok !== true) {
        return storeError(422, 'settings_refused', { message: 'an index document says "ok": true' });
      }
      if (document === null) kept.delete(key(namespace));
      else kept.set(key(namespace), document);
      return Response.json({ result: { revision: document === null ? null : await settingsRevision(document), changed: true } });
    }
    return storeError(400, 'unknown_operation');
  };
  const dispatch = {
    async fetch(_script: string, request: Request): Promise<Response> {
      const { operation, input, objectName } = JSON.parse(await request.text()) as { operation: string; input: Record<string, unknown>; objectName: string };
      sent.push({ operation, objectName, input });
      const answered = answer?.({ operation, input });
      if (answered === 'throw') throw new TypeError('network connection lost');
      return answered ?? driverAnswer(objectName, operation, input);
    },
  };

  /** How many of the next admin-row writes fail, on a plane built over `flaky`. */
  let rowFailures = 0;
  const failingRows = (admin: HostAdmin): HostAdmin =>
    new Proxy(admin, {
      get(target, property) {
        if (property === 'recordStoreSettingsWrite') {
          return async (...args: Parameters<HostAdmin['recordStoreSettingsWrite']>) => {
            if (rowFailures > 0) {
              rowFailures -= 1;
              throw new Error('the directory is unavailable');
            }
            return target.recordStoreSettingsWrite(...args);
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  /** The host, whose admin, plain or attributed, fails the next `rowFailures` settings rows. */
  const flaky = (): SqliteScopeHost => {
    const over = <T extends object>(view: T): T =>
      new Proxy(view, {
        get(target, property) {
          if (property === 'admin') return failingRows((target as unknown as { admin: HostAdmin }).admin);
          if (property === 'attributed') {
            return (...args: Parameters<SqliteScopeHost['attributed']>) => over((target as unknown as SqliteScopeHost).attributed(...args));
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
    return over(host);
  };

  const appWith = (stores: PlatformScopeStores | undefined, over: SqliteScopeHost = host) =>
    createControlPlaneApi({
      host: over,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, service),
      tenantTokenSecret: SECRET,
      authenticateBuilder: (req: Request) =>
        req.headers.get(BUILDER_HEADER) ? { actor: platformActorId.parse(ulid()), tenantId: A, tenantSlug: 'acme' } : null,
      ...(stores ? { platformScopeStores: stores } : {}),
      storeDrivers: drivers,
    });
  let app: ReturnType<typeof createControlPlaneApi>;

  const path = (binding: string, namespace?: string, tenant = A, scope: string = s) =>
    `/tenants/${tenant}/scopes/${scope}/stores/${binding}/settings${namespace === undefined ? '' : `/${namespace}`}`;
  const list = (headers: Record<string, string>, binding = 'GRAPH', tenant = A) => app.request(path(binding, undefined, tenant), { headers });
  const read = (headers: Record<string, string>, namespace = 'index', binding = 'GRAPH', scope: string = s) => app.request(path(binding, namespace, A, scope), { headers });
  const write = (headers: Record<string, string>, body: unknown, namespace = 'index', binding = 'GRAPH', tenant = A, on = app, scope: string = s) =>
    on.request(path(binding, namespace, tenant, scope), {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  /** This scope's settings rows on the admin log, oldest first. */
  const rows = async (): Promise<AdminLogEntry[]> =>
    (await host.admin.auditLog(staff, { tenantId: A, action: 'setStoreSettings' })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const lastRow = async () => (await rows()).at(-1)!;
  const problem = async (res: Response) => (await res.json()) as Record<string, unknown>;
  /** Every ops-failure row, every tenant's and staff's own. */
  const opsFailures = () => host.admin.listOpsFailures(staff, { limit: 500 });

  /** A release of `driver`, stored, approved with `settings` as its fact (none when left out), and rolled out. */
  const running = async (driver: string, sha256: string, settings?: string[]) => {
    await host.admin.recordStoreDriverRelease(staff, { driver, sha256, sourceCommit: 'c'.repeat(40) });
    await host.admin.approveStoreDriverRelease(staff, {
      driver, sha256, reason: 'Reviewed the release bundle and migration',
      sourceReferences: [{ repository: STORE_DRIVER_PLATFORM_REPOSITORY, commit: 'c'.repeat(40) }],
      isolationReview: {
        separateScriptPerTenant: { met: false, evidence: 'One script per vertical today' },
        noOutboundAccess: { met: false, evidence: 'Network access is not isolated yet' },
        envelopeVerifiedOutsideDriver: { met: true, evidence: 'Verifier is outside the bundle' },
        envelopeChecked: { checked: true, evidence: 'Read the envelope path' },
        reservedOperationsChecked: { checked: true, evidence: 'Read every reserved operation' },
        noModuleStateChecked: { checked: true, evidence: 'Read the modules' },
      },
      schema: 0, className: 'Store', operations: [], ...(settings ? { settings } : {}),
    });
    const holder = ulid();
    expect(await host.admin.holdStoreDriver(staff, { driver, holder, mode: 'exclusive', ttlMs: 60_000 })).toBe(true);
    const row = await host.admin.beginStoreDriverRollout(staff, { driver, sha256, action: 'rollout', holder });
    await host.admin.finishStoreDriverRollout(staff, { driver, seq: row.seq, holder, state: 'good', detail: null });
    await host.admin.releaseStoreDriverHold(staff, { driver, holder });
  };

  /** A vertical whose one admitted version declares `stores`, and a scope of tenant A running it. */
  const scopeRunning = async (vertical: string, stores: { binding: string; driver: string }[]): Promise<ScopeId> => {
    await host.admin.registerVertical(staff, { slug: vertical, name: vertical, source: 'cli' });
    const versionId = ulid();
    await host.admin.publishVersion(staff, {
      id: versionId,
      verticalSlug: vertical,
      version: `1.0.${versionId.toLowerCase()}`,
      manifestDigest: `m-${versionId}`,
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: `${vertical}-${versionId.toLowerCase()}`,
      manifestJson: JSON.stringify({
        version: '1.0.0',
        entry: 'index.js',
        compatibilityDate: '2026-07-01',
        registry: { permissions: [], roles: [], entityGrants: [] },
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
        scopeStores: stores,
      }),
    });
    await host.admin.admitVersion(staff, versionId);
    const scope = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: A, scopeId: scope, vertical });
    await host.admin.activateScope(staff, A, scope);
    await host.admin.bindScopeVersion(staff, A, scope, versionId);
    return scope;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-store-settings-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: A, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: B, slug: 'tenant-b', name: 'Tenant B' });
    s = await scopeRunning(VERTICAL, [{ binding: 'GRAPH', driver: 'graph' }, { binding: 'DOCS', driver: 'graph' }]);
    long = await scopeRunning('docs-long', [{ binding: LONG, driver: 'graph' }]);
    // The driver runs a release that takes `index` and `cap`.
    await running('graph', 'a'.repeat(64), ['cap', 'index']);
    asMember = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: A, principal: member }) };
    asImpersonating = {
      [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: A, principal: member, impersonation: { session: 'imp-d100' as never, by: impersonator } }),
    };
    asOther = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: B, principal: principalId.parse(ulid()) }) };
    app = appWith(platformOver(dispatch));
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists every namespace the release takes with its document, and none for a release with no settings fact, whose every namespace is refused unsent', async () => {
    const object = storeObject(A, VERTICAL, s, 'DOCS');
    const capDocument = '{"ok":true,"cap":3}';
    kept.set(`${object} cap`, capDocument);
    const empty = [{ namespace: 'cap', document: null, revision: null }, { namespace: 'index', document: null, revision: null }];
    const listed = await list(asMember, 'GRAPH');
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ namespaces: empty });
    expect(await (await list(asMember, 'DOCS')).json()).toEqual({
      namespaces: [{ namespace: 'cap', document: capDocument, revision: await settingsRevision(capDocument), status: 'indexing' }, empty[1]],
    });
    kept.delete(`${object} cap`);
    // A release with no settings fact runs now: it takes none, and is sent neither operation.
    await running('graph', 'b'.repeat(64));
    sent.length = 0;
    expect(await (await list(asMember)).json()).toEqual({ namespaces: [] });
    const before = (await rows()).length;
    for (const res of [await read(asMember), await write(asMember, { document: '{"ok":true}', ifRevision: null })]) {
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toMatch(/^application\/problem\+json/);
      expect(await problem(res)).toMatchObject({ code: 'not_found', storeCode: 'settings_unknown' });
    }
    expect(sent).toEqual([]);
    expect((await rows()).length).toBe(before);
    // Back to a release that takes them, for the rest of the suite.
    await running('graph', 'c'.repeat(64), ['cap', 'index']);
    expect(await (await list(asMember)).json()).toEqual({ namespaces: empty });
  });

  it("refuses another tenant's credential and a builder before anything is read or sent", async () => {
    sent.length = 0;
    const before = (await rows()).length;
    for (const headers of [asOther, asBuilder]) {
      expect((await list(headers)).status).toBe(403);
      expect((await read(headers)).status).toBe(403);
      expect((await write(headers, { document: '{"ok":true}', ifRevision: null })).status).toBe(403);
    }
    // The other tenant's own path names a scope that is not its own.
    expect((await list(asOther, 'GRAPH', B)).status).toBe(404);
    expect((await write(asOther, { document: '{"ok":true}', ifRevision: null }, 'index', 'GRAPH', B)).status).toBe(404);
    expect(sent).toEqual([]);
    expect((await rows()).length).toBe(before);
  });

  it('refuses a binding the version does not declare, a namespace the release does not take and an unknown scope, unsent and unrecorded', async () => {
    sent.length = 0;
    const before = (await rows()).length;
    const undeclared = await write(asMember, { document: '{"ok":true}', ifRevision: null }, 'index', 'NOPE');
    expect(undeclared.status).toBe(404);
    expect(JSON.stringify(await problem(undeclared))).toMatch(/declares no store 'NOPE'/);
    expect((await read(asMember, 'index', 'NOPE')).status).toBe(404);
    for (const res of [await read(asMember, 'other'), await write(asMember, { document: '{"ok":true}', ifRevision: null }, 'other'), await read(asMember, 'Not_A_Label')]) {
      expect(res.status).toBe(404);
      expect(await problem(res)).toMatchObject({ storeCode: 'settings_unknown' });
    }
    expect((await app.request(path('GRAPH', 'index', A, ulid()), { headers: asMember })).status).toBe(404);
    expect(sent).toEqual([]);
    expect((await rows()).length).toBe(before);
  });

  it('refuses every route on a reaped scope, whose stores are gone, before anything is read or sent', async () => {
    const gone = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: A, scopeId: gone });
    await host.admin.activateScope(staff, A, gone);
    await host.admin.archiveScope(staff, A, gone);
    await host.admin.reapScope(staff, A, gone);
    sent.length = 0;
    for (const res of [
      await app.request(path('GRAPH', undefined, A, gone), { headers: asMember }),
      await app.request(path('GRAPH', 'index', A, gone), { headers: asMember }),
      await app.request(path('GRAPH', 'index', A, gone), { method: 'PUT', headers: { ...asMember, 'content-type': 'application/json' }, body: JSON.stringify({ document: '{}', ifRevision: null }) }),
    ]) {
      expect(res.status).toBe(409);
      expect(JSON.stringify(await problem(res))).toMatch(/is reaped/);
    }
    expect(sent).toEqual([]);
  });

  it('refuses a document the platform does not send, and a malformed body, unsigned and unrecorded', async () => {
    sent.length = 0;
    const before = (await rows()).length;
    const twice = await write(asMember, { document: '{"ok":true,"ok":true}', ifRevision: null });
    expect(twice.status).toBe(422);
    expect(await problem(twice)).toMatchObject({ reason: 'settings_document', detail: expect.stringMatching(/names "ok" twice/) });
    expect((await write(asMember, { document: '[1]', ifRevision: null })).status).toBe(422);
    expect((await write(asMember, { document: '{}', ifRevision: 'not-a-revision' })).status).toBe(400);
    expect((await write(asMember, { document: '{}', ifRevision: null, namespace: 'index' })).status).toBe(400);
    expect(sent).toEqual([]);
    expect((await rows()).length).toBe(before);
  });

  it('answers each store answer with its status, code and body, and records the outcome of every signed write', async () => {
    const object = storeObject(A, VERTICAL, s, 'GRAPH');
    kept.delete(`${object} index`);
    const document = `{"ok":true,"from":"${MARKER}"}`;
    const revision = await settingsRevision(document);

    const first = await write(asMember, { document, ifRevision: null });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ revision, changed: true });
    expect((await lastRow()).after).toEqual({ binding: 'GRAPH', namespace: 'index', ifRevision: null, outcome: 'written', revisionAfter: revision, documentBytes: document.length });

    // A resend of the stored bytes is unchanged, whatever revision it names.
    const again = await write(asMember, { document, ifRevision: null });
    expect(await again.json()).toEqual({ revision, changed: false });
    expect((await lastRow()).after).toMatchObject({ outcome: 'unchanged', revisionAfter: revision });

    // A write from a stale read: 409 with the revision stored now.
    const stale = await write(asMember, { document: '{"ok":true,"n":2}', ifRevision: null });
    expect(stale.status).toBe(409);
    expect(await problem(stale)).toMatchObject({ code: 'conflict', storeCode: 'settings_conflict', revision });
    expect((await lastRow()).after).toMatchObject({ outcome: 'conflict', ifRevision: null, revisionAfter: revision });

    // A document the driver will not take: 422 with the driver's sentence.
    const refused = await write(asMember, { document: '{"ok":false}', ifRevision: revision });
    expect(refused.status).toBe(422);
    expect(await problem(refused)).toMatchObject({ storeCode: 'settings_refused', detail: 'an index document says "ok": true' });
    expect((await lastRow()).after).toEqual({ binding: 'GRAPH', namespace: 'index', ifRevision: revision, outcome: 'refused', documentBytes: 12 });

    // A fenced object: 410 from the entry, whatever the document.
    answer = ({ operation }) => (operation === 'substrat.write-settings' ? storeError(410, 'store_fenced') : undefined);
    const fenced = await write(asMember, { document, ifRevision: revision });
    expect(fenced.status).toBe(410);
    expect(await problem(fenced)).toMatchObject({ storeCode: 'store_fenced' });
    expect((await lastRow()).after).toMatchObject({ outcome: 'fenced' });

    // Any other refusal of the driver's is 422 with its code: relayed as a 401 or a 403, it would
    // read as the caller's own credential failing.
    for (const status of [400, 401, 403]) {
      answer = ({ operation }) => (operation === 'substrat.write-settings' ? storeError(status, 'driver_says_no') : undefined);
      const other = await write(asMember, { document, ifRevision: revision });
      expect(other.status).toBe(422);
      expect(await problem(other)).toMatchObject({ storeCode: 'driver_says_no', detail: expect.stringMatching(/refused the settings call for 'index' \(driver_says_no\)/) });
      expect((await lastRow()).after).toMatchObject({ outcome: 'refused' });
    }

    // A release rolled out meanwhile that no longer takes the namespace: the driver's own 404.
    answer = ({ operation }) => (operation === 'substrat.write-settings' ? storeError(404, 'settings_unknown') : undefined);
    const raced = await write(asMember, { document, ifRevision: revision });
    expect(raced.status).toBe(404);
    expect(await problem(raced)).toMatchObject({ code: 'not_found', storeCode: 'settings_unknown' });
    expect((await lastRow()).after).toMatchObject({ outcome: 'refused' });

    // No answer: the call lost on the way, a store that failed, an answer that broke the contract.
    const unanswered = '{"ok":true,"n":3}';
    for (const [lost, status] of [
      [() => 'throw' as const, 502],
      [() => storeError(500, 'driver_crashed'), 500],
      [() => Response.json({ result: { revision: 'f'.repeat(64), changed: true } }), 502],
      [() => new Response('not json', { status: 200 }), 502],
    ] as const) {
      answer = ({ operation }) => (operation === 'substrat.write-settings' ? lost() : undefined);
      const res = await write(asMember, { document: unanswered, ifRevision: revision });
      expect(res.status).toBe(status);
      expect(res.headers.get('content-type')).toMatch(/^application\/problem\+json/);
      expect((await lastRow()).after).toEqual({ binding: 'GRAPH', namespace: 'index', ifRevision: revision, outcome: 'unanswered', documentBytes: unanswered.length });
    }
    answer = undefined;

    // A removal records no length, and what the store holds after it.
    const removed = await write(asMember, { document: null, ifRevision: revision });
    expect(await removed.json()).toEqual({ revision: null, changed: true });
    expect((await lastRow()).after).toEqual({ binding: 'GRAPH', namespace: 'index', ifRevision: revision, outcome: 'written', revisionAfter: null, documentBytes: null });
  });

  it('never puts the document on the admin log, the access log or an ops-failure row', async () => {
    const document = `{"ok":true,"secretish":"${MARKER}"}`;
    const read0 = (await (await read(asMember)).json()) as { revision: string | null };
    expect((await write(asMember, { document, ifRevision: read0.revision })).status).toBe(200);
    expect((await write(asMember, { document: `{"ok":false,"m":"${MARKER}"}`, ifRevision: null })).status).toBe(409);
    // A store that failed (5xx), and a write whose admin row could not be written at all.
    answer = ({ operation }) => (operation === 'substrat.write-settings' ? storeError(500, 'driver_crashed') : undefined);
    expect((await write(asMember, { document: `{"ok":true,"n":"${MARKER}"}`, ifRevision: read0.revision })).status).toBe(500);
    answer = undefined;
    const failures = (await opsFailures()).length;
    rowFailures = 2;
    const lost = await write(asMember, { document: `{"ok":true,"lost":"${MARKER}"}`, ifRevision: await settingsRevision(document) }, 'index', 'GRAPH', A, appWith(platformOver(dispatch), flaky()));
    expect(lost.status).toBe(500);
    await vi.waitFor(async () => expect((await opsFailures()).length).toBeGreaterThan(failures));
    const logged = await host.admin.auditLog(staff, { tenantId: A });
    expect(logged.some((r) => r.action === 'setStoreSettings')).toBe(true);
    expect(JSON.stringify(logged)).not.toContain(MARKER);
    expect(JSON.stringify(await host.admin.accessLog(staff, {}))).not.toContain(MARKER);
    expect(JSON.stringify(await opsFailures())).not.toContain(MARKER);
  });

  it('names the member from the signed token, the staff stamp when staff act as them, and staff by their own name', async () => {
    const current = ((await (await read(asMember)).json()) as { revision: string | null }).revision;
    await write(asMember, { document: '{"ok":true,"by":"member"}', ifRevision: current });
    expect(await lastRow()).toMatchObject({ actor: service, scopeId: s, onBehalfOf: { principal: member, tenantId: A } });
    expect((await lastRow()).onBehalfOf).not.toHaveProperty('impersonation');

    await write(asImpersonating, { document: '{"ok":true,"by":"member"}', ifRevision: null });
    expect((await lastRow()).onBehalfOf).toEqual({ principal: member, tenantId: A, impersonation: { session: 'imp-d100', by: impersonator } });

    const res = await write(asStaff, { document: '{"ok":true,"by":"staff"}', ifRevision: null });
    expect(res.status).toBe(409);
    expect(await lastRow()).toMatchObject({ actor: staff, onBehalfOf: null, after: { outcome: 'conflict' } });
  });

  it('records nothing for a read or a list, and meters neither call as the app’s use of its store', async () => {
    const meters = async () => {
      const { readAt: _readAt, ...reading } = await host.admin.readMeters(staff, { tenantId: A });
      return { reading, gauge: (await host.admin.readTenantStorageGauge(staff, A, 100)).gauge, usage: await host.admin.listModelUsage(staff, { tenantId: A }) };
    };
    const metered = await meters();
    const before = (await host.admin.auditLog(staff, { tenantId: A })).length;
    sent.length = 0;
    expect((await list(asMember)).status).toBe(200);
    const one = await read(asMember);
    expect(one.status).toBe(200);
    const held = (await one.json()) as { revision: string | null; status?: string };
    expect(held.status).toBe('indexing');
    expect((await host.admin.auditLog(staff, { tenantId: A })).length).toBe(before);
    await write(asMember, { document: '{"ok":true,"metered":false}', ifRevision: held.revision });
    // The list reads each namespace the release takes (`cap`, `index`) after one check of the place.
    expect(sent.map((c) => c.operation)).toEqual(['substrat.read-settings', 'substrat.read-settings', 'substrat.read-settings', 'substrat.write-settings']);
    expect(await meters()).toEqual(metered);
  });

  it('is reached through the typed client, which parses each answer and hands a refusal its problem document', async () => {
    const client = new ControlPlaneClient({
      baseUrl: 'http://cp.local',
      actor: staff,
      serviceToken: asMember[SERVICE_TOKEN_HEADER]!,
      fetch: ((url: string, init?: RequestInit) => app.request(url, init)) as typeof globalThis.fetch,
    });
    const listed = await client.listStoreSettings(A, s, 'GRAPH');
    const held = await client.readStoreSettings(A, s, 'GRAPH', 'index');
    expect(listed.namespaces.map((n) => n.namespace)).toEqual(['cap', 'index']);
    expect(listed.namespaces[1]).toEqual({ namespace: 'index', ...held });
    const document = '{"ok":true,"via":"client"}';
    const written = await client.writeStoreSettings(A, s, 'GRAPH', 'index', { document, ifRevision: held.revision });
    expect(written).toEqual({ revision: await settingsRevision(document), changed: true });
    expect(await client.readStoreSettings(A, s, 'GRAPH', 'index')).toEqual({ document, revision: written.revision, status: 'indexing' });
    const stale = await client.writeStoreSettings(A, s, 'GRAPH', 'index', { document: '{"ok":true}', ifRevision: held.revision }).catch((e: unknown) => e);
    expect(stale).toBeInstanceOf(ControlPlaneError);
    expect((stale as ControlPlaneError).status).toBe(409);
    expect((stale as ControlPlaneError).problemCode).toBe('conflict');
    expect(JSON.parse((stale as ControlPlaneError).body!)).toMatchObject({ storeCode: 'settings_conflict', revision: written.revision });
    const unknown = await client.readStoreSettings(A, s, 'GRAPH', 'other').catch((e: unknown) => e);
    expect(JSON.parse((unknown as ControlPlaneError).body!)).toMatchObject({ storeCode: 'settings_unknown' });
    // An answer of another shape is refused rather than handed on.
    const odd = new ControlPlaneClient({ baseUrl: 'http://cp.local', actor: staff, fetch: (async () => Response.json({ names: [] })) as typeof globalThis.fetch });
    const malformed = await odd.listStoreSettings(A, s, 'GRAPH').catch((e: unknown) => e);
    expect(malformed).toBeInstanceOf(ControlPlaneError);
    expect((malformed as ControlPlaneError).malformed).toBe(true);
  });

  it('refuses every route on a control plane with no route to its stores, unsigned and unrecorded', async () => {
    const bare = appWith(undefined);
    const before = (await rows()).length;
    expect((await bare.request(path('GRAPH'), { headers: asMember })).status).toBe(501);
    expect((await bare.request(path('GRAPH', 'index'), { headers: asMember })).status).toBe(501);
    expect((await write(asMember, { document: '{"ok":true}', ifRevision: null }, 'index', 'GRAPH', A, bare)).status).toBe(501);
    expect((await rows()).length).toBe(before);
  });

  it('records no write the platform’s caller refused before it signed: a hosted plane with no route, no key or an unusable key', async () => {
    const planes = [
      unreachablePlatformScopeStores(),
      platformScopeStoresFor({ platformKey: '', fetch: dispatch.fetch }),
      platformScopeStoresFor({ platformKey: 'not-a-pkcs8-key', fetch: dispatch.fetch }),
    ];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      for (const stores of planes) {
        const hosted = appWith(stores);
        sent.length = 0;
        const before = (await rows()).length;
        expect((await hosted.request(path('GRAPH'), { headers: asMember })).status).toBe(503);
        expect((await hosted.request(path('GRAPH', 'index'), { headers: asMember })).status).toBe(503);
        const put = await write(asMember, { document: '{"ok":true,"hosted":true}', ifRevision: null }, 'index', 'GRAPH', A, hosted);
        expect(put.status).toBe(503);
        expect(put.headers.get('content-type')).toMatch(/^application\/problem\+json/);
        expect(sent).toEqual([]);
        expect((await rows()).length).toBe(before);
      }
    } finally {
      warn.mockRestore();
    }
  });

  it('refuses, unsigned, a write whose admin row the log would not keep: a declared binding longer than 64 characters', async () => {
    sent.length = 0;
    const before = (await host.admin.auditLog(staff, { tenantId: A, action: 'setStoreSettings' })).length;
    // A read records nothing, so it is served.
    expect((await read(asMember, 'index', LONG, long)).status).toBe(200);
    const put = await write(asMember, { document: '{"ok":true}', ifRevision: null }, 'index', LONG, A, app, long);
    expect(put.status).toBe(422);
    expect(await problem(put)).toMatchObject({ reason: 'settings_admin_row' });
    expect(sent.map((c) => c.operation)).toEqual(['substrat.read-settings']);
    expect(kept.has(`${storeObject(A, 'docs-long', long, LONG)} index`)).toBe(false);
    expect((await host.admin.auditLog(staff, { tenantId: A, action: 'setStoreSettings' })).length).toBe(before);
  });

  it('tries a failed admin row once more, and files the row’s own fields for staff when that fails too', async () => {
    const flakyApp = appWith(platformOver(dispatch), flaky());
    const current = ((await (await read(asMember)).json()) as { revision: string | null }).revision;

    // Once: the second try lands the row, and the caller sees the write.
    const once = '{"ok":true,"row":"once"}';
    rowFailures = 1;
    const first = await write(asMember, { document: once, ifRevision: current }, 'index', 'GRAPH', A, flakyApp);
    expect(first.status).toBe(200);
    expect(rowFailures).toBe(0);
    expect((await lastRow()).after).toMatchObject({ outcome: 'written', revisionAfter: await settingsRevision(once) });

    // Twice: the write landed, the log holds no row of it, and staff's ops-failure row holds the
    // row's fields, who acted and for whom, and never the document.
    const twice = '{"ok":true,"row":"twice-only-in-the-document"}';
    const revision = await settingsRevision(twice);
    const rowsBefore = (await rows()).length;
    const failures = (await opsFailures()).length;
    rowFailures = 2;
    const lost = await write(asImpersonating, { document: twice, ifRevision: await settingsRevision(once) }, 'index', 'GRAPH', A, flakyApp);
    expect(lost.status).toBe(500);
    expect(rowFailures).toBe(0);
    expect(kept.get(`${storeObject(A, VERTICAL, s, 'GRAPH')} index`)).toBe(twice);
    expect((await rows()).length).toBe(rowsBefore);
    await vi.waitFor(async () => expect((await opsFailures()).length).toBeGreaterThan(failures));
    const filed = (await opsFailures()).filter((f) => f.operation === 'store-settings.write' && f.stage === 'admin-row');
    const text = filed.map((f) => f.message).join('\n');
    for (const fact of [revision, '"outcome":"written"', '"binding":"GRAPH"', '"namespace":"index"', `"documentBytes":${twice.length}`, member, 'imp-d100', impersonator, service]) {
      expect(text).toContain(fact);
    }
    expect(JSON.stringify(filed)).not.toContain('twice-only-in-the-document');
    // The tenant's row says only that it was not recorded.
    expect(filed.find((f) => f.tenantId === A)?.message).toMatch(/not recorded on the admin log/);
  });
});
