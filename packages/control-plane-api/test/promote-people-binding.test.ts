import { createControlPlaneApi } from './setup/build-fixtures.js';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, deploymentRefFor, type VerticalClient } from '../src/index.js';
import { heldManifest } from './held-manifest.js';

/**
 * K-63: an install already running when its app is promoted onto a release that takes its people
 * from another app gains a master no install step bound. Its calls to that master are refused (`master-unbound`) until the tenant acts. The promote runs the
 * install step's own rule for each install it moves: the one live install of the master is bound
 * (and a held binding marked), as the install would have done without asking; several, or none,
 * bind nothing, and the promote's answer says which installs owe the tenant a choice. It writes whether
 * or not `PEOPLE_BINDING_BACKFILL` is on, as the install step does: the refusal has no switch.
 */
describe('a promote onto a release that takes its people from a master (K-63)', () => {
  const staff = platformActorId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  /** The same control plane with the backfill switch off: the promote binds there all the same. */
  let appOff: ReturnType<typeof createControlPlaneApi>;
  const client = {
    exportScope: async () => [],
    exportScopeStamped: async () => ({ tables: [], loadStamp: null }),
    wipeCarriedCopy: async () => 'unfenced',
    loadMarker: async () => 'unfenced',
    keptCopy: async () => null,
    readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: [] }),
    restoreScope: async () => ({ tables: 0 }),
  } as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-promote-people-'));
    host = new SqliteScopeHost({ dir });
    const options = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: async () => {},
      fetchVerticalModules: async () => [
        { name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' },
      ],
      resolveVerticalRef: async () => client,
      resolveVerticalVersion: async (slug: string, versionId: string) => (void deploymentRefFor(slug, versionId), client),
    };
    app = createControlPlaneApi({ ...options, peopleBindingBackfill: 'on' });
    appOff = createControlPlaneApi(options);
    await host.admin.registerVertical(staff, { slug: 'todo', name: 'todo', source: 'cli' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const manifest = (version: string, extra: object) => ({
    version,
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
    digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
    registry: { permissions: [], roles: [], entityGrants: [] },
    ...extra,
  });
  const push = async (pin: string, m: object): Promise<{ id: string; verticalSlug: string }> => {
    const fd = new FormData();
    fd.set('manifest', JSON.stringify(await heldManifest(m as Record<string, unknown>)));
    fd.set('tenant', pin);
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    const res = await app.request('/verticals/jot/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
    if (res.status >= 300) throw new Error(await res.text());
    return (await res.json()) as { id: string; verticalSlug: string };
  };
  const promote = async (slug: string, versionId: string, via = app) => {
    const res = await via.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
      method: 'POST', headers: auth, body: JSON.stringify({ versionId, acknowledge: {} }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const installTodo = async (t: TenantId): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'todo' });
    await host.admin.activateScope(staff, t, s);
    return s;
  };

  /** A private app whose first release takes no people, installed once; its second takes them from Todo. */
  const setup = async (prefix: string) => {
    const pin = `${prefix}-${ulid().slice(-6).toLowerCase()}`;
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: pin, name: pin });
    const v1 = await push(pin, manifest('0.1.0', {}));
    const slug = v1.verticalSlug;
    expect((await promote(slug, v1.id)).status).toBe(200);
    const dependent = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: dependent, vertical: slug });
    await host.admin.activateScope(staff, t, dependent);
    await host.admin.bindScopeVersion(staff, t, dependent, v1.id);
    const v2 = await push(pin, manifest('0.2.0', { calls: ['todo'], people: { master: 'todo' } }));
    return { t, slug, dependent, v2 };
  };

  it("binds the tenant's one master install, marked as the master's, as the install step would have", async () => {
    const { t, slug, dependent, v2 } = await setup('one');
    const master = await installTodo(t);
    const promoted = await promote(slug, v2.id);
    expect(promoted.status).toBe(200);
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: master, invalidated: false, people: true });
    // The answer names what was written, and owes no choice.
    expect(promoted.body.peopleBindings).toEqual({ bound: [{ tenantId: t, scopeId: dependent, master: 'todo', targetScopeId: master }], choiceNeeded: [] });
    // A promote again finds the binding current and says nothing.
    expect((await promote(slug, v2.id)).body.peopleBindings).toBeUndefined();
  });

  it('binds nothing where the tenant has several master installs, and says a choice is owed', async () => {
    const { t, slug, dependent, v2 } = await setup('several');
    await installTodo(t);
    await installTodo(t);
    const promoted = await promote(slug, v2.id);
    expect(promoted.status).toBe(200);
    expect(await host.admin.peerBindings(staff, t, dependent)).toEqual([]);
    expect(promoted.body.peopleBindings).toEqual({
      bound: [],
      choiceNeeded: [{ tenantId: t, scopeId: dependent, master: 'todo', reason: 'ambiguous' }],
    });
  });

  it('binds the one master install where the backfill switch is off too, since the refusal has none', async () => {
    const { t, slug, dependent, v2 } = await setup('off');
    const master = await installTodo(t);
    const promoted = await promote(slug, v2.id, appOff);
    expect(promoted.status).toBe(200);
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: master, invalidated: false, people: true });
    expect(promoted.body.peopleBindings).toEqual({
      bound: [{ tenantId: t, scopeId: dependent, master: 'todo', targetScopeId: master }],
      choiceNeeded: [],
    });
  });

  it('keeps what it wrote when a read throws midway, and names what failed and what it did not try', async () => {
    const { t, slug, dependent, v2 } = await setup('midway');
    const master = await installTodo(t);
    // Two more installs of the same app in the tenant, so the loop has a first, a middle and a last.
    for (let i = 0; i < 2; i++) {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
      await host.admin.activateScope(staff, t, s);
      await host.admin.bindScopeVersion(staff, t, s, (await host.admin.getScopeRecord(staff, t, dependent))!.verticalVersionId!);
    }
    // The order the step walks them in is the directory's.
    const order = (await host.admin.listScopes(staff, { vertical: slug, status: ['active'] })).map((s) => s.id);
    expect(order).toHaveLength(3);
    const [first, middle, last] = order as [ScopeId, ScopeId, ScopeId];
    const real = host.admin.peerBindings.bind(host.admin);
    const spy = vi.spyOn(host.admin, 'peerBindings').mockImplementation(async (actor, tenant, scope) => {
      if (scope === middle) throw new Error('the directory did not answer');
      return real(actor, tenant, scope);
    });
    try {
      const promoted = await promote(slug, v2.id);
      expect(promoted.status).toBe(200);
      expect(await real(staff, t, first)).toEqual([expect.objectContaining({ targetScopeId: master, people: true })]);
      expect(await real(staff, t, last)).toEqual([]);
      expect(promoted.body.peopleBindings).toEqual({
        bound: [{ tenantId: t, scopeId: first, master: 'todo', targetScopeId: master }],
        choiceNeeded: [],
        failed: [{ tenantId: t, scopeId: middle, reason: expect.stringContaining('reference') }],
        notTried: [{ tenantId: t, scopeId: last }],
        error: expect.stringContaining('reference'),
      });
    } finally {
      spy.mockRestore();
    }
  });
});
