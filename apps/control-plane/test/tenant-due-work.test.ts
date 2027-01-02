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
  type TenantDueRow,
} from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, ulidFloor } from '@substrat-run/kernel';
import worker, { TenantDueWorkDO } from '../src/worker.js';
import { GAUGE_HANDOFF_FRESH_MS } from '../src/constants.js';
import { tellCopyFailures } from '../src/copy-failure.js';
import { createR2BackupStore } from '@substrat-run/control-plane-api';
import { warmControlPlane } from './do-warmup.js';

const actor = platformActorId.parse(ulid());
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const lapsed = () => new Date(Date.now() - 60_000).toISOString();
const pass = (bindings: object, controller: Partial<ScheduledController> = {}) => worker.scheduled(controller as ScheduledController, { ...env, ...bindings } as never);

/** A note stamp later than any a due-work object has sent so far (they stamp in microseconds of the clock). */
const laterStamp = () => Date.now() * 1_000 + 1_000;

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

// The index tests inspect scheduling, not execution. Disarm in the same object
// turn so an overdue snapshot cannot start a real RPC during worker teardown.
async function checkScheduling<T>(
  stub: DurableObjectStub, bindings: object, call: (owner: TenantDueWorkDo) => Promise<T>,
): Promise<T> {
  return runInDurableObject(stub, async (_instance, state) => {
    try {
      return await call(new TenantDueWorkDO(state, { ...env, ...bindings } as never));
    } finally {
      await state.storage.deleteAlarm();
    }
  });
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

const writtenTable = (query: string): string => /\b(?:INTO|UPDATE|FROM)\s+"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(query)?.[1] ?? query.slice(0, 40);

/** The rows the directory wrote while `run` went on, per table, from each cursor's `rowsWritten` (index entries included). */
async function writtenBy(run: () => Promise<unknown>): Promise<Record<string, number>> {
  const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
  await runInDurableObject(directory, async (_i, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec.bind(sql);
    const open: { q: string; c: { rowsWritten: number } }[] = [];
    Object.assign(globalThis, { __open: open, __exec: exec });
    sql.exec = ((q: string, ...b: unknown[]) => {
      const c = exec(q, ...b);
      open.push({ q, c });
      return c;
    }) as typeof sql.exec;
  });
  try {
    await run();
  } finally {
    return runInDurableObject(directory, async (_i, state) => {
      const g = globalThis as unknown as { __open: { q: string; c: { rowsWritten: number } }[]; __exec: typeof state.storage.sql.exec };
      state.storage.sql.exec = g.__exec;
      const per: Record<string, number> = {};
      for (const { q, c } of g.__open) if (c.rowsWritten) per[writtenTable(q)] = (per[writtenTable(q)] ?? 0) + c.rowsWritten;
      return per;
    });
  }
}

/** What a move that died before its bind leaves: the scope still routed to the script it was to leave, and an entry for each end. */
async function deadMove({ h, t, s }: Pick<Awaited<ReturnType<typeof provision>>, 'h' | 't' | 's'>, to: string, moveId: string, loadStamp: string) {
  await h.admin.setScopeServingRef(actor, t, s, 'copy-source');
  await h.admin.recordScopeScriptCopy(actor, t, s, 'copy-source', moveId, { role: 'source', leaseMs: 0 });
  await h.admin.recordScopeScriptCopy(actor, t, s, to, moveId, { role: 'destination', loadStamp, leaseMs: 0 });
}

async function provision(preview: boolean, expiresAt?: string) {
  const h = host();
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await h.admin.createTenant(actor, { id: t, slug: `due-${t.toLowerCase()}`, name: 'Due work' });
  await h.provisionScope(actor, {
    tenantId: t, scopeId: s,
    ...(preview ? { kind: 'preview', expiresAt: expiresAt ?? new Date(Date.now() + 30 * 60_000).toISOString() } : {}),
  });
  await h.admin.activateScope(actor, t, s);
  if (preview && !expiresAt) {
    // Lapsed on the row alone. Provisioned lapsed, the directory arms the tenant's own alarm a second on,
    // and a test slower than that has its preview reaped under it.
    await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_instance, state) => {
      state.storage.sql.exec('UPDATE scopes SET expires_at = ? WHERE scope_id = ?', lapsed(), s);
    });
  }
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

      // Without the index bound, an explicit tenant selection also uses arm-first.
      const notesBefore = notes.length;
      await state.storage.deleteAlarm();
      await new TenantDueWorkDO(state, { ...bindings, TENANT_DUE_INDEX: undefined } as never).ensure(pilot, due(pilot));
      expect(await state.storage.getAlarm()).toBe(dueAt);
      expect(notes).toHaveLength(notesBefore);
    });
  });

  it('requires the index acknowledgement before arming for every tenant under `all`', async () => {
    const dueAt = Date.now() + 60 * 60_000;
    let up = false;
    const bindings = {
      ...env,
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
      PLATFORM_SECRET: 'test-secret',
      DISPATCH: {
        get: (ref: string) => ({
          fetch: async (url: string, init: RequestInit) => {
            // An app that keeps no sign-in records, built before a store could be shut for a move: both scripts of the move are asked.
            if (['/internal/identity-carry/read', '/internal/move-seal', '/internal/load-marker'].includes(new URL(url).pathname)) return new Response(null, { status: 404 });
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
    await deadMove(copy, 'copy-destination', move, 'initial');
    const copies = async () => (await copy.h.admin.listScopeScriptCopies(actor, { tenantId: copy.t, scopeId: copy.s })).filter((c) => c.role === 'destination');
    const record = () => preview.h.admin.getScopeRecord(actor, preview.t, preview.s);
    const wipes: unknown[] = [];
    const bindings = {
      PLATFORM_SECRET: 'test-secret',
      DISPATCH: {
        get: (ref: string) => ({
          fetch: async (url: string, init: RequestInit) => {
            // Scripts that do not say what sign-in records they hold, built before a store could be shut for a move. Both are asked.
            if (['/internal/identity-carry/read', '/internal/move-seal', '/internal/load-marker'].includes(new URL(url).pathname)) return new Response(null, { status: 404 });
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
    // Wiped, and still named: no version is on record for that script, so it may keep sign-in records it does not tell of.
    expect(await copies()).toEqual([expect.objectContaining({ state: 'retained' })]);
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
    const bindings = {};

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

  // K-69's meter reading (owner decision 2026-12-21): the first alarm of the day reads the tenant's meter
  // into the directory beside the pass's snapshot; without the switch it reads nothing.
  it('reads the tenant’s meter on its first alarm of the day with METER_ON_WAKE=on, and not without it', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const compare = () => host().admin.compareMeterDays!(actor, { since: day, until: day });
    const before = (await compare()).totals.woken.tenants;
    const off = await provision(false);
    await fire(off.t, [{ kind: 'tenant', unit: off.t, dueAt: Date.now() - 1 }], {});
    expect((await compare()).totals.woken.tenants).toBe(before);

    const on = await provision(false);
    await fire(on.t, [{ kind: 'tenant', unit: on.t, dueAt: Date.now() - 1 }], { METER_ON_WAKE: 'on' });
    const reading = await compare();
    expect(reading.totals.woken).toMatchObject({ tenants: before + 1 });
    // The day is marked read, so the row is gone and the next alarm of the day reads nothing more.
    await runInDurableObject(ownerOf(on.t), async (_instance, state) => {
      expect(await state.storage.get('metered')).toBe(day);
      expect(await state.storage.get(`row:meter:${on.t}`)).toBeUndefined();
    });
  });

  // K-69 step 6: with STORAGE_PRUNE_ON_WAKE on, the reading is followed by the tenant's storage prune,
  // which refuses until the lake holds the samples. TEST binds no lake stream, so this is what it logs.
  it('asks for the tenant’s storage prune after the reading with STORAGE_PRUNE_ON_WAKE=on, and finishes when it is refused', async () => {
    const lines: unknown[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((line: unknown) => void lines.push(line));
    try {
      const { t } = await provision(false);
      await fire(t, [{ kind: 'tenant', unit: t, dueAt: Date.now() - 1 }], { METER_ON_WAKE: 'on', STORAGE_PRUNE_ON_WAKE: 'on' });
      const prunes = lines
        .filter((l): l is string => typeof l === 'string' && l.includes('tenant-storage-prune'))
        .map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(prunes).toEqual([{ event: 'tenant-storage-prune', tenantId: t, pruned: 0, refused: 'not-capturing', dataset: 'scope_storage' }]);
      await runInDurableObject(ownerOf(t), async (_instance, state) => {
        expect(await state.storage.get(`row:meter:${t}`)).toBeUndefined();
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps a failed copy claim and arms a retry', async () => {
    const { h, t, s } = await provision(false);
    const move = ulid();
    await deadMove({ h, t, s }, 'copy-destination', move, 'initial');
    const copies = async () => (await h.admin.listScopeScriptCopies(actor, { tenantId: t })).filter((c) => c.role === 'destination');
    const bindings = { PLATFORM_SECRET: 'test-secret', DISPATCH: {} };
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
    const bindings = { TENANT_RETENTION_DAYS: '0' };
    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    expect((await h.admin.getTenant(actor, t))?.status).toBe('deleting');
    await fire(t, handoffs.get(t) ?? [], bindings);
    expect((await h.admin.getTenant(actor, t))?.status).toBe('reaped');
    expect((await h.admin.getScopeRecord(actor, t, parentScopeId))?.status).toBe('reaped');
    expect((await h.admin.getScopeRecord(actor, t, child))?.status).toBe('reaped');
  });

  it.each([['0', false], ['0x1e', false], ['1e21', false], ['1', true]])('archiving a scope with SCOPE_RETENTION_DAYS=%s arms retention work: %s', async (days, armed) => {
    const { h, t, s } = await provision(false);
    const items: TenantDueItem[] = [];
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, async (_instance, state) => {
      const plane = new ControlPlaneDO(state, {
        ...env,
        SCOPE_RETENTION_DAYS: days,
        TENANT_DUE_WORK: { idFromName: (name: string) => name, get: () => ({ ensure: async (_tenant: string, due: TenantDueItem[]) => { items.push(...due); } }) },
      });
      // The hand-over runs under waitUntil: keep each one's promise, and wait for them instead of a real pause.
      const pending: Promise<unknown>[] = [];
      const handOver = plane as unknown as { handOverTenantDueWork: (...args: unknown[]) => Promise<unknown> };
      const original = handOver.handOverTenantDueWork.bind(plane);
      handOver.handOverTenantDueWork = (...args) => { const run = original(...args); pending.push(run); return run; };
      await plane.archiveScopeFamilyOrRefusal(t, s, ['active'], 'archive');
      await Promise.all(pending);
    });
    expect((await h.admin.getScopeRecord(actor, t, s))?.status).toBe('archived');
    expect(items.filter((i) => i.kind === 'retention').length).toBe(armed ? 1 : 0);
  });

  it('an app refused for want of a copy is asked again a day later, whatever the pass hands over meanwhile, with one failure recorded', async () => {
    const { h, t, s } = await provision(false);
    await h.admin.archiveScope(actor, t, s);
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec('UPDATE scopes SET archived_at = ? WHERE scope_id = ?', new Date(Date.now() - 3 * 86_400_000).toISOString(), s);
    });
    const bindings = { SCOPE_RETENTION_DAYS: '1' };
    const item: TenantDueItem = { kind: 'retention', unit: s, dueAt: Date.now() - 1 };
    const failures = async () => (await h.admin.listOpsFailures(actor, {})).filter((f) => f.operation === 'scope.retention-reap' && f.scopeId === s);
    const first = await writtenBy(() => fire(t, [item], bindings));
    expect(await failures()).toHaveLength(1);
    // The first run files the failure and the issue and finding that stand for the class (which an earlier test may have filed already).
    expect(first['_substrat_ops_failures'], `first run, rows written per table: ${JSON.stringify(first)}`).toBeGreaterThan(0);
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      const key = `row:retention:${s}`;
      const row = await state.storage.get<{ attempts: number; nextAt: number }>(key);
      expect(row?.nextAt).toBeGreaterThan(Date.now() + 23 * 3_600_000);
      // The next pass hands the same item over, past due as it is: the day's wait stands, and nothing reruns.
      const owner = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
      await owner.ensure(t, [item]);
      expect(await state.storage.get(key)).toEqual(row);
      await owner.alarm();
      expect(await state.storage.get(key)).toEqual(row);
      await state.storage.deleteAlarm();
    });
    expect(await failures()).toHaveLength(1);
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      const key = `row:retention:${s}`;
      await state.storage.put(key, { ...(await state.storage.get<object>(key)), nextAt: Date.now() - 1 });
    });
    // The day on: the same item asked again. Rows written, index entries included: the failure row (8), the standing issue (2) and
    // finding (4) updated, and the access log's entries for the run's own reads (9). Nothing else, however long the app waits.
    const second = await writtenBy(() => fire(t, [item], bindings));
    expect(await failures()).toHaveLength(2);
    expect(second, `second daily run, rows written per table: ${JSON.stringify(second)}`).toEqual({ _substrat_access_log: 12, _substrat_ops_failures: 8, _substrat_findings: 4, _substrat_issues: 2 });
  });

  it.each([
    [0, 0],
    [6, 0],
    [7, 1],
    [8, 0],
  ])('an app held %j times in a row files %j seven-day record', async (held, records) => {
    const { h, t, s } = await provision(false);
    await h.admin.archiveScope(actor, t, s);
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec('UPDATE scopes SET archived_at = ? WHERE scope_id = ?', new Date(Date.now() - 3 * 86_400_000).toISOString(), s);
    });
    const item: TenantDueItem = { kind: 'retention', unit: s, dueAt: Date.now() - 1 };
    const bindings = { SCOPE_RETENTION_DAYS: '1' };
    if (held > 0) {
      // The row as `held` answers left it: the count is the due-work row's own `heldRuns`, so the record follows it and no clock.
      await runInDurableObject(ownerOf(t), async (_instance, state) => {
        const owner = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
        await owner.ensure(t, [item]);
        const key = `row:retention:${s}`;
        await state.storage.put(key, { ...(await state.storage.get<object>(key)), attempts: 1, heldReason: 'no-copy', heldRuns: held, nextAt: Date.now() - 1 });
        await state.storage.deleteAlarm();
      });
    }
    await fire(t, [item], bindings);
    const seven = (await h.admin.listOpsFailures(actor, {})).filter((f) => f.operation === 'scope.retention-waiting' && f.scopeId === s);
    expect(seven).toHaveLength(records);
  });

  it("removes a reaped tenant's own studio workspace after its reap, and keeps retrying a builder that cannot be reached (#4379)", async () => {
    const { h, t } = await provision(false);
    await h.admin.setTenantStatus(actor, t, 'deleting');
    let builderUp = false;
    const asked: string[] = [];
    const SOURCE_BUILDER = {
      fetch: async (req: Request) => {
        asked.push(`${req.method} ${new URL(req.url).pathname} ${req.headers.get('x-substrat-tenant')}`);
        return builderUp ? new Response(null, { status: 204 }) : Response.json({ detail: 'the builder is down' }, { status: 503 });
      },
    };
    const bindings = { TENANT_RETENTION_DAYS: '0', SOURCE_BUILDER };
    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    // Handed over together, so a tenant's reap is never armed without it.
    expect(handoffs.get(t)?.map((i) => i.kind)).toEqual(['tenant', 'studio']);
    await fire(t, handoffs.get(t) ?? [], bindings);
    expect((await h.admin.getTenant(actor, t))?.status).toBe('reaped');
    // Asked after the tenant's reap in the same alarm, which did not wait for it.
    expect(asked).toEqual([`DELETE /internal/tenant-workspace ${t}`]);
    builderUp = true;
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      const key = `row:studio:${t}`;
      const row = await state.storage.get<{ attempts: number; nextAt: number }>(key);
      // Not done: kept on its back-off.
      expect(row?.attempts).toBe(1);
      // The next pass hands the same row over again (#5246: an unchanged handoff writes nothing): the
      // back-off stands, and so does an alarm for it.
      const owner = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
      await owner.ensure(t, (handoffs.get(t) ?? []).filter((i) => i.kind === 'studio'));
      expect(await state.storage.get(key)).toEqual(row);
      expect(await state.storage.getAlarm()).not.toBeNull();
      await state.storage.put(key, { ...row, nextAt: Date.now() - 1 });
      await owner.alarm();
      expect(await state.storage.get(key)).toBeUndefined();
      await state.storage.deleteAlarm();
    });
    expect(asked).toHaveLength(2);
  });

  it("asks the studio nothing for a tenant un-deleted since its row was armed (#4379)", async () => {
    const { t } = await provision(false);
    const asked: string[] = [];
    const bindings = { SOURCE_BUILDER: { fetch: async (req: Request) => { asked.push(req.url); return new Response(null, { status: 204 }); } } };
    await fire(t, [{ kind: 'studio', unit: t, dueAt: Date.now() - 1 }], bindings);
    expect(asked).toEqual([]);
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      expect(await state.storage.get(`row:studio:${t}`)).toBeUndefined();
    });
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
    // The gauge reading is handed over beside it where the deployment can reach a script; this case is the delivery.
    const handed = (handoffs.get(t) ?? []).filter((item) => item.kind === 'lifecycle');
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

  /** A scope of an app that answers the orphan-attachment visit, and the visit lines written about it. */
  async function orphanVisits(answer: (dryRun: boolean) => Response) {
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
            return answer(body.dryRun);
          },
        }),
      },
    };
    /** The visit lines `run` wrote about this scope, by the console method each went to. */
    const lines = async (run: () => Promise<unknown>) => {
      const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error').mockImplementation(() => {})];
      try {
        await run();
        const [visits, failures] = spies.map((spy) => spy.mock.calls
          .filter(([line, about]) => String(line).startsWith('orphan-attachment visit') && (about as { scopeId?: string }).scopeId === s)
          .map(([, about]) => about as Record<string, unknown>));
        return { visits, failures };
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    };
    return { h, t, s, app, directory, asked, bindings, lines };
  }

  /** The latest quarter hour whose pass visits `scope`: its slot of a day's 97, the kernel's rule. */
  function orphanSlotTime(scope: string): number {
    let h = 0x811c9dc5;
    for (const c of scope) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
    let quarter = Math.floor(Date.now() / 900_000);
    while (quarter % 97 !== (h >>> 0) % 97) quarter -= 1;
    return quarter * 900_000;
  }

  it("makes a scope's orphan-attachment visit on its tenant's alarm, not the pass (#3540)", async () => {
    let down = false;
    const { h, t, s, asked, bindings, lines } = await orphanVisits((dryRun) =>
      down
        ? Response.json({ detail: 'the store of Ada Lovelace is down' }, { status: 500 })
        : Response.json({ listed: 2, candidates: 1, orphans: 1, deleted: 0, keys: ['a/orphan'], dryRun }));
    const rows = () => h.admin.auditLog(actor, { scopeId: s, action: 'sweepOrphanAttachments' });

    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    const handedOver = () => (handoffs.get(t) ?? []).filter((i) => i.kind === 'orphans');
    // The passes around its slot hand nothing over: one pass a day does.
    const slot = orphanSlotTime(s);
    await pass({ ...bindings, TENANT_DUE_WORK }, { scheduledTime: slot - 900_000 });
    expect(handedOver()).toEqual([]);
    expect(await lines(() => pass({ ...bindings, TENANT_DUE_WORK }, { scheduledTime: slot }))).toEqual({ visits: [], failures: [] });
    expect(asked).toEqual([]);
    expect(await rows()).toEqual([]);
    const handed = handedOver();
    expect(handed).toEqual([expect.objectContaining({ kind: 'orphans', unit: s })]);

    const written = await lines(() => fire(t, handed, bindings));
    expect(asked).toEqual([true]);
    expect(await rows()).toEqual([expect.objectContaining({ scopeId: s, after: expect.objectContaining({ dryRun: true, orphans: 1, keys: ['a/orphan'] }) })]);
    // The run it answers, and the counts; no key.
    expect(written).toEqual({
      visits: [{ tenantId: t, scopeId: s, handedAt: new Date(handed[0]!.dueAt).toISOString(), generation: 1, mode: 'dry-run', outcome: 'dry-run', orphans: 1, deleted: 0 }],
      failures: [],
    });

    // A visit that fails reaches staff as the pass's did: on the ledger the digest mails, and under no tenant.
    const failures = async () => (await h.admin.listOpsFailures(actor, { scopeId: s })).filter((f) => f.operation === 'sweep.attachment-sweep');
    expect(await failures()).toEqual([]);
    down = true;
    await fire(t, handed, bindings);
    // Handed over again the same day: visited again, and told once.
    await fire(t, handed, bindings);
    expect(asked).toEqual([true, true, true]);
    expect(await failures()).toEqual([expect.objectContaining({ tenantId: null, scopeId: s, message: `scope ${s}: the app's deployment answered 500; the log has the words` })]);
    // Not retried: the scope's slot comes round again.
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  // Every hand-over ends in one line, whatever came of it, and none holds the words of an answer.
  it.each([
    ['found nothing', () => Response.json({ listed: 0, candidates: 0, orphans: 0, deleted: 0, keys: [], dryRun: true }), { outcome: 'dry-run', orphans: 0, deleted: 0 }],
    ['has no store', () => Response.json({ listed: 0, candidates: 0, orphans: 0, deleted: 0, keys: [], dryRun: true, bucket: 'none' }), { outcome: 'dry-run', orphans: 0, deleted: 0, noStore: true }],
    ['was refused by its app', () => Response.json({ error: 'an app said this' }, { status: 409 }), { outcome: 'refused', reason: 'deployment-conflict' }],
    ['runs an app that predates the sweep', () => new Response('an app said this', { status: 501 }), { outcome: 'unsupported' }],
  ])('writes one line for the orphan-attachment visit of a scope that %s', async (_name, answer, came) => {
    const { t, s, bindings, lines } = await orphanVisits(answer);
    const dueAt = Date.now();
    expect(await lines(() => fire(t, [{ kind: 'orphans', unit: s, dueAt }], bindings))).toEqual({
      visits: [{ tenantId: t, scopeId: s, handedAt: new Date(dueAt).toISOString(), generation: 1, mode: 'dry-run', ...came }],
      failures: [],
    });
  });

  it('writes what the deployment did, not the mode, on the line of an orphan-attachment visit', async () => {
    const { h, t, s, asked, bindings, lines } = await orphanVisits(() =>
      Response.json({ listed: 1, candidates: 1, orphans: 1, deleted: 0, keys: ['a/orphan'], dryRun: true }));
    // The dry run on record that lets delete mode ask for a delete; the deployment answers a dry run all the same.
    await h.admin.recordOrphanSweep(actor, { tenantId: t, scopeId: s, dryRun: true, listed: 1, candidates: 1, orphans: 1, deleted: 0, keys: ['a/orphan'] });
    const { visits } = await lines(() => fire(t, [{ kind: 'orphans', unit: s, dueAt: Date.now() }], { ...bindings, ORPHAN_ATTACHMENT_SWEEP: 'delete' }));
    expect(asked).toEqual([false]);
    expect(visits).toEqual([expect.objectContaining({ mode: 'delete', outcome: 'dry-run', orphans: 1, deleted: 0 })]);
  });

  it('writes a refusal, and asks no deployment, for a scope no longer active when its orphan-attachment visit is due', async () => {
    const { t, s, directory, asked, bindings, lines } = await orphanVisits(() => new Response('never asked', { status: 500 }));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec("UPDATE scopes SET status = 'archived' WHERE scope_id = ?", s);
    });
    const { visits } = await lines(() => fire(t, [{ kind: 'orphans', unit: s, dueAt: Date.now() }], bindings));
    expect(visits).toEqual([expect.objectContaining({ outcome: 'refused', reason: 'scope-not-active' })]);
    expect(asked).toEqual([]);
  });

  it('writes the failure line, with the run it was, for an orphan-attachment visit that failed', async () => {
    const { t, s, bindings, lines } = await orphanVisits(() => new Response('down', { status: 503 }));
    const dueAt = Date.now();
    expect(await lines(() => fire(t, [{ kind: 'orphans', unit: s, dueAt }], bindings))).toEqual({
      visits: [],
      failures: [{ tenantId: t, scopeId: s, handedAt: new Date(dueAt).toISOString(), generation: 1, error: expect.any(String) }],
    });
  });

  it('gives a second hand-over that met the run in flight its own generation on its line', async () => {
    let handAgain: () => Promise<unknown> = async () => undefined;
    const { t, s, asked, bindings, lines } = await orphanVisits((dryRun) =>
      Response.json({ listed: 0, candidates: 0, orphans: 0, deleted: 0, keys: [], dryRun }));
    const dueAt = Date.now() - 1000;
    const script = bindings.DISPATCH.get;
    const DISPATCH = {
      get: (name: string) => ({
        fetch: async (url: string, init: RequestInit) => {
          const answer = await script(name).fetch(url, init);
          await handAgain();
          return answer;
        },
      }),
    };
    const { visits } = await lines(() => runInDurableObject(ownerOf(t), async (_instance, state) => {
      const owner = new TenantDueWorkDO(state, { ...env, ...bindings, DISPATCH } as never);
      await owner.ensure(t, [{ kind: 'orphans', unit: s, dueAt }]);
      handAgain = async () => {
        handAgain = async () => undefined;
        await owner.ensure(t, [{ kind: 'orphans', unit: s, dueAt: Date.now() }]);
      };
      await owner.alarm();
      // The second run is due after the object's minimum gap: brought forward rather than waited for.
      for (const [key, row] of await state.storage.list<TenantDueItem>()) {
        if (row?.kind === 'orphans') await state.storage.put(key, { ...row, nextAt: Date.now() });
      }
      await owner.alarm();
    }));
    // The row keeps the first hand-over's time, so only the generation tells two honest visits from one made twice.
    const handedAt = new Date(dueAt).toISOString();
    expect(visits).toEqual([expect.objectContaining({ handedAt, generation: 1 }), expect.objectContaining({ handedAt, generation: 2 })]);
    expect(asked).toEqual([true, true]);
  });

  it("reads the index before the reap handoff and logs which of the check's rescues it covered (#3540)", async () => {
    // Due within the pass's hour, not lapsed: the directory's own arm at provision must not reap them mid-test.
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    const covered = await provision(true, soon);
    const missed = await provision(true, soon);
    // The index unbound: nothing notes into it or reads it.
    const bindings = { TENANT_DUE_INDEX: undefined };
    const { handoffs, TENANT_DUE_WORK } = captureHandoffs();
    await pass({ ...bindings, TENANT_DUE_WORK });
    // Each object holds its reap and has lost its alarm.
    for (const t of [covered.t, missed.t]) {
      await runInDurableObject(ownerOf(t), async (_instance, state) => {
        const owner = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
        await owner.ensure(t, handoffs.get(t) ?? []);
        await state.storage.deleteAlarm();
      });
    }
    const indexNs = Reflect.get(env, 'TENANT_DUE_INDEX') as DurableObjectNamespace;
    const index = indexNs.get(indexNs.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;
    // The directory armed both objects at provision, and each noted its row. The index keeps the covered
    // tenant's and loses the missed one's, as if that note never landed: a clear newer than both.
    await index.note(covered.t, laterStamp(), Math.min(...(handoffs.get(covered.t) ?? []).map((i) => i.dueAt)));
    await index.note(missed.t, laterStamp(), null);

    const log = vi.spyOn(console, 'log');
    const lines = () => log.mock.calls
      .map(([line]) => (typeof line === 'string' && line.includes('"tenantDueIndex"') ? JSON.parse(line) : null))
      .filter((line): line is TenantDueCoverageReport & { tenantDueIndex: string; site: string } => line !== null);
    try {
      // Unbound: the index is neither read nor reported on.
      await pass({ ...bindings, TENANT_DUE_WORK: captureHandoffs().TENANT_DUE_WORK });
      expect(lines()).toEqual([]);

      // Bound: the objects see the index the pass sees, as one deployment's do, so each `ensure` notes its
      // object as it leaves. Only a read taken before the handoff still sees the missed tenant absent.
      const on = {};
      const work = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
      await pass({
        ...on,
        TENANT_DUE_WORK: {
          idFromName: (name: string) => name,
          get: (name: string) => ({
            ensure: (tenant: string, items: TenantDueItem[]) =>
              checkScheduling(work.get(work.idFromName(name)), on, (owner) => owner.ensure(tenant, items)),
          }),
        },
      });
      expect((await index.rows([missed.t]))[0]).toMatchObject({ tenantId: missed.t, earliestAt: expect.any(Number) });
      const reap = lines().find((line) => line.site === 'reap');
      expect(reap).toMatchObject({ tenantDueIndex: 'coverage', site: 'reap' });
      expect(reap!.covered).toBeGreaterThanOrEqual(1);
      expect(reap!.named).toContainEqual(expect.objectContaining({ tenantId: missed.t, verdict: 'missed', indexedAt: null }));
      expect(reap!.named.map((n) => n.tenantId)).not.toContain(covered.t);
      // Only the reap site names the tenants whose row its object did not hold; every other site's line stays as it was.
      expect(reap!.unheldNamed).toEqual(expect.any(Array));
      expect(lines().filter((line) => line.site !== 'reap').map((line) => 'unheldNamed' in line)).not.toContain(true);
    } finally {
      log.mockRestore();
    }
  });

  it('nudges a tenant the index lists, leaves one it never heard of to the reserve pass, and does neither with the index unbound (#3540)', async () => {
    const H = 60 * 60_000;
    // Reaps need no switch any more (K-69). The index unbound: the bindings every case below shares but the last.
    const reap = { TENANT_DUE_INDEX: undefined };
    // A preview due within the hour: the directory owes its reap, so the reserve pass's handoff check finds
    // it. Not lapsed, so the directory's own arm at provision cannot reap it mid-test.
    const missed = await provision(true, new Date(Date.now() + 30 * 60_000).toISOString());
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
      // The directory's arm at provision noted the missed tenant; the index loses it, as if that note never landed.
      await index.note(missed.t, laterStamp(), null);
    };
    /** The deployment's objects, seeing the switches the pass sees; which tenants each kind of call reached. */
    const objects = (bindings: object) => {
      const work = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
      const reached = { rechecked: new Set<string>(), ensured: new Set<string>() };
      const within = <T,>(name: string, call: (owner: TenantDueWorkDo) => Promise<T>) =>
        checkScheduling(work.get(work.idFromName(name)), bindings, call);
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
      // Unbound: no nudge runs and the index is not touched; the reserve pass rescues what it always did.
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

      // Bound: the nudge, at the head of the pass, re-checks the listed tenant, which arms it and notes it
      // afresh. The reserve never sees that tenant, and is still what reaches the one the index missed.
      await loseAlarms();
      log.mockClear();
      const on = {};
      const live = objects(on);
      await pass({ ...on, TENANT_DUE_WORK: live.TENANT_DUE_WORK });
      expect(live.reached.rechecked.has(listed)).toBe(true);
      // Both lines are kept in the index as well: the nudge's tally, and the reserve's rescue it did not cover.
      const after = await evidence();
      expect((after.totals['nudge']?.['reports'] ?? 0) - (before.totals['nudge']?.['reports'] ?? 0)).toBe(1);
      expect((after.totals['nudge']?.['armed'] ?? 0) - (before.totals['nudge']?.['armed'] ?? 0)).toBeGreaterThanOrEqual(1);
      expect(after.reserve.missed - before.reserve.missed).toBeGreaterThanOrEqual(1);
      expect(after.named).toContainEqual(expect.objectContaining({ source: 'reap', tenantId: missed.t, verdict: 'missed', indexedAt: null }));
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
      expect(reapCoverage!.named).toContainEqual(expect.objectContaining({ tenantId: missed.t, verdict: 'missed', indexedAt: null }));
    } finally {
      log.mockRestore();
    }
  });

  it("a team's reap waiting on a script's sign-in records files one record, waits longer each time, and names the kept copy it wiped", async () => {
    const { h, t, s } = await provision(false);
    const keep = async (ref: string, state: 'eligible' | 'kept') => {
      const move = ulid();
      await h.admin.recordScopeScriptCopy(actor, t, s, ref, move, { role: 'source' });
      await h.admin.settleScopeScriptCopy(actor, t, s, ref, move, state, state === 'kept' ? { loadStamp: 'initial', revision: '7' } : undefined);
    };
    await keep('copy-old', 'eligible');
    await keep('copy-kept', 'kept');
    await h.admin.setTenantStatus(actor, t, 'deleting');

    let old = true;
    const deleted: string[] = [];
    const DISPATCH = {
      get: (ref: string) => ({
        fetch: async (url: string) => {
          const path = new URL(url).pathname;
          if (path === '/internal/delete-scope') { deleted.push(ref); return Response.json({}); }
          if (path === '/internal/kept-copy') return Response.json({ kept: { carriedTo: 'x', keptAt: '2026-12-01T00:00:00.000Z', revision: '7' } });
          // A script uploaded before the platform's module has no such path.
          if (ref === 'copy-old' && old) return new Response('not found', { status: 404 });
          if (path.endsWith('/identity-carry/read')) {
            return Response.json({ rows: {}, digest: 'a'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] });
          }
          return Response.json({});
        },
      }),
    };
    const bindings = { TENANT_RETENTION_DAYS: '0', PLATFORM_SECRET: 'test-secret', DISPATCH };
    const run = () => runInDurableObject(ownerOf(t), async (_instance, state) => {
      const owner = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
      const key = `row:tenant:${t}`;
      const row = await state.storage.get<{ nextAt: number }>(key);
      if (row) await state.storage.put(key, { ...row, nextAt: Date.now() - 1 });
      else await owner.ensure(t, [{ kind: 'tenant', unit: t, dueAt: Date.now() }]);
      await state.storage.setAlarm(Date.now() + 60_000);
      const from = Date.now();
      await owner.alarm();
      const after = await state.storage.get<{ nextAt: number }>(key);
      return after ? Math.round((after.nextAt - from) / 3_600_000) : null;
    });
    const told = () => h.admin.listOpsFailures(actor, { operation: 'tenant.reap', tenantId: t });
    const named = () => h.admin.auditLog(actor, { action: 'resolveKeptCopy', scopeId: s });

    expect(await run()).toBe(1);
    expect((await h.admin.getScopeRecord(actor, t, s))?.status).toBe('reaped');
    expect((await h.admin.getTenant(actor, t))?.status).toBe('deleting');
    expect(await run()).toBe(2);
    expect(await told()).toEqual([expect.objectContaining({ stage: 'sign-in-records-left', message: expect.stringContaining("'copy-old'") })]);
    expect(await named()).toEqual([expect.objectContaining({ before: expect.objectContaining({ script: 'copy-kept' }), after: expect.objectContaining({ action: 'discard' }) })]);
    // What was wiped stays wiped: the second run asked no script to delete again.
    expect(deleted.sort()).toEqual(['copy-kept', 'copy-old']);

    old = false;
    await fire(t, [{ kind: 'copies', unit: t, dueAt: Date.now() }], bindings);
    expect(await run()).toBeNull();
    expect((await h.admin.getTenant(actor, t))?.status).toBe('reaped');
  });

  describe('copy cleanup on every tenant\'s alarm (#3540)', () => {
    /** A wipe for any script, recorded, so a wipe the pass made would show. */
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

    it("hands every tenant's copy to its alarm and sweeps none in the pass", async () => {
      const one = await provision(false);
      const other = await provision(false);
      const { wipes, DISPATCH } = wipeRecorder();
      const bindings = { PLATFORM_SECRET: 'test-secret', DISPATCH };

      const handoffs = await moveAway(bindings, [one, other]);
      expect(handoffs.get(one.t)).toEqual([expect.objectContaining({ kind: 'copies', unit: one.t })]);
      expect(handoffs.get(other.t)).toEqual([expect.objectContaining({ kind: 'copies', unit: other.t })]);

      // A scoped row left from #3540's retired probe is dropped unrun; the tenant's own row is what runs.
      await fire(one.t, [{ kind: 'copies', unit: `scope:${one.s}`, dueAt: Date.now() }], bindings);
      expect(await sourceState(one)).toBe('eligible');

      // Each tenant's alarm clears its own copy.
      await fire(one.t, handoffs.get(one.t)!, bindings);
      await fire(other.t, handoffs.get(other.t)!, bindings);
      expect(await sourceState(one)).toBe('done');
      expect(await sourceState(other)).toBe('done');

      // The 15-minute pass wipes nothing of either: it only checks the alarms are armed.
      const before = wipes.length;
      await pass({ ...bindings, TENANT_DUE_WORK: captureHandoffs().TENANT_DUE_WORK });
      expect(wipes.slice(before).filter((w) => w.scopeId === one.s || w.scopeId === other.s)).toEqual([]);
    });

    describe('a copy its alarm cannot wipe reaches staff (K-69)', () => {
      const failing = { DISPATCH: { get: () => ({ fetch: async () => new Response('the store said no', { status: 500 }) }) } };
      const told = (s: string) => host().admin.listOpsFailures(actor, { operation: 'sweep.scope-copies', scopeId: scopeId.parse(s) });
      /**
       * The tenant's `copies` row run once per entry of `runs`, failing or wiping, and how many rows staff hold for
       * `s` after each (unless `count` is false). `thrownBefore` sets the row's count of runs that threw before the first.
       */
      async function runs(t: string, s: string, sequence: ('fail' | 'wipe')[], thrownBefore?: number, count = true): Promise<number[]> {
        const counts: number[] = [];
        await runInDurableObject(ownerOf(t), async (_instance, state) => {
          const key = `row:copies:${t}`;
          for (const [i, run] of sequence.entries()) {
            const bindings = { PLATFORM_SECRET: 'test-secret', ...(run === 'fail' ? failing : wipeRecorder()) };
            const owner = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
            // Handed over once: a later hand-over is new work, which ends the count (as it should).
            if (i === 0) await owner.ensure(t, [{ kind: 'copies', unit: t, dueAt: Date.now() - 1 }]);
            const row = await state.storage.get<TenantDueRow>(key);
            await state.storage.put(key, { ...row, nextAt: Date.now() - 1, ...(i === 0 && thrownBefore !== undefined ? { thrownRuns: thrownBefore } : {}) });
            await state.storage.setAlarm(Date.now() + 60_000);
            await owner.alarm();
            if (count) counts.push((await told(s)).length);
          }
          await state.storage.deleteAll();
        });
        return counts;
      }
      const moveOf = async ({ h, t, s }: { h: CloudflareScopeHost; t: string; s: string }) =>
        (await h.admin.listScopeScriptCopies(actor, { tenantId: tenantId.parse(t), scopeId: scopeId.parse(s) })).find((c) => c.scriptRef === 'copy-source')!.moveId;

      it('tells staff once, from the third run in a row that threw, naming the scope and the move, and a healed copy starts the count again', async () => {
        const one = await provision(false);
        await moveAway({ PLATFORM_SECRET: 'test-secret', ...failing }, [one]);
        expect(await runs(one.t, one.s, ['fail', 'fail', 'fail', 'fail'])).toEqual([0, 0, 1, 1]);
        const [row] = await told(one.s);
        expect(row).toMatchObject({ tenantId: null, scopeId: one.s, status: null });
        expect(row!.message).toBe(
          `scope ${one.s}, move ${await moveOf(one)}: the copy this move left behind could not be wiped or settled, and the tenant's copy clean-up has failed 3 runs in a row; the log has the words`,
        );
        expect(await sourceState(one)).toBe('eligible');

        // Two failures, a run that wipes, two failures more: the count began again, so nobody is told.
        const other = await provision(false);
        await moveAway({ PLATFORM_SECRET: 'test-secret', ...failing }, [other]);
        expect(await runs(other.t, other.s, ['fail', 'fail', 'wipe'])).toEqual([0, 0, 0]);
        expect(await sourceState(other)).toBe('done');
        const second = { ...other, s: scopeId.parse(ulid()) };
        await other.h.provisionScope(actor, { tenantId: tenantId.parse(other.t), scopeId: second.s });
        await other.h.admin.activateScope(actor, tenantId.parse(other.t), second.s);
        await moveAway({ PLATFORM_SECRET: 'test-secret', ...failing }, [second]);
        expect(await runs(other.t, second.s, ['fail', 'fail'])).toEqual([0, 0]);
      });

      it('tells of eleven failing scopes: ten at the third run, and the eleventh at the next run that reads', async () => {
        // The telling alone, on the real directory: the alarm's part is the tests around it.
        const failed = Array.from({ length: 11 }, () => ({ scopeId: scopeId.parse(ulid()), moveId: ulid(), pending: false }));
        const toldEach = async () => Promise.all(failed.map(async ({ scopeId: s }) => (await told(s)).length));
        await tellCopyFailures(host().admin, actor, { failed, tries: 3 });
        expect(await toldEach()).toEqual([...Array(10).fill(1), 0]);
        // Run 7: the ten told today take no place, so the eleventh gets its row, and nobody a second.
        await tellCopyFailures(host().admin, actor, { failed, tries: 7 });
        expect(await toldEach()).toEqual(Array(11).fill(1));
      });

      it('tells of a second copy that starts to fail at run 4 within the hour, at run 7', async () => {
        const at = await provision(false);
        await moveAway({ PLATFORM_SECRET: 'test-secret', ...failing }, [at]);
        expect(await runs(at.t, at.s, ['fail', 'fail', 'fail'])).toEqual([0, 0, 1]);
        const second = { ...at, s: scopeId.parse(ulid()) };
        await at.h.provisionScope(actor, { tenantId: tenantId.parse(at.t), scopeId: second.s });
        await at.h.admin.activateScope(actor, tenantId.parse(at.t), second.s);
        await moveAway({ PLATFORM_SECRET: 'test-secret', ...failing }, [second]);
        expect(await runs(at.t, second.s, ['fail', 'fail', 'fail', 'fail'], 3)).toEqual([0, 0, 0, 1]);
        expect((await told(second.s))[0]!.message).toContain("the tenant's copy clean-up has failed 7 runs in a row");
      });

      /**
       * A move that died before its bind leaves a pending copy. A run that fails on it claims it for a lease, so the
       * next run finds nothing it may claim and clears the count: 1, 0, 1, 0, never three. Judged by its move's age.
       * BUDGET: once told, such a run (about one a lease) adds one ledger read, its access row, and nothing else.
       */
      it('tells staff of a pending copy it cannot settle by its move\'s age, as the count never reaches three', async () => {
        const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
        const dead = async (began: number) => {
          const at = await provision(false);
          // The process's mint never goes back in time, so an id from the past is its time half and a fresh random half.
          const moveId = ulidFloor(began).slice(0, 10) + ulid().slice(10);
          await deadMove(at, 'copy-dead', moveId, 'restored');
          return { ...at, moveId };
        };
        // Its claim run out, as a lease later: what the next run after a failing one meets every other time.
        const expire = () => runInDurableObject(directory, (_i, state) => {
          state.storage.sql.exec("UPDATE scope_script_copies SET lease_until = ? WHERE script_ref = 'copy-dead'", new Date(Date.now() - 1).toISOString());
        });
        const thrown: number[] = [];
        const pendingRuns = async (t: string, s: string, n: number, measured = false) => {
          const counts: number[] = [];
          const key = `row:copies:${t}`;
          for (let i = 0; i < n; i++) {
            // The directory is another object, so its lease is moved between runs, never inside one.
            if (i % 2 === 0 && !measured) await expire();
            await runInDurableObject(ownerOf(t), async (_instance, state) => {
              const owner = new TenantDueWorkDO(state, { ...env, PLATFORM_SECRET: 'test-secret', ...failing } as never);
              if (i === 0) await owner.ensure(t, [{ kind: 'copies', unit: t, dueAt: Date.now() - 1 }]);
              const row = await state.storage.get<TenantDueRow>(key);
              await state.storage.put(key, { ...row, nextAt: Date.now() - 1 });
              await state.storage.setAlarm(Date.now() + 60_000);
              await owner.alarm();
              thrown.push((await state.storage.get<TenantDueRow>(key))?.thrownRuns ?? 0);
            });
            if (!measured) counts.push((await told(s)).length);
          }
          await runInDurableObject(ownerOf(t), (_instance, state) => state.storage.deleteAll());
          return counts;
        };
        const pendingOf = async ({ h, t, s }: { h: CloudflareScopeHost; t: string; s: string }) =>
          (await h.admin.listScopeScriptCopies(actor, { tenantId: tenantId.parse(t), scopeId: scopeId.parse(s) })).find((c) => c.scriptRef === 'copy-dead')?.state;

        // A move begun within three leases is still the count's, and the count never gets there.
        const young = await dead(Date.now() - 60_000);
        expect(await pendingRuns(young.t, young.s, 4)).toEqual([0, 0, 0, 0]);
        expect(thrown).toEqual([1, 0, 1, 0]);
        expect(await pendingOf(young)).toBe('pending');

        thrown.length = 0;
        const began = Date.now() - 3 * 30 * 60_000 - 60_000;
        const old = await dead(began);
        expect(await pendingRuns(old.t, old.s, 10)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
        expect(thrown).toEqual([1, 0, 1, 0, 1, 0, 1, 0, 1, 0]);
        expect(await pendingOf(old)).toBe('pending');
        const [row] = await told(old.s);
        expect(row).toMatchObject({ tenantId: null, scopeId: old.s, status: null });
        expect(row!.message).toBe(
          `scope ${old.s}, move ${old.moveId}: the move began at ${new Date(began).toISOString()} and never bound, and the copy it left could not be settled since; the log has the words`,
        );
        // A failing run once told: the copy's claim and the run's reads, as before, and the one ledger read's access row.
        await expire();
        expect(await writtenBy(() => pendingRuns(old.t, old.s, 1, true))).toEqual({ _substrat_access_log: 9, scope_script_copies: 1 });
      });

      /**
       * BUDGET: the rows one failing run writes in the directory, per table, counted with the SQL cursor's
       * `rowsWritten` (index entries included). Only the third run in a row and every 4th after it read the
       * ledger (one access-log row); only the first of those on a day writes the staff row.
       */
      it('writes the staff row only on the third run, and reads the ledger again only on every 4th after it', async () => {
        // Another scope told first, so the issue its rows count on exists and every run below meets it the same way.
        const first = await provision(false);
        await moveAway({ PLATFORM_SECRET: 'test-secret', ...failing }, [first]);
        await runs(first.t, first.s, ['fail'], 2, false);
        const one = await provision(false);
        await moveAway({ PLATFORM_SECRET: 'test-secret', ...failing }, [one]);
        const run = (thrownBefore: number) => writtenBy(() => runs(one.t, one.s, ['fail'], thrownBefore, false));
        // What a failing run writes when nobody is told, as it did before staff were: the copy's touch and its reads' access rows.
        const failingRun = { _substrat_access_log: 6, scope_script_copies: 1 };
        expect(await run(0)).toEqual(failingRun);
        expect(await run(1)).toEqual(failingRun);
        // The third: one ledger read (its access row), one staff row, counted on the existing issue.
        expect(await run(2)).toEqual({ _substrat_access_log: 9, _substrat_issues: 2, _substrat_ops_failures: 8, scope_script_copies: 1 });
        expect(await run(3)).toEqual(failingRun);
        expect(await run(5)).toEqual(failingRun);
        // The 7th (3 + 4), about an hour on: the ledger is read again, and today's row is found, so nothing more is
        // written. Some 24 such reads a day for one failing copy, each its access row.
        expect(await run(6)).toEqual({ ...failingRun, _substrat_access_log: 9 });
        expect(await told(one.s)).toHaveLength(1);
      });
    });
  });

  it('an app past its retention that holds a plugin is left whole, and is asked again a day later (D-84)', async () => {
    const { h, t, s } = await provision(false);
    await h.admin.recordScopePlugin(actor, t, s, 'notes@0', null, {
      plugin: 'notes@0', scopeId: scopeId.parse(ulid()), app: 'todo', contracts: ['@notes/notepad@1'], resolve: 'todo/people/resolve', state: 'removed',
    });
    await h.admin.archiveScope(actor, t, s);
    await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) => {
      state.storage.sql.exec('UPDATE scopes SET archived_at = ? WHERE scope_id = ?', new Date(Date.now() - 3 * 86_400_000).toISOString(), s);
    });
    // It has the copy a retention reap waits for, so the plugin alone stands in the way.
    const held = new Map<string, { body: string; customMetadata?: Record<string, string> }>();
    const bucket = {
      put: async (key: string, body: string, o?: { customMetadata?: Record<string, string> }) => void held.set(key, { body, ...o }),
      get: async (key: string) => { const o = held.get(key); return o ? { ...o, text: async () => o.body } : null; },
      delete: async (key: string | string[]) => [key].flat().forEach((k) => held.delete(k)),
      list: async ({ prefix, delimiter }: { prefix?: string; delimiter?: string } = {}) => ({
        objects: [...held].filter(([k]) => k.startsWith(prefix ?? '') && !(delimiter && k.slice(prefix?.length ?? 0).includes(delimiter))).map(([key, o]) => ({ key, size: o.body.length, customMetadata: o.customMetadata })),
        truncated: false,
      }),
    };
    const copy = createR2BackupStore(bucket).begin({ vertical: null, header: { tenantId: t, scopeId: s, capturedAt: new Date().toISOString(), stores: [] }, erasureEpoch: 0 });
    await copy.put('stage', 0, { kind: 'page', tables: [] });
    await copy.commit({ stageId: 'stage', entries: 1, tables: 0, storeEntries: [] });
    await fire(t, [{ kind: 'retention', unit: s, dueAt: Date.now() - 1 }], { SCOPE_RETENTION_DAYS: '1', SCOPE_BACKUPS: bucket });
    expect((await h.admin.listOpsFailures(actor, {})).filter((f) => f.scopeId === s)).toEqual([expect.objectContaining({ operation: 'scope.retention-reap', stage: 'plugin-inside', message: expect.stringMatching(/'notes@0'/) })]);
    // Refused before the claim, so the scope is whole.
    expect(await h.admin.getScopeRecord(actor, t, s)).toMatchObject({ status: 'archived' });
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      const row = await state.storage.get<{ nextAt: number; heldReason?: string }>(`row:retention:${s}`);
      expect([row!.nextAt > Date.now() + 23 * 3_600_000, row!.heldReason]).toEqual([true, 'plugin-inside']);
      await state.storage.deleteAlarm();
    });
  });

  it('a team past its deadline whose app holds a plugin is left whole, told of, and asked again a day later (D-84)', async () => {
    const { h, t, s } = await provision(false);
    await h.admin.recordScopePlugin(actor, t, s, 'notes@0', null, {
      plugin: 'notes@0', scopeId: scopeId.parse(ulid()), app: 'todo', contracts: ['@notes/notepad@1'], resolve: 'todo/people/resolve', state: 'installed',
    });
    await h.admin.setTenantStatus(actor, t, 'deleting');
    await fire(t, [{ kind: 'tenant', unit: t, dueAt: Date.now() - 1 }], { TENANT_RETENTION_DAYS: '0' });
    expect(await h.admin.listOpsFailures(actor, { operation: 'tenant.reap', tenantId: t })).toEqual([expect.objectContaining({ stage: 'plugin-inside', scopeId: null, message: expect.stringMatching(/'notes@0'/) })]);
    expect([(await h.admin.getTenant(actor, t))?.status, (await h.admin.getScopeRecord(actor, t, s))?.status]).toEqual(['deleting', 'active']);
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      const row = await state.storage.get<{ nextAt: number; heldReason?: string }>(`row:tenant:${t}`);
      expect([row!.nextAt > Date.now() + 23 * 3_600_000, row!.heldReason]).toEqual([true, 'plugin-inside']);
      await state.storage.deleteAlarm();
    });
  });

  /**
   * BUDGET: the rows one daily run writes for an app held back by an owed erasure, per table, counted with the SQL
   * cursor's `rowsWritten` (index entries included) in the directory.
   */
  it('an app past its retention with an erasure owed is asked again a day later, one record a run, whatever the pass hands over', async () => {
    const { h, t, s } = await provision(false);
    await h.admin.archiveScope(actor, t, s);
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    await runInDurableObject(directory, (_instance, state) => {
      state.storage.sql.exec('UPDATE scopes SET archived_at = ? WHERE scope_id = ?', new Date(Date.now() - 3 * 86_400_000).toISOString(), s);
    });
    await h.admin.holdOwedErasure!(actor, t, s, ulid(), null);
    const bindings = { SCOPE_RETENTION_DAYS: '1' };
    const item: TenantDueItem = { kind: 'retention', unit: s, dueAt: Date.now() - 1 };
    const table = (q: string): string => /\b(?:INTO|UPDATE)\s+"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(q)?.[1] ?? q.slice(0, 40);
    const written = async (run: () => Promise<void>): Promise<Record<string, number>> => {
      await runInDurableObject(directory, (_i, state) => {
        const sql = state.storage.sql;
        const exec = sql.exec.bind(sql);
        const open: { q: string; c: { rowsWritten: number } }[] = [];
        Object.assign(globalThis, { __owedOpen: open, __owedExec: exec });
        sql.exec = ((q: string, ...b: unknown[]) => {
          const c = exec(q, ...b);
          open.push({ q, c });
          return c;
        }) as typeof sql.exec;
      });
      try {
        await run();
      } finally {
        // eslint-disable-next-line no-unsafe-finally
        return runInDurableObject(directory, (_i, state) => {
          const g = globalThis as unknown as { __owedOpen: { q: string; c: { rowsWritten: number } }[]; __owedExec: typeof state.storage.sql.exec };
          state.storage.sql.exec = g.__owedExec;
          const per: Record<string, number> = {};
          for (const { q, c } of g.__owedOpen) if (c.rowsWritten) per[table(q)] = (per[table(q)] ?? 0) + c.rowsWritten;
          return per;
        });
      }
    };
    const records = async () => (await h.admin.listOpsFailures(actor, {})).filter((f) => f.operation === 'scope.retention-reap' && f.scopeId === s);

    const first = await written(() => fire(t, [item], bindings));
    // One failure row with its index entries, and the run's own directory reads in the access log (K-24). The issue
    // and finding that stand for the class are opened here or were already open, so they are pinned on the second run.
    expect({ ops: first._substrat_ops_failures, access: first._substrat_access_log }, `first run, per table: ${JSON.stringify(first)}`).toEqual({ ops: 8, access: 9 });
    const [record] = await records();
    expect(record).toMatchObject({ stage: 'erasure-owed', code: 'unavailable' });
    expect((await h.admin.getScopeRecord(actor, t, s))?.status).toBe('archived');
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      const key = `row:retention:${s}`;
      const row = await state.storage.get<{ nextAt: number; heldReason?: string; heldRuns?: number }>(key);
      expect(row?.nextAt).toBeGreaterThan(Date.now() + 23 * 3_600_000);
      // Held for its own reason, so the wait for a copy is not counted from it.
      expect([row?.heldReason, row?.heldRuns]).toEqual(['erasure-owed', 1]);
      // The next pass hands the same item over, past due as it is: the day's wait stands, and nothing runs.
      const owner = new TenantDueWorkDO(state, { ...env, ...bindings } as never);
      await owner.ensure(t, [item]);
      expect(await state.storage.get(key)).toEqual(row);
      await state.storage.deleteAlarm();
    });
    // A day on: the run asks again, and writes the same rows as the first.
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      const key = `row:retention:${s}`;
      await state.storage.put(key, { ...(await state.storage.get<object>(key)), nextAt: Date.now() - 1 });
    });
    const second = await written(() => fire(t, [item], bindings));
    expect(second, 'a day on, per table').toEqual({ _substrat_access_log: 9, _substrat_ops_failures: 8, _substrat_findings: 4, _substrat_issues: 2 });
    expect(await records()).toHaveLength(2);
    await runInDurableObject(ownerOf(t), async (_instance, state) => {
      expect((await state.storage.get<{ heldRuns?: number }>(`row:retention:${s}`))?.heldRuns).toBe(2);
      await state.storage.deleteAlarm();
    });
  });
});
