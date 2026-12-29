import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { errorCodeOf, platformActorId, principalId, scopeId, scopeStoreObjectName, STORE_CALL_URL, tenantId, type ScopeLifecycle } from '@substrat-run/contracts';
import { ulid, type ScopeStoreRunner } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';
import { withStoreProofs } from '@substrat-run/contract-tests';

describe('scope store door (cloudflare host, #2209)', () => {
  beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

  const staff = platformActorId.parse(ulid());
  const principal = principalId.parse(ulid());

  // A control plane no longer implies the direct binding (#2288): these tests address the
  // ambient namespace, so they say so.
  const world = async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, scopeStores: { transport: 'binding' } });
    const t = tenantId.parse(ulid());
    const a = scopeId.parse(ulid());
    const b = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await host.provisionScope(staff, { tenantId: t, scopeId: a, vertical: 'docs' });
    await host.provisionScope(staff, { tenantId: t, scopeId: b, vertical: 'docs' });
    await host.admin.activateScope(staff, t, a);
    await host.admin.activateScope(staff, t, b);
    return { host, t, a, b };
  };
  /**
   * #2996: a scope a host with a control plane provisioned, for a host under test that cannot mint
   * a store proof itself (no control plane to grant with, or the platform hop). The proof is minted
   * through `cp` and spent by the scope object both hosts reach.
   */
  const provisioned = async (local?: CloudflareScopeHost) => {
    const { host: cp, t, a } = await world();
    // A host with no control plane admits the scope once its tenant is recorded (#2035).
    if (local) await local.restoreScopeLocal(a, [], { tenantId: t });
    return { cp, t, s: a };
  };
  /** A scope a host with no control plane admits: its tenant recorded, as a load naming it records it (#2035). */
  const recorded = async (host: CloudflareScopeHost) => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.restoreScopeLocal(s, [], { tenantId: t });
    return { t, s };
  };

  it('reaches the bound object, and a second scope does not share it', async () => {
    const { host, t, a, b } = await world();
    const first = await withStoreProofs(host).getScopeStore(principal, t, a, 'GRAPH');
    expect(await first.invoke('increment', { by: 1 })).toBe(1);
    expect(await first.invoke('read')).toBe(1);
    const second = await withStoreProofs(host).getScopeStore(principal, t, b, 'GRAPH');
    expect(await second.invoke('read')).toBe(0);
  });

  it('refuses a reserved operation and leaves the counter where it was', async () => {
    const { host, t, a } = await world();
    const store = await withStoreProofs(host).getScopeStore(principal, t, a, 'GRAPH');
    await store.invoke('increment', { by: 4 });
    const refusal = await store.invoke('substrat.wipe').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(refusal)).toBe('forbidden');
    expect(await store.invoke('read')).toBe(4);
  });

  it('refuses a binding that was not injected', async () => {
    const { host, t, a } = await world();
    const refusal = await withStoreProofs(host).getScopeStore(principal, t, a, 'OTHER').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(refusal)).toBe('not_found');
    expect((refusal as Error).message).toMatch(/OTHER/);
  });

  it('refuses a scope the directory does not have, before any store call', async () => {
    const { host, t } = await world();
    const missing = scopeId.parse(ulid());
    const refusal = await withStoreProofs(host).getScopeStore(principal, t, missing, 'GRAPH').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(refusal)).toBe('not_found');
  });

  it('the store itself answers a reserved operation, which is how the stub refusal is visible', async () => {
    const { host, t, a } = await world();
    await (await withStoreProofs(host).getScopeStore(principal, t, a, 'GRAPH')).invoke('increment', { by: 2 });
    const name = scopeStoreObjectName(t, 'docs', a, 'GRAPH');
    const object = env.SUBSTRAT_STORE_GRAPH.get(env.SUBSTRAT_STORE_GRAPH.idFromName(name));
    const response = await object.fetch('https://scope-store/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operation: 'substrat.size' }),
    });
    const body: unknown = await response.json();
    const result = typeof body === 'object' && body !== null ? Reflect.get(body, 'result') : undefined;
    const bytes = typeof result === 'object' && result !== null ? Reflect.get(result, 'bytes') : undefined;
    expect(bytes).toBe(2);
  });

  // This worker always binds SUBSTRAT_STORE_GRAPH, so a host here is never storeless: the
  // no-store empty list is held on adapter-sqlite, where a host can be built without one.
  it('a host with no control plane sizes the object its door reached, under the vertical it was given', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { vertical: 'docs', runners: [], transport: 'binding' } });
    const { cp, t, s } = await provisioned(host);
    await (await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH')).invoke('increment', { by: 3 });
    // The test store answers its counter as its size, so 3 names this tenant, vertical and scope.
    expect(await host.scopeStoreSizesLocal(t, s)).toEqual([{ binding: 'GRAPH', bytes: 3 }]);
  });

  it('a host with no control plane refuses a size read on a scope its lifecycle holds, as the door does', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { vertical: 'docs', runners: [], transport: 'binding' } });
    const { cp, t, s } = await provisioned(host);
    await (await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH')).invoke('increment');
    const at = '2026-10-01T00:00:00.000Z' as ScopeLifecycle['at'];
    await host.setLifecycleLocal(s, { scope: 'suspended', tenant: 'active', at, revision: { epoch: 0, scope: 1, tenant: 1 } });
    const refused = /scope not active \(status: suspended\)/;
    await expect(withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH')).rejects.toThrow(refused);
    await expect(host.scopeStoreSizesLocal(t, s)).rejects.toThrow(refused);
    // The twin: delivered active again, the read answers.
    await host.setLifecycleLocal(s, { scope: 'active', tenant: 'active', at, revision: { epoch: 0, scope: 2, tenant: 2 } });
    expect(await host.scopeStoreSizesLocal(t, s)).toEqual([{ binding: 'GRAPH', bytes: 1 }]);
  });

  it('a reserved call whose answer is not JSON is a bad envelope, as at the door', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { vertical: 'docs', runners: [], transport: 'binding' } });
    const { cp, t, s } = await provisioned(host);
    await (await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH')).invoke('break-envelope');
    const refusal = await host.scopeStoreSizesLocal(t, s).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(refusal)).toBe('unavailable');
    expect((refusal as { storeCode?: string }).storeCode).toBe('substrat.bad_envelope');
  });

  // #2288: on the platform hop the stores exist elsewhere. "No stores" would let the control
  // plane destroy a subject key (#2242), so the local reads refuse instead, and never touch
  // the ambient namespace this worker happens to bind.
  it.each([
    ['no control plane', () => new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { vertical: 'docs' } })],
    ['a control plane', () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE })],
  ] as const)('a platform-hop host with %s refuses to size, export or erase its stores locally (#2288)', async (_, make) => {
    const host = make();
    const [t, s] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
    for (const read of [
      () => host.scopeStoreSizesLocal(t, s),
      () => host.scopeStoreExportLocal(t, s),
      () => host.scopeStoreEraseLocal(t, s, ulid()),
    ]) {
      const refusal = await read().then(() => undefined, (err: unknown) => err);
      expect(errorCodeOf(refusal)).toBe('unavailable');
      expect((refusal as Error).message).toMatch(/through the platform/);
    }
    // Import of nothing is still nothing; a dump with a store is refused as unbound (L8).
    await expect(host.scopeStoreImportLocal(t, s, [])).resolves.toBeUndefined();
    await expect(host.scopeStoreImportLocal(t, s, [{ binding: 'GRAPH', driver: 'counter', tables: [] }])).rejects.toThrow(/not bound/);
  });

  it('a host with a control plane and no transport takes the platform hop too (#2288)', async () => {
    let asked = '';
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      fetch: async (input, init) => {
        asked = String(input);
        if (String(init?.body).includes('"refuse"')) {
          return Response.json({ error: { code: 'substrat.refused', status: 403 } }, { status: 403 });
        }
        return Response.json({ result: 9 });
      },
    });
    const { cp, t, s } = await provisioned();
    const store = await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH');
    expect(await store.invoke('read')).toBe(9);
    expect(asked).toBe(STORE_CALL_URL);
    // #2815: the platform's own refusal keeps its reserved code on this hop.
    const refusal = await store.invoke('refuse').then(() => undefined, (err: unknown) => err);
    expect(refusal).toMatchObject({ code: 'forbidden', storeCode: 'substrat.refused' });
  });

  it("the platform hop carries a person's token for the router to verify (K-67), and a stub without one carries none", async () => {
    const bodies: unknown[] = [];
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      fetch: async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ result: 1 });
      },
    });
    const { cp, t, s } = await provisioned();
    await (await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH', { onBehalf: { token: 'a.person.token' } })).invoke('read');
    await (await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH')).invoke('read');
    expect(bodies[0]).toMatchObject({ operation: 'read', onBehalf: { token: 'a.person.token' } });
    expect(bodies[1]).not.toHaveProperty('onBehalf');
  });

  it('a direct binding hands the driver the actor `app`, and refuses a stub asked for with a token it cannot verify (K-67)', async () => {
    const { host, t, a } = await world();
    expect(await (await withStoreProofs(host).getScopeStore(principal, t, a, 'GRAPH')).invoke('actor')).toBe('app');
    const refused = await host.getScopeStore(principal, t, a, 'GRAPH', { onBehalf: { token: 'a.person.token' } }).then(() => undefined, (e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('forbidden');
  });

  it('the platform hop sends the running request’s trace, and only one that parses (#3368)', async () => {
    const sent: (string | null)[] = [];
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      fetch: async (_input, init) => {
        sent.push(new Headers(init?.headers).get('traceparent'));
        return Response.json({ result: 1 });
      },
    });
    const { cp, t, s } = await provisioned();
    const store = await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH');
    const key = Symbol.for('substrat.store-call-sink');
    const g = globalThis as Record<symbol, unknown>;
    const previous = g[key];
    const trace = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    try {
      for (const value of [trace, 'not-a-trace']) {
        g[key] = { current: () => undefined, traceparent: () => value };
        await store.invoke('read');
      }
    } finally {
      g[key] = previous;
    }
    expect(sent).toEqual([trace, null]);
  });

  it("refuses transport 'platform' beside runners, which would never be used (#2288)", () => {
    const runner: ScopeStoreRunner = { driver: 'counter', async start() {}, async stop() {}, async invoke() { return { result: 0 }; } };
    expect(
      () => new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { transport: 'platform', runners: [{ binding: 'GRAPH', runner }] } }),
    ).toThrow(/takes no runners/);
    // The twin: runners alone are the in-process path, and an empty list is no runner.
    expect(() => new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { runners: [{ binding: 'GRAPH', runner }] } })).not.toThrow();
    expect(() => new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { transport: 'platform', runners: [] } })).not.toThrow();
  });

  it('a direct binding with no vertical still refuses a size read as unavailable', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { transport: 'binding' } });
    const refusal = await host.scopeStoreSizesLocal(tenantId.parse(ulid()), scopeId.parse(ulid())).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(refusal)).toBe('unavailable');
  });

  // #2242: an empty erase list is what lets the control plane destroy the subject key. A
  // host that cannot say which objects are the scope's must refuse, so the key survives.
  it('a direct binding with no vertical refuses an erase as unavailable, not an empty list', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { transport: 'binding' } });
    const refusal = await host.scopeStoreEraseLocal(tenantId.parse(ulid()), scopeId.parse(ulid()), ulid()).then(
      (erasures) => erasures,
      (err: unknown) => err,
    );
    expect(errorCodeOf(refusal)).toBe('unavailable');
  });

  it('a host with no control plane erases the ambient store under the vertical it was given', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { vertical: 'docs', runners: [], transport: 'binding' } });
    const erasures = await host.scopeStoreEraseLocal(tenantId.parse(ulid()), scopeId.parse(ulid()), ulid());
    expect(erasures).toEqual([{ binding: 'GRAPH', erased: 0 }]);
  });

  it('a host with no control plane and no binding refuses before asking the directory', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { transport: 'binding' } });
    const refusal = await withStoreProofs(host).getScopeStore(principal, tenantId.parse(ulid()), scopeId.parse(ulid()), 'OTHER').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(refusal)).toBe('not_found');
  });

  it('a host with no control plane, no runner and no binding fetches the platform hop and ignores the ambient namespace (#2288)', async () => {
    let asked = '';
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      fetch: async (input) => {
        asked = String(input);
        return Response.json({ result: 7 });
      },
    });
    const { cp, t, s } = await provisioned();
    const store = await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH');
    expect(await store.invoke('read')).toBe(7);
    expect(asked).toBe(STORE_CALL_URL);
  });

  it('a bound store object exports a page, and an import stages it and commits it, over the binding (D-69)', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { vertical: 'docs', runners: [], transport: 'binding' } });
    const { cp, t, s } = await provisioned(host);
    const store = await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH');
    await store.invoke('increment', { by: 5 });
    const dump = await host.scopeStoreExportLocal(t, s);
    expect(dump).toEqual([
      expect.objectContaining({
        binding: 'GRAPH',
        tables: [expect.objectContaining({ name: 'counter', rows: [[5]] })],
      }),
    ]);
    await store.invoke('increment', { by: 3 });
    expect(await store.invoke('read')).toBe(8);
    await host.scopeStoreImportLocal(t, s, dump);
    expect(await store.invoke('read')).toBe(5);
  });

  it('moves a store in pages of the size its driver declares: 900 000 bytes for graph (D-69)', async () => {
    const asked: number[] = [];
    const staged: number[] = [];
    const runner: ScopeStoreRunner = {
      driver: 'graph',
      async start() {},
      async stop() {},
      async invoke(_address, request) {
        const input = request.input as { maxBytes?: number; tables?: unknown[] } | undefined;
        if (request.operation === 'substrat.export-page') {
          asked.push(input!.maxBytes!);
          return { result: { tables: [], next: null, revision: '1' } };
        }
        if (request.operation === 'substrat.stage-page') {
          staged.push(JSON.stringify(input!.tables).length);
          return { result: { staged: true } };
        }
        if (request.operation === 'substrat.commit-stage') return { result: { tables: 1 } };
        return { result: {} };
      },
    };
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { vertical: 'docs', runners: [{ binding: 'GRAPH', runner }] } });
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await host.scopeStoreExportLocal(t, s);
    expect(asked).toEqual([900_000]);
    const big = 'x'.repeat(400_000);
    const heavy = { name: 'held', ddl: 'CREATE TABLE held (a TEXT)', columns: ['a'], rows: [[big], [big], [big], [big]] };
    await host.scopeStoreImportLocal(t, s, [{ binding: 'GRAPH', driver: 'graph', tables: [heavy] }]);
    expect(staged.length).toBeGreaterThan(1);
    expect(Math.max(...staged)).toBeLessThanOrEqual(900_000);
  });

  it('a host with no control plane names the vertical it was given', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { vertical: 'docs', runners: [], transport: 'binding' } });
    const { cp, t, s: a } = await provisioned(host);
    const store = await withStoreProofs(host, { via: cp }).getScopeStore(principal, t, a, 'GRAPH');
    expect(await store.invoke('increment', { by: 1 })).toBe(1);
  });

  /** A runner that records each reserved call and answers it with an empty store. */
  const recordingRunner = (log: string[]): ScopeStoreRunner => ({
    driver: 'counter',
    async start() {},
    async stop() {},
    async invoke(address, request) {
      log.push(`${request.operation} ${address.vertical}/${address.scopeId}`);
      if (request.operation === 'substrat.export-page') return { result: { tables: [], next: null, revision: '1' } };
      if (request.operation === 'substrat.stage-page') return { result: { staged: true } };
      if (request.operation === 'substrat.commit-stage') return { result: { tables: 0 } };
      return { result: {} };
    },
  });

  // CodeRabbit on #2244: export, import and wipe read the directory, which a host with no
  // control plane does not have, so each refused before a store was asked.
  it('a host with no control plane exports, imports and wipes a store under the vertical it was given', async () => {
    const log: string[] = [];
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      scopeStores: { vertical: 'docs', runners: [{ binding: 'GRAPH', runner: recordingRunner(log) }] },
    });
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    expect(await host.scopeStoreExportLocal(t, s)).toEqual([{ binding: 'GRAPH', driver: 'counter', tables: [] }]);
    await host.scopeStoreImportLocal(t, s, [{ binding: 'GRAPH', driver: 'counter', tables: [] }]);
    await host.deleteScopeLocal(s, t);
    expect(log).toEqual([`substrat.export-page docs/${s}`, `substrat.stage-page docs/${s}`, `substrat.commit-stage docs/${s}`, `substrat.wipe docs/${s}`]);
  });

  // Not gated on the scope's lifecycle, as the CP-full host and the table export are not: a reap
  // backs up and wipes an archived scope, and a snapshot or a full pull may copy a suspended one.
  it.each(['suspended', 'archived'] as const)(
    'a host with no control plane exports, imports and wipes the store of a scope that is %s',
    async (status) => {
      const log: string[] = [];
      const host = new CloudflareScopeHost({
        scope: env.SCOPE,
        scopeStores: { vertical: 'docs', runners: [{ binding: 'GRAPH', runner: recordingRunner(log) }] },
      });
      const { t, s } = await recorded(host);
      const at = '2026-10-01T00:00:00.000Z' as ScopeLifecycle['at'];
      await host.setLifecycleLocal(s, { scope: status, tenant: 'active', at, revision: { epoch: 0, scope: 1, tenant: 1 } });
      // The door is refused on it, so the scope's lifecycle is the one delivered.
      await expect(withStoreProofs(host).getScopeStore(principal, t, s, 'GRAPH')).rejects.toThrow(`scope not active (status: ${status})`);
      expect(await host.scopeStoreExportLocal(t, s)).toEqual([{ binding: 'GRAPH', driver: 'counter', tables: [] }]);
      await host.scopeStoreImportLocal(t, s, [{ binding: 'GRAPH', driver: 'counter', tables: [] }]);
      await host.deleteScopeLocal(s, t);
      expect(log).toEqual([`substrat.export-page docs/${s}`, `substrat.stage-page docs/${s}`, `substrat.commit-stage docs/${s}`, `substrat.wipe docs/${s}`]);
    },
  );

  // CodeRabbit on #2244: the pin was checked only when the stores were imported, after the
  // scope's tables had been replaced (a restore) or the scope created (an import).
  it('a host pinned to one vertical refuses a store dump for a scope of another before any write', async () => {
    const log: string[] = [];
    const runners = [{ binding: 'GRAPH', runner: recordingRunner(log) }];
    // An unpinned host on the same directory and storage reads what the pinned one left.
    const reader = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, scopeStores: { runners } });
    const pinned = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      scopeStores: { vertical: 'docs', runners },
    });
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await reader.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    await reader.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'other' });
    await reader.admin.activateScope(staff, t, s);
    const dump = await reader.admin.exportScope(staff, t, s);
    expect(dump.stores).toEqual([{ binding: 'GRAPH', driver: 'counter', tables: [] }]);
    log.length = 0;
    const probe = { name: 'restore_probe', ddl: 'CREATE TABLE restore_probe (id TEXT)', columns: ['id'], objects: [], rows: [['x']] };

    const restored = await pinned.restoreScope(staff, t, s, { ...dump, tables: [...dump.tables, probe] }).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(restored)).toBe('forbidden');
    const after = await reader.admin.exportScope(staff, t, s);
    expect(after.tables.map((table) => table.name)).not.toContain(probe.name);

    const dest = scopeId.parse(ulid());
    const imported = await pinned.importScope(staff, { tenantId: t, scopeId: dest, vertical: 'other' }, dump).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(imported)).toBe('forbidden');
    expect(await reader.admin.getScopeRecord(staff, t, dest)).toBeUndefined();
    expect(log.filter((line) => line.startsWith('substrat.stage-page') || line.startsWith('substrat.commit-stage'))).toEqual([]);
  });

  // #2213: a failed start is retried without starting the runners that already did, and
  // close stops every runner even when one stop throws.
  // #2266: a close while the first start is in flight waits for it; no runner starts after it.
  it('a close during the first start leaves no runner started after it', async () => {
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const runner = (name: string, held?: Promise<void>): ScopeStoreRunner => ({
      driver: 'counter',
      async start() {
        log.push(`start ${name}`);
        await held;
      },
      async stop() {
        log.push(`stop ${name}`);
      },
      async invoke() {
        return { result: 0 };
      },
    });
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      scopeStores: { vertical: 'docs', runners: [{ binding: 'GRAPH', runner: runner('A', gate) }, { binding: 'OTHER', runner: runner('B') }] },
    });
    const { t, s } = await recorded(host);
    const opening = withStoreProofs(host).getScopeStore(principal, t, s, 'GRAPH');
    // The first start is in flight once A has been asked.
    while (log.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    const closing = host.close();
    release();
    await expect(opening).rejects.toThrow(/stopping/);
    await closing;
    expect(log).toEqual(['start A', 'stop A', 'stop B']);
  });

  it('a retried start does not start a runner twice, and close stops every runner', async () => {
    const log: string[] = [];
    let failStart = 1;
    const runner = (name: string, opts: { failStart?: boolean; failStop?: boolean } = {}): ScopeStoreRunner => ({
      driver: 'counter',
      async start() {
        log.push(`start ${name}`);
        if (opts.failStart && failStart-- > 0) throw new Error(`${name} start broke`);
      },
      async stop() {
        log.push(`stop ${name}`);
        if (opts.failStop) throw new Error(`${name} stop broke`);
      },
      async invoke() {
        return { result: 7 };
      },
    });
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      scopeStores: {
        vertical: 'docs',
        runners: [
          { binding: 'GRAPH', runner: runner('A', { failStop: true }) },
          { binding: 'OTHER', runner: runner('B', { failStart: true }) },
        ],
      },
    });
    const { cp, t, s } = await provisioned(host);
    const open = () => withStoreProofs(host, { via: cp }).getScopeStore(principal, t, s, 'GRAPH');
    await expect(open()).rejects.toThrow(/B start broke/);
    expect(await (await open()).invoke('read')).toBe(7);
    await open();
    expect(log).toEqual(['start A', 'start B', 'start B']);
    await expect(host.close()).rejects.toThrow(/A stop broke/);
    expect(log.slice(3)).toEqual(['stop A', 'stop B']);
  });

  it('a direct binding with no vertical answers unavailable, not a raw error', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, scopeStores: { transport: 'binding' } });
    const refusal = await withStoreProofs(host).getScopeStore(principal, tenantId.parse(ulid()), scopeId.parse(ulid()), 'GRAPH').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(refusal)).toBe('unavailable');
    expect((refusal as Error).message).toMatch(/scopeStores.vertical/);
  });

  it('a body that is not the envelope is a store error, and a 5xx body is not forwarded', async () => {
    const { host, t, a } = await world();
    const store = await withStoreProofs(host).getScopeStore(principal, t, a, 'GRAPH');
    const plain = await store.invoke('plain').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(plain)).toBe('unavailable');
    expect((plain as { storeCode?: string }).storeCode).toBe('substrat.bad_envelope');
    const failed = await store.invoke('fail').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect((failed as { storeCode?: string }).storeCode).toHaveLength(64);
    expect((failed as { storeBody?: unknown }).storeBody).toBeUndefined();
  });

  it('a result on a non-2xx is a bad envelope, as on the platform hop (#2810)', async () => {
    const { host, t, a } = await world();
    const store = await withStoreProofs(host).getScopeStore(principal, t, a, 'GRAPH');
    const refusal = await store.invoke('result-on-500').then(
      () => undefined,
      (err: unknown) => err,
    );
    expect((refusal as { storeCode?: string }).storeCode).toBe('substrat.bad_envelope');
  });
});
