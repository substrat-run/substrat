import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CloudflareScopeHost,
  TENANT_DUE_INDEX_NAME,
  tenantDueWorkName,
  type TenantDueCoverageReport,
  type TenantDueIndexDo,
  type TenantDueItem,
} from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import worker, { TenantDueWorkDO } from '../src/worker.js';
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
