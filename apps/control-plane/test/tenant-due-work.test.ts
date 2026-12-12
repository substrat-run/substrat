import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CloudflareScopeHost,
  ControlPlaneDO,
  TENANT_DUE_INDEX_NAME,
  tenantDueWorkName,
  type TenantDueCoverageReport,
  type TenantDueNudgeReport,
  type TenantDueIndexDo,
  type TenantDueItem,
  type TenantDueWorkDo,
} from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import worker, { TenantDueWorkDO } from '../src/worker.js';
import { GAUGE_HANDOFF_FRESH_MS } from '../src/constants.js';
import { warmControlPlane } from './do-warmup.js';

const actor = platformActorId.parse(ulid());
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const lapsed = () => new Date(Date.now() - 60_000).toISOString();
const pass = (bindings: object) => worker.scheduled({} as ScheduledController, { ...env, ...bindings } as never);

function ownerOf(tenant: string) {
  const ns = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
  return ns.get(ns.idFromName(tenantDueWorkName(tenant)));
}

function captureHandoffs() {
  const handoffs = new Map<string, TenantDueItem[]>();
  return {
    handoffs,
    TENANT_DUE_WORK: {
      idFromName: (name: string) => name,
      get: () => ({
        ensure: async (tenant: string, items: TenantDueItem[]) => {
          handoffs.set(tenant, [...(handoffs.get(tenant) ?? []), ...items]);
          return { held: 0, started: items.length, overdue: 0 };
        },
      }),
    },
  };
}

async function fire(tenant: string, items: TenantDueItem[], bindings: object) {
  expect(items.length).toBeGreaterThan(0);
  await runInDurableObject(ownerOf(tenant), async (_instance, state) => {
    // Deliver the pass's handoff and fire the alarm in one turn, so the real timer cannot
    // race the assertions or pick up the test pool's default switches.
    const owner = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
    await owner.ensure(tenant, items);
    expect(await state.storage.getAlarm()).not.toBeNull();
    await state.storage.setAlarm(Date.now() + 60_000);
    await owner.alarm();
  });
}

async function provision(preview: boolean, expiresAt?: string) {
  const h = host();
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await h.admin.createTenant(actor, { id: t, slug: `due-${t.toLowerCase()}`, name: 'Due work' });
  await h.provisionScope(actor, {
    tenantId: t, scopeId: s,
    ...(preview ? { kind: 'preview', expiresAt: expiresAt ?? lapsed() } : {}),
  });
  await h.admin.activateScope(actor, t, s);
  return { h, t, s };
}

describe('K-69 tenant due work', () => {
  beforeAll(async () => { await warmControlPlane(env.CONTROL_PLANE); });

  it('can require one tenant’s index acknowledgement before arming, and resumes arm-first on rollback', async () => {
    const pilot = ulid();
    const other = ulid();
    const dueAt = Date.now() + 60 * 60_000;
    const due = (tenant: string): TenantDueItem[] => [{ kind: 'tenant', unit: tenant, dueAt }];
    const notes: { tenant: string; stamp: number; earliestAt: number | null }[] = [];
    let up = false;
    const bindings = {
      ...env,
      REAP_OWNER: 'tenant',
      TENANT_DUE_INDEX_NOTES: 'on',
      TENANT_DUE_INDEX_NOTE_FIRST_TENANT: pilot,
      TENANT_DUE_INDEX: {
        idFromName: (name: string) => name,
        get: () => ({
          note: async (tenant: string, stamp: number, earliestAt: number | null) => {
            notes.push({ tenant, stamp, earliestAt });
            if (!up) throw new Error('test index unavailable');
            return 'kept';
          },
        }),
      },
    };

    await runInDurableObject(ownerOf(other), async (_instance, state) => {
      await new TenantDueWorkDO(state, bindings as never).ensure(other, due(other));
      expect(await state.storage.getAlarm()).toBe(dueAt);
    });
    await runInDurableObject(ownerOf(pilot), async (_instance, state) => {
      const owner = new TenantDueWorkDO(state, bindings as never);
      expect((await owner.ensure(pilot, due(pilot))).started).toBe(1);
      expect(await state.storage.getAlarm()).toBeNull();
      expect(notes.filter((note) => note.tenant === pilot)).toHaveLength(2);

      up = true;
      await owner.ensure(pilot, due(pilot));
      expect(await state.storage.getAlarm()).toBe(dueAt);
      const old = await state.storage.get<{ stamp: number }>('noted');
      expect(old?.stamp).toBe(notes.at(-1)?.stamp);

      up = false;
      await state.storage.deleteAlarm();
      // Old coverage cannot arm this pilot while it cannot confirm the index's current contents.
      await new TenantDueWorkDO(state, bindings as never).ensure(pilot, due(pilot));
      expect(await state.storage.getAlarm()).toBeNull();

      const rolledBack = new TenantDueWorkDO(state, { ...bindings, TENANT_DUE_INDEX_NOTE_FIRST_TENANT: '' } as never);
      await rolledBack.ensure(pilot, due(pilot));
      expect(await state.storage.getAlarm()).toBe(dueAt);
      const floor = await state.storage.get<{ earliestAt: number; stamp: number }>('noted');
      expect(floor).toMatchObject({ earliestAt: Infinity });
      expect(floor!.stamp).toBeGreaterThan(old!.stamp);

      // Without the index feature itself, an explicit tenant selection also uses arm-first.
      const notesBefore = notes.length;
      await state.storage.deleteAlarm();
      await new TenantDueWorkDO(state, { ...bindings, TENANT_DUE_INDEX_NOTES: '' } as never).ensure(pilot, due(pilot));
      expect(await state.storage.getAlarm()).toBe(dueAt);
      expect(notes).toHaveLength(notesBefore);
    });
  });

  it('requires the index acknowledgement before arming for every tenant under `all`', async () => {
    const dueAt = Date.now() + 60 * 60_000;
    let up = false;
    const bindings = {
      ...env,
      REAP_OWNER: 'tenant',
      TENANT_DUE_INDEX_NOTES: 'on',
      TENANT_DUE_INDEX_NOTE_FIRST_TENANT: ' all ',
      TENANT_DUE_INDEX: {
        idFromName: (name: string) => name,
        get: () => ({
          note: async () => {
            if (!up) throw new Error('test index unavailable');
            return 'kept';
          },
        }),
      },
    };
    for (const tenant of [ulid(), ulid()]) {
      up = false;
      await runInDurableObject(ownerOf(tenant), async (_instance, state) => {
        const owner = new TenantDueWorkDO(state, bindings as never);
        await owner.ensure(tenant, [{ kind: 'tenant', unit: tenant, dueAt }]);
        expect(await state.storage.getAlarm()).toBeNull();
        up = true;
        await owner.ensure(tenant, [{ kind: 'tenant', unit: tenant, dueAt }]);
        expect(await state.storage.getAlarm()).toBe(dueAt);
      });
    }
  });

  it('hands a confirmed copy to the tenant alarm before returning from the directory move', async () => {
    const { h, t, s } = await provision(false);
    const other = await provision(false);
    const hostname = `app-${other.t.toLowerCase()}.example.com`;
    const moveId = ulid();
    await h.admin.recordScopeScriptCopy(actor, t, s, 'copy-source', moveId, { role: 'source' });
    await h.admin.recordScopeScriptCopy(actor, t, s, 'copy-destination', moveId, { role: 'destination' });

    const wipes: unknown[] = [];
    const bindings = {
      SCOPE_COPY_OWNER: 'tenant',
      PLATFORM_SECRET: 'test-secret',
      DISPATCH: {
        get: (ref: string) => ({
          fetch: async (url: string, init: RequestInit) => {
            expect(ref).toBe('copy-source');
            expect(new URL(url).pathname).toBe('/internal/wipe-carried');
            wipes.push(JSON.parse(String(init.body)));
            return Response.json({ wiped: true });
          },
        }),
      },
    };
    const items: TenantDueItem[] = [];
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, async (_instance, state) => {
      let received!: () => void;
      let finish!: () => void;
      const handoffStarted = new Promise<void>((resolve) => { received = resolve; });
      const acknowledgment = new Promise<void>((resolve) => { finish = resolve; });
      const routes = new Map<string, string>();
      const plane = new ControlPlaneDO(state, {
        ...env,
        ...bindings,
        ROUTES: {
          get: async (key: string) => routes.get(key) ?? null,
          put: async (key: string, value: string) => { routes.set(key, value); },
          delete: async (key: string) => { routes.delete(key); },
        },
        TENANT_DUE_WORK: {
          idFromName: (name: string) => name,
          get: (name: string) => ({
            ensure: async (tenant: string, due: TenantDueItem[]) => {
              received();
              await acknowledgment;
              expect(name).toBe(tenantDueWorkName(t));
              expect(tenant).toBe(t);
              items.push(...due);
            },
          }),
        },
      });
      await plane.settleRouteReadModel();
      let answered = false;
      const moved = Promise.resolve(plane.setScopeServingRef(s, 'copy-destination', 0, {
        moveId, source: 'eligible', sourceMarker: { loadStamp: 'initial', revision: '1' },
      })).then((result) => {
        answered = true;
        return result;
      });

      await handoffStarted;
      await Promise.resolve();
      try {
        expect(answered).toBe(false);
        plane.upsertHostname({
          hostname, tenantId: other.t, scopeId: other.s, verticalSlug: null,
          surface: 'app', region: null, canonical: true, createdAt: new Date().toISOString(),
        });
        expect(plane.setHostnameStatus(hostname, 'active', null)).toBe(true);
        await plane.settleRouteReadModel();
        expect(JSON.parse(routes.get(`route/v1/h/${hostname}`) ?? 'null')).toMatchObject({
          tenant_id: other.t, scope_id: other.s,
        });
        expect(answered).toBe(false);
      } finally {
        finish();
        expect(await moved).toBe(true);
      }
    });

    const copies = () => h.admin.listScopeScriptCopies(actor, { tenantId: t, scopeId: s });
    expect(await copies()).toContainEqual(expect.objectContaining({ scriptRef: 'copy-source', state: 'eligible' }));
    await fire(t, items, bindings);
    expect(await copies()).toContainEqual(expect.objectContaining({ scriptRef: 'copy-source', state: 'done' }));
    expect(wipes).toEqual([expect.objectContaining({ scopeId: s, expectLoadStamp: 'initial', expectRevision: '1' })]);
  });

  it('leaves a due snapshot and expired copy lease to their respective owner alarms', async () => {
    const preview = await provision(true);
    const copy = await provision(false);
    const move = ulid();
    await copy.h.admin.recordScopeScriptCopy(actor, copy.t, copy.s, 'copy-destination', move, {
      role: 'destination', loadStamp: 'initial', leaseMs: 0,
    });
    const copies = () => copy.h.admin.listScopeScriptCopies(actor, { tenantId: copy.t, scopeId: copy.s });
    const record = () => preview.h.admin.getScopeRecord(actor, preview.t, preview.s);
    const wipes: unknown[] = [];
    const bindings = {
      REAP_OWNER: 'tenant',
      SCOPE_COPY_OWNER: 'tenant',
      PLATFORM_SECRET: 'test-secret',
      DISPATCH: {
        get: (ref: string) => ({
          fetch: async (url: string, init: RequestInit) => {
            expect(ref).toBe('copy-destination');
            expect(new URL(url).pathname).toBe('/internal/wipe-carried');
            wipes.push(JSON.parse(String(init.body)));
            return Response.json({ wiped: true });
          },
        }),
      },
    };

    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    expect(await record()).toBeDefined();
    expect(wipes).toEqual([]);
    expect(await copies()).toEqual([expect.objectContaining({ state: 'pending', moveId: move })]);

    await fire(preview.t, handoffs.get(preview.t) ?? [], bindings);
    expect(await record()).toBeUndefined();
    expect(await copies()).toEqual([expect.objectContaining({ state: 'pending' })]);

    await fire(copy.t, handoffs.get(copy.t) ?? [], bindings);
    expect(await copies()).toEqual([expect.objectContaining({ state: 'done' })]);
    expect(wipes).toEqual([expect.objectContaining({ scopeId: copy.s, expectLoadStamp: 'initial' })]);
    handoffs.clear();
    await pass({ ...bindings, TENANT_DUE_WORK });
    expect(handoffs.has(copy.t)).toBe(false);
    expect(handoffs.has(preview.t)).toBe(false);
    expect(wipes).toHaveLength(1);
    for (const t of [preview.t, copy.t]) {
      await runInDurableObject(ownerOf(t), async (_instance, state) => {
        expect(await state.storage.getAlarm()).toBeNull();
      });
    }
  });

  it('keeps renewed, pinned and future previews after a stale alarm', async () => {
    const future = new Date(Date.now() + 30 * 60_000).toISOString();
    const renewed = await provision(true);
    const pinned = await provision(true);
    const early = await provision(true, future);
    const bindings = { REAP_OWNER: 'tenant' };

    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    await renewed.h.admin.setScopeExpiresAt(actor, renewed.t, renewed.s, future);
    await pinned.h.admin.setScopeExpiresAt(actor, pinned.t, pinned.s, null);

    for (const { h, t, s } of [renewed, pinned, early]) {
      await fire(t, handoffs.get(t) ?? [], bindings);
      expect(await h.admin.getScopeRecord(actor, t, s)).toBeDefined();
    }
    await runInDurableObject(ownerOf(pinned.t), async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });
    for (const { t } of [renewed, early]) {
      await runInDurableObject(ownerOf(t), async (_instance, state) => {
        expect(await state.storage.getAlarm()).toBe(Date.parse(future));
      });
    }
  });

  it('keeps a failed copy claim and arms a retry', async () => {
    const { h, t, s } = await provision(false);
    const move = ulid();
    await h.admin.recordScopeScriptCopy(actor, t, s, 'copy-destination', move, {
      role: 'destination', loadStamp: 'initial', leaseMs: 0,
    });
    const copies = () => h.admin.listScopeScriptCopies(actor, { tenantId: t });
    const bindings = { SCOPE_COPY_OWNER: 'tenant', PLATFORM_SECRET: 'test-secret', DISPATCH: {} };
    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    await fire(t, handoffs.get(t) ?? [], bindings);

    expect(await copies()).toEqual([expect.objectContaining({ state: 'pending', moveId: move })]);
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeGreaterThan(Date.now());
    });
  });

  it("finishes a deleting tenant's parent and child in one alarm", async () => {
    const { h, t, s: parentScopeId } = await provision(false);
    const child = scopeId.parse(ulid());
    await h.provisionScope(actor, { tenantId: t, scopeId: child });
    await h.admin.activateScope(actor, t, child);
    // Hosted child types are declared by the vertical. Seed the link the module-less
    // control plane uses for archival and reaping.
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec("UPDATE scopes SET parent_scope_id = ?, scope_type = 'child' WHERE scope_id = ?", parentScopeId, child);
    });
    await h.admin.setTenantStatus(actor, t, 'deleting');
    const bindings = { REAP_OWNER: 'tenant', TENANT_RETENTION_DAYS: '0' };
    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    expect((await h.admin.getTenant(actor, t))?.status).toBe('deleting');
    await fire(t, handoffs.get(t) ?? [], bindings);
    expect((await h.admin.getTenant(actor, t))?.status).toBe('reaped');
    expect((await h.admin.getScopeRecord(actor, t, parentScopeId))?.status).toBe('reaped');
    expect((await h.admin.getScopeRecord(actor, t, child))?.status).toBe('reaped');
  });

  it("takes a custom domain's issuance steps on its tenant's alarm, not the pass (#3540)", async () => {
    const { h, t, s } = await provision(false);
    const name = `shop-${t.toLowerCase()}.example.com`;
    await h.admin.bindHostname(actor, { hostname: name, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
    const asked: string[] = [];
    let validated = false;
    const result = { id: 'ch_due', hostname: name, status: validated ? 'active' : 'pending', ssl: { status: 'pending_validation' } };
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith('https://api.cloudflare.com/client/v4/zones/test-zone/custom_hostnames')) return realFetch(input, init);
      asked.push(`${init?.method ?? 'GET'} ${url.endsWith('/ch_due') ? 'ch_due' : 'zone'}`);
      const ch = validated ? { ...result, status: 'active', ssl: { status: 'active' } } : result;
      return Response.json({ success: true, result: ch, errors: [] });
    }) as typeof fetch;
    const bindings = { HOSTNAME_OWNER: 'tenant', CF_API_TOKEN: 'test-token', CF_SAAS_ZONE_ID: 'test-zone', PLATFORM_BASE_DOMAINS: 'substrat.run' };
    const row = async () => (await h.admin.listHostnames(actor, { tenantId: t })).find((r) => r.hostname === name);
    // Each run as if its time had come: the pass hands over the old quarter hour, the create a minute.
    const due = (items: TenantDueItem[]) => items.map((i) => ({ ...i, dueAt: Date.now() - 1 }));
    try {
      const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
      await pass({ ...bindings, TENANT_DUE_WORK });
      expect(asked).toEqual([]);
      const handed = handoffs.get(t) ?? [];
      expect(handed).toEqual([expect.objectContaining({ kind: 'hostname', unit: name })]);

      await fire(t, due(handed), bindings);
      expect(asked).toEqual(['POST zone']);
      expect(await row()).toMatchObject({ status: 'verifying', customHostnameId: 'ch_due' });

      validated = true;
      await fire(t, due(handed), bindings);
      expect(asked).toEqual(['POST zone', 'GET ch_due']);
      expect(await row()).toMatchObject({ status: 'active' });
      await runInDurableObject(ownerOf(t), async (_instance, state) => {
        expect(await state.storage.getAlarm()).toBeNull();
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("unbinds an archived scope's hostname on its tenant's alarm, armed by the archive, not the pass (#3540)", async () => {
    const { h, t, s } = await provision(false);
    const name = `gone-${t.toLowerCase()}.example.com`;
    await h.admin.bindHostname(actor, { hostname: name, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
    await h.admin.setHostnameIssuance(actor, name, { status: 'active', customHostnameId: 'ch_gone', validationRecords: [] });
    const released: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).startsWith('https://api.cloudflare.com/client/v4/zones/test-zone/custom_hostnames')) return realFetch(input, init);
      released.push(`${init?.method ?? 'GET'} ${String(input).split('/').pop()}`);
      return Response.json({ success: true, result: { id: 'ch_gone' }, errors: [] });
    }) as typeof fetch;
    const bindings = { HOSTNAME_OWNER: 'tenant', CF_API_TOKEN: 'test-token', CF_SAAS_ZONE_ID: 'test-zone', PLATFORM_BASE_DOMAINS: 'substrat.run' };
    const row = async () => (await h.admin.listHostnames(actor, { tenantId: t })).find((r) => r.hostname === name);
    const armed = { kind: 'hostname', unit: name, dueAt: expect.any(Number) };
    try {
      const write = captureHandoffs();
      const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
      await runInDurableObject(directory, async (_instance, state) => {
        const owned = new ControlPlaneDO(state, { ...env, ...bindings, TENANT_DUE_WORK: write.TENANT_DUE_WORK } as never);
        expect((await owned.archiveScopeFamilyOrRefusal(t, s, ['active'], 'archiveScope')).ok).toBe(true);
        // Armed after the archive answered, so it is waited for here.
        await vi.waitFor(() => expect(write.handoffs.has(t)).toBe(true));
      });
      expect(write.handoffs.get(t)).toEqual([armed]);

      // The pass unbinds nothing; it only checks that the alarm holds it.
      const check = captureHandoffs();
      await pass({ ...bindings, TENANT_DUE_WORK: check.TENANT_DUE_WORK });
      expect(check.handoffs.get(t)).toEqual([armed]);
      expect(await row()).toBeDefined();

      await fire(t, write.handoffs.get(t)!.map((i) => ({ ...i, dueAt: Date.now() - 1 })), bindings);
      expect(released).toEqual(['DELETE ch_gone']);
      expect(await row()).toBeUndefined();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("heals a platform hostname on its tenant's alarm, not the pass, apart from issuance (#3540)", async () => {
    const { h, t, s } = await provision(false);
    const name = `app-${t.toLowerCase()}.substrat.run`;
    await h.admin.bindHostname(actor, { hostname: name, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
    // The #423 relic: a mint given custom issuance while PLATFORM_BASE_DOMAINS was unset.
    await h.admin.setHostnameIssuance(actor, name, {
      status: 'verifying',
      customHostnameId: 'ch_relic',
      validationRecords: [{ type: 'hostname', name, value: 'cname.substrat.run', status: 'pending' }],
    });
    const released: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith('https://api.cloudflare.com/client/v4/zones/test-zone/custom_hostnames')) return realFetch(input, init);
      if (url.endsWith('/ch_relic')) released.push(init?.method ?? 'GET');
      return Response.json({ success: true, result: { id: 'ch_relic' }, errors: [] });
    }) as typeof fetch;
    const bindings = { HOSTNAME_HEAL_OWNER: 'tenant', CF_API_TOKEN: 'test-token', CF_SAAS_ZONE_ID: 'test-zone', PLATFORM_BASE_DOMAINS: 'substrat.run' };
    const row = async () => (await h.admin.listHostnames(actor, { tenantId: t })).find((r) => r.hostname === name);
    try {
      const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
      await pass({ ...bindings, TENANT_DUE_WORK });
      expect(released).toEqual([]);
      expect(await row()).toMatchObject({ status: 'verifying', customHostnameId: 'ch_relic' });
      const handed = handoffs.get(t) ?? [];
      expect(handed).toEqual([expect.objectContaining({ kind: 'hostname-heal', unit: name })]);

      await fire(t, handed.map((i) => ({ ...i, dueAt: Date.now() - 1 })), bindings);
      expect(released).toEqual(['DELETE']);
      expect(await row()).toMatchObject({ status: 'active', customHostnameId: null, validationRecords: [] });
      await runInDurableObject(ownerOf(t), async (_instance, state) => {
        expect(await state.storage.getAlarm()).toBeNull();
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("retries a failed lifecycle delivery on its tenant's alarm, not the pass (#3540)", async () => {
    const { h, t, s } = await provision(false);
    const ref = `lifecycle-due-${s.toLowerCase()}`;
    await h.admin.suspendScope(actor, t, s); // this test host delivers nothing: the directory alone moves
    // A served scope whose suspend did not land, and whose handoff was lost: the failure row the
    // delivery leaves (#3119), with its back-off over.
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec("UPDATE scopes SET vertical = 'todo', serving_ref = ? WHERE scope_id = ?", ref, s);
      state.storage.sql.exec(
        `INSERT INTO scope_lifecycle_failures (scope_id, wanted, deployment, error, failures, first_at, retry_at)
         VALUES (?, 'suspended/active@0.1.0', ?, 'deployment unreachable', 1, ?, ?)`,
        s, `${ref}|`, lapsed(), lapsed(),
      );
    });
    const delivered: string[] = [];
    const bindings = {
      LIFECYCLE_OWNER: 'tenant',
      PLATFORM_SECRET: 'test-secret',
      DISPATCH: {
        get: (script: string) => ({
          fetch: async (url: string, init: RequestInit) => {
            if (script !== ref || new URL(url).pathname !== '/internal/lifecycle') return new Response('not here', { status: 404 });
            const body = JSON.parse(String(init.body)) as { scopeId: string; lifecycle: { scope: string } };
            delivered.push(`${body.scopeId}:${body.lifecycle.scope}`);
            return Response.json({ applied: true, changed: true, lifecycle: body.lifecycle, tenantRecorded: true });
          },
        }),
      },
    };
    const failure = () =>
      runInDurableObject(directory, (_instance, state) =>
        state.storage.sql.exec('SELECT failures FROM scope_lifecycle_failures WHERE scope_id = ?', s).toArray()[0]);

    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    expect(delivered).toEqual([]);
    const handed = handoffs.get(t) ?? [];
    expect(handed).toEqual([expect.objectContaining({ kind: 'lifecycle', unit: s })]);

    await fire(t, handed, bindings);
    expect(delivered).toEqual([`${s}:suspended`]);
    expect(await failure()).toBeUndefined();
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it("takes a scope's storage reading on its tenant's alarm, not the pass, and drops a handoff gone stale (#3540)", async () => {
    const { h, t, s } = await provision(false);
    const ref = `gauge-due-${s.toLowerCase()}`;
    // Resting: the gauge reads a suspended scope on every pass that finds it due, with no drain.
    await h.admin.suspendScope(actor, t, s);
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec("UPDATE scopes SET vertical = 'todo', serving_ref = ? WHERE scope_id = ?", ref, s);
    });
    const asked: string[] = [];
    const bindings = {
      STORAGE_GAUGE_OWNER: 'tenant',
      PLATFORM_SECRET: 'test-secret',
      DISPATCH: {
        get: (script: string) => ({
          fetch: async (url: string) => {
            const path = new URL(url).pathname;
            if (script !== ref || !path.endsWith('-size')) return new Response('not here', { status: 404 });
            asked.push(path);
            return Response.json({ bytes: path === '/internal/database-size' ? 8192 : 0 });
          },
        }),
      },
    };
    const samples = async () => (await h.admin.listScopeStorage!(actor, { scopeId: s })).map((x) => x.bytes);

    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    expect(asked).toEqual([]);
    expect(await samples()).toEqual([]);
    const handed = (handoffs.get(t) ?? []).filter((i) => i.kind === 'gauge');
    expect(handed).toEqual([expect.objectContaining({ kind: 'gauge', unit: s })]);

    // A row the alarm reaches long after the pass woke the scope is dropped unread.
    await fire(t, handed.map((i) => ({ ...i, dueAt: Date.now() - GAUGE_HANDOFF_FRESH_MS - 60_000 })), bindings);
    expect(asked).toEqual([]);
    expect(await samples()).toEqual([]);

    await fire(t, handed, bindings);
    expect(asked).toContain('/internal/database-size');
    expect(await samples()).toEqual([8192]);
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it("makes a scope's orphan-attachment visit on its tenant's alarm, not the pass (#3540)", async () => {
    const { h, t, s } = await provision(false);
    const ref = `orphans-due-${s.toLowerCase()}`;
    // The visit asks the directory which version the scope runs, so the app must be on record.
    const app = `orphans-${s.toLowerCase().slice(-10)}`;
    await h.admin.registerVertical(actor, { slug: app, name: 'Orphans', source: 'cli', ownerTenant: t });
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec("UPDATE scopes SET vertical = ?, vertical_version_id = 'v-1', serving_ref = ? WHERE scope_id = ?", app, ref, s);
    });
    const asked: boolean[] = [];
    const bindings = {
      ORPHAN_ATTACHMENT_SWEEP: 'dry-run',
      ORPHAN_ATTACHMENT_SWEEP_BATCH: '100000',
      ORPHAN_ATTACHMENT_OWNER: 'tenant',
      PLATFORM_SECRET: 'test-secret',
      DISPATCH: {
        get: (script: string) => ({
          fetch: async (url: string, init: RequestInit) => {
            if (script !== ref || new URL(url).pathname !== '/internal/attachment-sweep') return new Response('not here', { status: 404 });
            const body = JSON.parse(String(init.body)) as { dryRun: boolean; expectedVersionId: string };
            expect(body.expectedVersionId).toBe('v-1');
            asked.push(body.dryRun);
            return Response.json({ listed: 2, candidates: 1, orphans: 1, deleted: 0, keys: ['a/orphan'], dryRun: body.dryRun });
          },
        }),
      },
    };
    const rows = () => h.admin.auditLog(actor, { scopeId: s, action: 'sweepOrphanAttachments' });

    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    expect(asked).toEqual([]);
    expect(await rows()).toEqual([]);
    const handed = (handoffs.get(t) ?? []).filter((i) => i.kind === 'orphans');
    expect(handed).toEqual([expect.objectContaining({ kind: 'orphans', unit: s })]);

    await fire(t, handed, bindings);
    expect(asked).toEqual([true]);
    expect(await rows()).toEqual([expect.objectContaining({ scopeId: s, after: expect.objectContaining({ dryRun: true, orphans: 1, keys: ['a/orphan'] }) })]);
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it("reads the index before the reap handoff and logs which of the check's rescues it covered (#3540)", async () => {
    const covered = await provision(true);
    const missed = await provision(true);
    const bindings = { REAP_OWNER: 'tenant' };
    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    // Each object holds its reap and has lost its alarm. The index was told about one of them only.
    for (const t of [covered.t, missed.t]) {
      await runInDurableObject(ownerOf(t), async (_instance, state) => {
        const owner = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
        await owner.ensure(t, handoffs.get(t) ?? []);
        await state.storage.deleteAlarm();
      });
    }
    const indexNs = Reflect.get(env, 'TENANT_DUE_INDEX') as DurableObjectNamespace;
    const index = indexNs.get(indexNs.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;
    await index.note(covered.t, 1, Math.min(...(handoffs.get(covered.t) ?? []).map((i) => i.dueAt)));

    const log = vi.spyOn(console, 'log');
    const lines = () => log.mock.calls
      .map(([line]) => (typeof line === 'string' && line.includes('"tenantDueIndex"') ? JSON.parse(line) : null))
      .filter((line): line is TenantDueCoverageReport & { tenantDueIndex: string; site: string } => line !== null);
    try {
      // Switch unset: the index is neither read nor reported on.
      await pass({ ...bindings, TENANT_DUE_WORK: captureHandoffs().TENANT_DUE_WORK });
      expect(lines()).toEqual([]);

      // On: the objects see the switch the pass sees, as one deployment's do, so each `ensure` notes its
      // object as it leaves. Only a read taken before the handoff still sees the missed tenant absent.
      const on = { ...bindings, TENANT_DUE_INDEX_NOTES: 'on' };
      const work = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
      await pass({
        ...on,
        TENANT_DUE_WORK: {
          idFromName: (name: string) => name,
          get: (name: string) => ({
            ensure: (tenant: string, items: TenantDueItem[]) =>
              runInDurableObject(work.get(work.idFromName(name)), (_instance, state) =>
                new TenantDueWorkDO(state, { ...env, ...on } as never).ensure(tenant, items)),
          }),
        },
      });
      expect((await index.rows([missed.t]))[0]).toMatchObject({ tenantId: missed.t, earliestAt: expect.any(Number) });
      const reap = lines().find((line) => line.site === 'reap');
      expect(reap).toMatchObject({ tenantDueIndex: 'coverage', site: 'reap' });
      expect(reap!.covered).toBeGreaterThanOrEqual(1);
      expect(reap!.named).toContainEqual(expect.objectContaining({ tenantId: missed.t, verdict: 'missed', indexedAt: 'absent' }));
      expect(reap!.named.map((n) => n.tenantId)).not.toContain(covered.t);
    } finally {
      log.mockRestore();
    }
  });

  it('nudges a tenant the index lists, leaves one it never heard of to the reserve pass, and does neither with the switch off (#3540)', async () => {
    const H = 60 * 60_000;
    const reap = { REAP_OWNER: 'tenant' };
    // A lapsed preview: the directory owes its reap, so the reserve pass's handoff check finds it.
    const missed = await provision(true);
    const { handoffs, TENANT_DUE_WORK: capture } = captureHandoffs();
    await pass({ ...reap, TENANT_DUE_WORK: capture });
    const missedItems = handoffs.get(missed.t) ?? [];
    expect(missedItems.length).toBeGreaterThan(0);
    // A tenant the directory owes nothing: only the index can name it, so only the nudge can reach it.
    const listed = tenantId.parse(ulid());
    const listedDue = Date.now() - 2 * H;
    const indexNs = Reflect.get(env, 'TENANT_DUE_INDEX') as DurableObjectNamespace;
    const index = indexNs.get(indexNs.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;
    await index.note(listed, 1, listedDue);

    /** Both objects hold their work with the alarm lost; the index holds the listed one only. */
    const loseAlarms = async () => {
      await runInDurableObject(ownerOf(listed), async (_instance, state) => {
        await state.storage.put('tenant', listed);
        await state.storage.put(`row:tenant:${listed}`, { kind: 'tenant', unit: listed, dueAt: listedDue, nextAt: listedDue, attempts: 0, generation: 1 });
        await state.storage.deleteAlarm();
      });
      await runInDurableObject(ownerOf(missed.t), async (_instance, state) => {
        await new TenantDueWorkDO(state, { ...env, ...reap } as never).ensure(missed.t, missedItems);
        await state.storage.deleteAlarm();
      });
    };
    /** The deployment's objects, seeing the switches the pass sees; which tenants each kind of call reached. */
    const objects = (bindings: object) => {
      const work = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
      const reached = { rechecked: new Set<string>(), ensured: new Set<string>() };
      const within = <T,>(name: string, call: (owner: TenantDueWorkDo) => Promise<T>) =>
        runInDurableObject(work.get(work.idFromName(name)), (_instance, state) =>
          call(new TenantDueWorkDO(state, { ...env, ...bindings } as never)));
      return {
        reached,
        TENANT_DUE_WORK: {
          idFromName: (name: string) => name,
          get: (name: string) => ({
            ensure: (tenant: string, items: TenantDueItem[]) => {
              reached.ensured.add(tenant);
              return within(name, (owner) => owner.ensure(tenant, items));
            },
            recheck: (tenant: string) => {
              reached.rechecked.add(tenant);
              return within(name, (owner) => owner.recheck(tenant));
            },
          }),
        },
      };
    };
    const log = vi.spyOn(console, 'log');
    type Line = Partial<TenantDueCoverageReport & TenantDueNudgeReport> & { site?: string; lag?: unknown };
    const lines = (kind: string): Line[] => log.mock.calls
      .map(([line]) => (typeof line === 'string' && line.includes(`"tenantDueIndex":"${kind}"`) ? (JSON.parse(line) as Line) : null))
      .filter((line): line is Line => line !== null);
    // The evidence the passes leave in the index (#3540): two UTC days, so a run across midnight still reads it.
    const evidence = () => index.evidence({
      since: new Date(Date.now() - 24 * H).toISOString().slice(0, 10),
      until: new Date().toISOString().slice(0, 10),
    });
    try {
      // Off: no nudge runs and the index is not touched; the reserve pass rescues what it always did.
      await loseAlarms();
      const off = objects(reap);
      const before = await evidence();
      await pass({ ...reap, TENANT_DUE_WORK: off.TENANT_DUE_WORK });
      expect(await evidence()).toEqual(before);
      expect([...off.reached.rechecked]).toEqual([]);
      expect(off.reached.ensured.has(missed.t)).toBe(true);
      expect(lines('nudge')).toEqual([]);
      expect(lines('coverage')).toEqual([]);
      expect(await index.rows([listed])).toEqual([{ tenantId: listed, earliestAt: listedDue, stamp: 1 }]);
      await runInDurableObject(ownerOf(listed), async (_instance, state) => {
        expect(await state.storage.getAlarm()).toBeNull();
      });

      // On: the nudge, at the head of the pass, re-checks the listed tenant, which arms it and notes it
      // afresh. The reserve never sees that tenant, and is still what reaches the one the index missed.
      await loseAlarms();
      log.mockClear();
      const on = { ...reap, TENANT_DUE_INDEX_NOTES: 'on' };
      const live = objects(on);
      await pass({ ...on, TENANT_DUE_WORK: live.TENANT_DUE_WORK });
      expect(live.reached.rechecked.has(listed)).toBe(true);
      // Both lines are kept in the index as well: the nudge's tally, and the reserve's rescue it did not cover.
      const after = await evidence();
      expect((after.totals['nudge']?.['reports'] ?? 0) - (before.totals['nudge']?.['reports'] ?? 0)).toBe(1);
      expect((after.totals['nudge']?.['armed'] ?? 0) - (before.totals['nudge']?.['armed'] ?? 0)).toBeGreaterThanOrEqual(1);
      expect(after.reserve.missed - before.reserve.missed).toBeGreaterThanOrEqual(1);
      expect(after.named).toContainEqual(expect.objectContaining({ source: 'reap', tenantId: missed.t, verdict: 'missed', indexedAt: 'absent' }));
      expect(after.named.map((n) => n.tenantId)).not.toContain(listed);
      expect(live.reached.rechecked.has(missed.t)).toBe(false);
      expect(live.reached.ensured.has(listed)).toBe(false);
      const [nudge] = lines('nudge');
      expect(nudge).toMatchObject({ lag: { overdue: expect.any(Number) }, truncated: false });
      expect(nudge!.armed).toBeGreaterThanOrEqual(1);
      expect(nudge!.failedTenantIds).not.toContain(listed);
      expect((await index.rows([listed]))[0]!.stamp).toBeGreaterThan(1);

      expect(live.reached.ensured.has(missed.t)).toBe(true);
      const reapCoverage = lines('coverage').find((line) => line.site === 'reap');
      expect(reapCoverage!.named).toContainEqual(expect.objectContaining({ tenantId: missed.t, verdict: 'missed', indexedAt: 'absent' }));
    } finally {
      log.mockRestore();
    }
  });

  describe('the tenant and scoped copy probes (#3540)', () => {
    const DAY_MS = 86_400_000;
    const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
    const index = () => {
      const ns = Reflect.get(env, 'TENANT_DUE_INDEX') as DurableObjectNamespace;
      return ns.get(ns.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;
    };
    /** The probe's receipts for `tenants`, as staff read them back at `GET /tenant-due/evidence`. */
    async function receipts(tenants: readonly string[]) {
      const now = Date.now();
      const read = await index().evidence({ since: dayOf(now - DAY_MS), until: dayOf(now) });
      return read.named
        .filter((n) => tenants.includes(n.tenantId) && n.source.startsWith('copy-'))
        .map(({ source, tenantId, verdict, firstAt, lastAt, times }) => ({ source, tenantId, verdict, firstAt, lastAt, times }));
    }
    /** A wipe for any script, recorded: the pass sweeps the whole ledger, other cases' copies included. */
    function wipeRecorder() {
      const wipes: { ref: string; scopeId: string }[] = [];
      const DISPATCH = {
        get: (ref: string) => ({
          fetch: async (url: string, init: RequestInit) => {
            if (new URL(url).pathname !== '/internal/wipe-carried') return new Response(null, { status: 404 });
            wipes.push({ ref, scopeId: (JSON.parse(String(init.body)) as { scopeId: string }).scopeId });
            return Response.json({ wiped: true });
          },
        }),
      };
      return { wipes, DISPATCH };
    }
    /**
     * Each scope's source copy made eligible by a confirmed move in the directory, under `bindings`,
     * with what the directory handed to the tenants' objects captured instead of delivered.
     */
    async function moveAway(bindings: object, scopes: readonly { h: CloudflareScopeHost; t: string; s: string }[]) {
      const moves = new Map<string, string>();
      for (const { h, t, s } of scopes) {
        const moveId = ulid();
        moves.set(s, moveId);
        await h.admin.recordScopeScriptCopy(actor, tenantId.parse(t), scopeId.parse(s), 'copy-source', moveId, { role: 'source' });
        await h.admin.recordScopeScriptCopy(actor, tenantId.parse(t), scopeId.parse(s), 'copy-destination', moveId, { role: 'destination' });
      }
      const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
      const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
      await runInDurableObject(directory, async (_instance, state) => {
        const routes = new Map<string, string>();
        const plane = new ControlPlaneDO(state, {
          ...env,
          ...bindings,
          ROUTES: {
            get: async (key: string) => routes.get(key) ?? null,
            put: async (key: string, value: string) => { routes.set(key, value); },
            delete: async (key: string) => { routes.delete(key); },
          },
          TENANT_DUE_WORK,
        });
        for (const { s } of scopes) {
          expect(await plane.setScopeServingRef(s, 'copy-destination', 0, {
            moveId: moves.get(s)!, source: 'eligible', sourceMarker: { loadStamp: 'initial', revision: '1' },
          })).toBe(true);
        }
      });
      return handoffs;
    }
    const sourceState = async ({ h, t, s }: { h: CloudflareScopeHost; t: string; s: string }) =>
      (await h.admin.listScopeScriptCopies(actor, { tenantId: tenantId.parse(t), scopeId: scopeId.parse(s) }))
        .find((c) => c.scriptRef === 'copy-source')?.state;

    it("runs a named tenant's copy from its alarm before the pass, and leaves every other tenant's to the pass", async () => {
      const named = await provision(false);
      const other = await provision(false);
      const { wipes, DISPATCH } = wipeRecorder();
      const bindings = { SCOPE_COPY_OWNER_TENANTS: ` ${named.t}, `, PLATFORM_SECRET: 'test-secret', DISPATCH };

      const handoffs = await moveAway(bindings, [named, other]);
      // The directory hands over the named tenant's copy only.
      expect(handoffs.get(named.t)).toEqual([expect.objectContaining({ kind: 'copies', unit: named.t })]);
      expect(handoffs.has(other.t)).toBe(false);

      // A copies row for a tenant nobody named is dropped unrun by its object, as under the switch unset.
      await fire(other.t, [{ kind: 'copies', unit: other.t, dueAt: Date.now() }], bindings);
      expect(await sourceState(other)).toBe('eligible');

      // The named tenant's object acknowledges the handoff, and its alarm clears the copy.
      await fire(named.t, handoffs.get(named.t)!, bindings);
      expect(await sourceState(named)).toBe('done');
      expect(wipes.filter((w) => w.scopeId === named.s)).toEqual([{ ref: 'copy-source', scopeId: named.s }]);
      await runInDurableObject(ownerOf(named.t), async (_instance, state) => {
        expect(await state.storage.getAlarm()).toBeNull();
      });

      // The 15-minute pass, kept: it settles the tenant nobody named, and has nothing left of the named one's.
      const passAt = Date.now();
      await pass(bindings);
      expect(await sourceState(other)).toBe('done');
      expect(wipes.filter((w) => w.scopeId === named.s)).toHaveLength(1);
      expect(wipes.filter((w) => w.scopeId === other.s)).toEqual([{ ref: 'copy-source', scopeId: other.s }]);

      // Readable afterwards: the handoff and the alarm delivered the named tenant's copy, before the
      // pass, and the pass delivered none of it. A tenant nobody named leaves no receipt.
      const kept = await receipts([named.t, other.t]);
      expect(kept).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: 'copy-handoff', tenantId: named.t, verdict: 'started' }),
        expect.objectContaining({ source: 'copy-alarm', tenantId: named.t, verdict: 'done', times: 1 }),
      ]));
      expect(kept).toHaveLength(2);
      expect(kept.find((r) => r.source === 'copy-alarm')!.lastAt).toBeLessThan(passAt);
    });

    it('hands off and clears one named scope before the pass, leaving its sibling and other tenants to the pass', async () => {
      const selected = await provision(false);
      const s = scopeId.parse(ulid());
      await selected.h.provisionScope(actor, { tenantId: selected.t, scopeId: s });
      await selected.h.admin.activateScope(actor, selected.t, s);
      const sibling = { ...selected, s };
      const foreign = await provision(false);
      const { wipes, DISPATCH } = wipeRecorder();
      const bindings = { SCOPE_COPY_OWNER_PROBE: `${selected.t}:${selected.s}`, PLATFORM_SECRET: 'test-secret', DISPATCH };
      const handoffs = await moveAway(bindings, [selected, sibling, foreign]);
      expect(handoffs.get(selected.t)).toEqual([expect.objectContaining({ kind: 'copies', unit: `scope:${selected.s}` })]);
      expect(handoffs.has(foreign.t)).toBe(false);

      // A stale broader row and a stale sibling row may still be queued after a setting change.
      await fire(selected.t, [
        ...handoffs.get(selected.t)!,
        { kind: 'copies', unit: selected.t, dueAt: Date.now() },
        { kind: 'copies', unit: `scope:${s}`, dueAt: Date.now() },
      ], bindings);
      expect(await sourceState(selected)).toBe('done');
      expect(await sourceState(sibling)).toBe('eligible');
      expect(await sourceState(foreign)).toBe('eligible');
      expect(wipes).toEqual([{ ref: 'copy-source', scopeId: selected.s }]);
      expect(await runInDurableObject(ownerOf(selected.t), (_instance, state) => state.storage.getAlarm())).toBeNull();

      await pass(bindings);
      expect(await sourceState(sibling)).toBe('done');
      expect(await sourceState(foreign)).toBe('done');
      expect(await receipts([selected.t, foreign.t])).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: 'copy-handoff', tenantId: selected.t, verdict: 'started' }),
        expect.objectContaining({ source: 'copy-alarm', tenantId: selected.t, verdict: 'done', times: 1 }),
      ]));
      expect(await receipts([selected.t, foreign.t])).toHaveLength(2);
    });

    it('drops the scoped alarm after rollback and leaves the copy for the reserve', async () => {
      const selected = await provision(false);
      const { wipes, DISPATCH } = wipeRecorder();
      const bindings = { SCOPE_COPY_OWNER_PROBE: `${selected.t}:${selected.s}`, PLATFORM_SECRET: 'test-secret', DISPATCH };
      const handoffs = await moveAway(bindings, [selected]);
      await runInDurableObject(ownerOf(selected.t), async (_instance, state) => {
        const enabled = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
        await enabled.ensure(selected.t, handoffs.get(selected.t)!);
        const rolledBack = new TenantDueWorkDO(state, { ...env, ...bindings, SCOPE_COPY_OWNER_PROBE: '' } as never);
        await rolledBack.alarm();
        expect(await state.storage.getAlarm()).toBeNull();
      });
      expect(await sourceState(selected)).toBe('eligible');
      expect(wipes).toEqual([]);
      await pass({ ...bindings, SCOPE_COPY_OWNER_PROBE: '' });
      expect(await sourceState(selected)).toBe('done');
    });

    it("lets the pass settle a named tenant's copy its alarm could not, and says which path did", async () => {
      const named = await provision(false);
      const { wipes, DISPATCH } = wipeRecorder();
      const bindings = { SCOPE_COPY_OWNER_TENANTS: named.t, PLATFORM_SECRET: 'test-secret', DISPATCH };
      const handoffs = await moveAway(bindings, [named]);

      // The alarm cannot reach the script: the copy stays eligible, and the object keeps a retry.
      await fire(named.t, handoffs.get(named.t)!, { ...bindings, DISPATCH: {} });
      expect(await sourceState(named)).toBe('eligible');
      await runInDurableObject(ownerOf(named.t), async (_instance, state) => {
        expect(await state.storage.getAlarm()).toBeGreaterThan(Date.now());
      });

      // The pass is the fallback: it settles the copy, and its receipt says so.
      await pass(bindings);
      expect(await sourceState(named)).toBe('done');
      expect(wipes.filter((w) => w.scopeId === named.s)).toEqual([{ ref: 'copy-source', scopeId: named.s }]);
      expect(await receipts([named.t])).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: 'copy-handoff', verdict: 'started' }),
        expect.objectContaining({ source: 'copy-alarm', verdict: 'failed' }),
        expect.objectContaining({ source: 'copy-pass', verdict: 'done' }),
      ]));
    });

    /**
     * The tenants' objects as the pass reaches them, seeing `bindings`. Each handoff's alarm is put off,
     * so the test pool's default switches never run it and the test fires it itself.
     */
    function liveOwners(bindings: object) {
      const work = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
      return {
        idFromName: (name: string) => name,
        get: (name: string) => ({
          ensure: (tenant: string, items: TenantDueItem[]) => runInDurableObject(work.get(work.idFromName(name)), async (_instance, state) => {
            const check = await new TenantDueWorkDO(state, { ...env, ...bindings } as never).ensure(tenant, items);
            await state.storage.setAlarm(Date.now() + 60_000);
            return check;
          }),
        }),
      };
    }
    const ring = (tenant: string, bindings: object) => runInDurableObject(ownerOf(tenant), (_instance, state) =>
      new TenantDueWorkDO(state, { ...env, ...bindings } as never).alarm());
    const wiring = { PLATFORM_SECRET: 'test-secret' };

    it("hands a named tenant's copy, eligible before the selector, to its alarm, and sweeps it once the alarm had its chance", async () => {
      const first = await provision(false);
      const second = await provision(false);
      const foreign = await provision(false);
      const { wipes, DISPATCH } = wipeRecorder();
      // Moved before any selector was set: the directory handed nothing over.
      expect((await moveAway({ ...wiring, DISPATCH }, [first, second, foreign])).size).toBe(0);
      const bindings = { ...wiring, DISPATCH, SCOPE_COPY_OWNER_TENANTS: `${first.t} ${second.t}` };

      // The pass hands both named tenants' copies over and leaves them to the alarms; the rest it sweeps.
      await pass({ ...bindings, TENANT_DUE_WORK: liveOwners(bindings) });
      expect(await sourceState(first)).toBe('eligible');
      expect(await sourceState(second)).toBe('eligible');
      expect(await sourceState(foreign)).toBe('done');

      await ring(first.t, bindings);
      expect(await sourceState(first)).toBe('done');

      // The second alarm never ran: the next pass finds its row held, and settles the copy as the fallback.
      await pass({ ...bindings, TENANT_DUE_WORK: liveOwners(bindings) });
      expect(await sourceState(second)).toBe('done');
      expect(wipes.filter((w) => w.scopeId === first.s || w.scopeId === second.s)).toEqual([
        { ref: 'copy-source', scopeId: first.s }, { ref: 'copy-source', scopeId: second.s },
      ]);

      // The index keeps one entry a day per source and tenant: its latest verdict, and how many there were.
      const kept = await receipts([first.t, second.t, foreign.t]);
      const of = (t: string, source: string, verdict: string, times: number) => expect.objectContaining({ source, tenantId: t, verdict, times });
      expect(kept).toEqual(expect.arrayContaining([
        of(first.t, 'copy-pass-handoff', 'started', 1), of(first.t, 'copy-handoff', 'started', 1), of(first.t, 'copy-alarm', 'done', 1),
        of(second.t, 'copy-pass-handoff', 'held', 2), of(second.t, 'copy-handoff', 'held', 2), of(second.t, 'copy-pass', 'done', 1),
      ]));
      expect(kept).toHaveLength(6);
    });

    it('hands only the probed scope over, and sweeps its sibling in the same pass', async () => {
      const selected = await provision(false);
      const s = scopeId.parse(ulid());
      await selected.h.provisionScope(actor, { tenantId: selected.t, scopeId: s });
      await selected.h.admin.activateScope(actor, selected.t, s);
      const sibling = { ...selected, s };
      const { DISPATCH } = wipeRecorder();
      expect((await moveAway({ ...wiring, DISPATCH }, [selected, sibling])).size).toBe(0);
      const bindings = { ...wiring, DISPATCH, SCOPE_COPY_OWNER_PROBE: `${selected.t}:${selected.s}` };

      await pass({ ...bindings, TENANT_DUE_WORK: liveOwners(bindings) });
      expect(await sourceState(selected)).toBe('eligible');
      expect(await sourceState(sibling)).toBe('done');
      expect(await runInDurableObject(ownerOf(selected.t), async (_instance, state) =>
        [...(await state.storage.list({ prefix: 'row:' })).values()])).toEqual([
        expect.objectContaining({ kind: 'copies', unit: `scope:${selected.s}` }),
      ]);

      await ring(selected.t, bindings);
      expect(await sourceState(selected)).toBe('done');
      expect(await receipts([selected.t])).toEqual(expect.arrayContaining([
        expect.objectContaining({ source: 'copy-pass-handoff', verdict: 'started' }),
        expect.objectContaining({ source: 'copy-handoff', verdict: 'started' }),
        expect.objectContaining({ source: 'copy-alarm', verdict: 'done' }),
      ]));
      expect(await receipts([selected.t])).toHaveLength(3);
    });

    /** The JSON lines logged under `key` while `run` ran. */
    async function linesOf<T>(key: string, run: () => Promise<T>): Promise<Record<string, unknown>[]> {
      const log = vi.spyOn(console, 'log');
      try {
        await run();
        return log.mock.calls
          .map(([line]) => (typeof line === 'string' && line.startsWith(`{"${key}"`) ? (JSON.parse(line) as Record<string, unknown>) : null))
          .filter((line): line is Record<string, unknown> => line !== null);
      } finally {
        log.mockRestore();
      }
    }

    it('logs what the directory saw at each copy-ledger write while a selector names the tenant, and nothing otherwise', async () => {
      const selected = await provision(false);
      const s = scopeId.parse(ulid());
      await selected.h.provisionScope(actor, { tenantId: selected.t, scopeId: s });
      await selected.h.admin.activateScope(actor, selected.t, s);
      const sibling = { ...selected, s };
      const named = await provision(false);
      const garbled = await provision(false);
      const { DISPATCH } = wipeRecorder();
      const wired = { PLATFORM_SECRET: 'test-secret', DISPATCH };
      const of = (lines: Record<string, unknown>[], scope: string) => lines.filter((l) => l['scopeId'] === scope);

      // The records run in this pool's directory, which has no selector, and write nothing; the confirm
      // runs in a directory that sees the probe, which names the tenant, so both its scopes get a line.
      const probed = await linesOf('scopeCopyHandoff', () =>
        moveAway({ ...wired, SCOPE_COPY_OWNER_PROBE: `${selected.t}:${selected.s}` }, [selected, sibling]));
      expect(of(probed, selected.s)).toEqual([expect.objectContaining({ scopeCopyHandoff: 'probe', tenantId: selected.t, probe: 'here', named: 0 })]);
      expect(of(probed, sibling.s)).toEqual([expect.objectContaining({ scopeCopyHandoff: 'none', probe: 'elsewhere' })]);

      const owned = await linesOf('scopeCopyHandoff', () => moveAway({ ...wired, SCOPE_COPY_OWNER_TENANTS: named.t }, [named]));
      expect(of(owned, named.s)).toEqual([expect.objectContaining({ scopeCopyHandoff: 'owned', probe: 'unset', named: 1 })]);

      // A pair that does not parse names no tenant, so it writes nothing, its value least of all.
      const bad = await linesOf('scopeCopyHandoff', () =>
        moveAway({ ...wired, SCOPE_COPY_OWNER_PROBE: `${garbled.t.toLowerCase()}:${garbled.s}` }, [garbled]));
      expect(bad).toEqual([]);
    });

    it("logs an unmatched line where the tenant's object is given copies its own selector names the tenant for but does not match", async () => {
      const selected = await provision(false);
      const { DISPATCH } = wipeRecorder();
      const wired = { PLATFORM_SECRET: 'test-secret', DISPATCH };
      const item = { kind: 'copies' as const, unit: `scope:${selected.s}`, dueAt: Date.now() + 60_000 };
      const ensureUnder = (bindings: object) => linesOf('scopeCopyReceipt', () =>
        runInDurableObject(ownerOf(selected.t), async (_instance, state) => {
          await new TenantDueWorkDO(state, { ...env, ...bindings } as never).ensure(selected.t, [item]);
          await state.storage.deleteAlarm();
        }));

      // No selector: nothing, as across an unconfigured fleet.
      expect(await ensureUnder(wired)).toEqual([]);
      // The object's probe names the tenant's other scope: the two saw different settings.
      const other = scopeId.parse(ulid());
      expect(await ensureUnder({ ...wired, SCOPE_COPY_OWNER_PROBE: `${selected.t}:${other}` })).toEqual([
        expect.objectContaining({ scopeCopyReceipt: 'unmatched', tenantId: selected.t, units: [item.unit], probe: 'elsewhere' }),
      ]);
      // The same selector the directory used: the receipt, and no unmatched line.
      const matched = await ensureUnder({ ...wired, SCOPE_COPY_OWNER_PROBE: `${selected.t}:${selected.s}` });
      expect(matched.map((l) => l['scopeCopyReceipt'])).toEqual(['handoff']);
    });
  });

  it('runs both phases from the pass with their switches unset', async () => {
    const preview = await provision(true);
    const copy = await provision(false);
    await copy.h.admin.recordScopeScriptCopy(actor, copy.t, copy.s, 'copy-source', ulid(), { role: 'source', leaseMs: 0 });

    await pass({ PLATFORM_SECRET: 'test-secret', DISPATCH: {} });

    expect(await preview.h.admin.getScopeRecord(actor, preview.t, preview.s)).toBeUndefined();
    expect(await copy.h.admin.listScopeScriptCopies(actor, { tenantId: copy.t })).toEqual([
      expect.objectContaining({ state: 'retained' }),
    ]);
  });
});
