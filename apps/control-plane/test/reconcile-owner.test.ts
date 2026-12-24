import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { CloudflareScopeHost, ControlPlaneDO, tenantDueWorkName, type TenantDueItem, type TenantDueRow } from '@substrat-run/adapter-cloudflare';
import { RECONCILE_ALARM_ACTOR } from '@substrat-run/control-plane-api';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { RECONCILE_WARMUP_CHECK_MS } from '../src/constants.js';
import { reconcileWarmupName, startReconcileWarmup } from '../src/reconcile-warmup.js';
import worker, { ReconcileWarmupDO, TenantDueWorkDO } from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * K-69 (rfc/tenant-scale.md §7.5), `RECONCILE_OWNER`: the reconciles no scope asks for run from the
 * tenant's alarm, against the real directory object. Which of its writes make an install due, what the
 * alarm then does, and that the pass hands its window over instead of reconciling it.
 */
const staff = platformActorId.parse(ulid());
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const FINISHED = [true, [] as string[]] as const;

/** A deployment that answers every reconcile, or refuses it, and the scopes it was asked for. */
function deployment(status = 200) {
  const asked: string[] = [];
  return {
    asked,
    PLATFORM_SECRET: 'test-secret',
    DISPATCH: {
      get: () => ({
        fetch: async (url: string, init: RequestInit) => {
          const path = new URL(url).pathname;
          // The install's peer grants an environment's cap is read from: none declared.
          if (path === '/internal/peer-grants') return Response.json([]);
          const body = JSON.parse(String(init.body)) as { tenantId: string; scopeId: string };
          // D-83: a named environment's scope is seated ownerless, its peers capped.
          if (path === '/internal/environment-seat') {
            asked.push(body.scopeId);
            return Response.json({ ...body, owner: null, peerCapped: true });
          }
          if (path !== '/internal/reconcile') return new Response('{}', { status: 404 });
          asked.push(body.scopeId);
          return Response.json(status === 200 ? { ...body, owner: ulid() } : { error: 'no' }, { status });
        },
      }),
    },
  };
}

/** The directory with the switch on, and what it makes due. Each call answers only once its handoff has. */
async function inDirectory(run: (plane: ControlPlaneDO, due: TenantDueItem[]) => Promise<void>, bindings: object = {}) {
  await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), async (_instance, state) => {
    const due: TenantDueItem[] = [];
    const plane = new ControlPlaneDO(state, {
      ...env, RECONCILE_OWNER: 'tenant', ...deployment(),
      TENANT_DUE_WORK: {
        idFromName: (name: string) => name,
        get: () => ({ ensure: async (_tenant: string, items: TenantDueItem[]) => void due.push(...items) }),
      },
      ...bindings,
    });
    await run(plane, due);
  });
}

async function fire(t: TenantId, s: ScopeId, bindings: object, attempts = 0): Promise<TenantDueRow | undefined> {
  const ns = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
  let left: TenantDueRow | undefined;
  await runInDurableObject(ns.get(ns.idFromName(tenantDueWorkName(t))), async (_instance, state) => {
    const owner = new TenantDueWorkDO(state, { ...env, RECONCILE_OWNER: 'tenant', ...bindings } as never);
    await owner.ensure(t, [{ kind: 'reconcile', unit: s, dueAt: Date.now() - 1 }]);
    const row = await state.storage.get<TenantDueRow>(`row:reconcile:${s}`);
    await state.storage.put(`row:reconcile:${s}`, { ...row, attempts });
    await state.storage.setAlarm(Date.now() + 60_000);
    await owner.alarm();
    left = await state.storage.get<TenantDueRow>(`row:reconcile:${s}`);
    await state.storage.deleteAll();
  });
  return left;
}

describe('K-69: an install no ask reaches is reconciled from its tenant alarm (RECONCILE_OWNER)', () => {
  const slug = `owed-${ulid().toLowerCase()}`;
  const t = tenantId.parse(ulid());
  const version = ulid();

  const install = async (extra: { kind?: string; slug?: string; forkedFrom?: ScopeId; forkedAt?: string } = {}): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host().provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, ...extra });
    await host().admin.activateScope(staff, t, s);
    await host().admin.bindScopeVersion(staff, t, s, version);
    return s;
  };
  const record = (s: ScopeId) => host().admin.getScopeRecord(staff, t, s);

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    await host().admin.createTenant(staff, { id: t, slug, name: 'Owed' });
    await host().admin.registerVertical(staff, { slug, name: 'Owed', source: 'cli', ownerTenant: t });
    await host().admin.publishVersion(staff, {
      id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-1`,
    });
  });

  it('makes an install due when it is bound, becomes active or loses its receipt, and not when its reconcile finished', async () => {
    const s = await install();
    const preview = await install({ kind: 'preview' });
    await inDirectory(async (plane, due) => {
      const armedBy = async (write: () => unknown, fresh = false): Promise<number> => {
        due.length = 0;
        await write();
        expect(due.every((item) => (item.fresh ?? false) === fresh)).toBe(true);
        expect(due.every((item) => item.kind === 'reconcile' && item.unit === s && item.dueAt > Date.now())).toBe(true);
        return due.length;
      };
      expect(await armedBy(() => plane.bindScopeVersion(s, version, slug), true)).toBe(1);
      expect(await armedBy(() => plane.markScopeProvisioned(s, version, ...FINISHED))).toBe(0);
      // A retirement left open, then shapes the deployment could not report.
      expect(await armedBy(() => plane.markScopeProvisioned(s, version, false, []))).toBe(1);
      expect(await armedBy(() => plane.markScopeProvisioned(s, version, true))).toBe(1);
      // A restore or a rewind clears the receipt: the data was replaced, so it ends a standing back-off.
      expect(await armedBy(() => plane.markScopeProvisioned(s, null), true)).toBe(1);
      expect(await armedBy(() => plane.transitionScopeOrRefusal(t, s, ['active'], 'suspended', 'suspendScope'))).toBe(0);
      expect(await armedBy(() => plane.markScopeProvisioned(s, null))).toBe(0);
      expect(await armedBy(() => plane.transitionScopeOrRefusal(t, s, ['suspended'], 'active', 'unsuspendScope'), true)).toBe(1);
      // Nothing reconciles a copy, and a refused move wrote nothing.
      expect(await armedBy(() => plane.markScopeProvisioned(preview, null))).toBe(0);
      expect(await armedBy(() => plane.bindScopeVersion(s, version, slug, 'another-version'))).toBe(0);
    });
    await inDirectory(async (plane, due) => {
      await plane.markScopeProvisioned(s, null);
      expect(due).toEqual([]);
    }, { RECONCILE_OWNER: undefined });
  });

  it('makes the install a contract binding points at due when the binding is made, moved or cleared, and when its caller is retired', async () => {
    const [caller, first, second] = [await install(), await install(), await install()];
    const contracts = JSON.stringify(['owed.orders']);
    await inDirectory(async (plane, due) => {
      const armedBy = async (write: () => unknown): Promise<string[]> => {
        due.length = 0;
        expect(await write()).toMatchObject({ ok: true });
        return due.filter((item) => item.kind === 'reconcile').map((item) => item.unit).sort();
      };
      expect(await armedBy(() => plane.setPeerBinding(t, caller, slug, first))).toEqual([]);
      expect(await armedBy(() => plane.setPeerBinding(t, caller, slug, first, contracts))).toEqual([first]);
      expect(await armedBy(() => plane.setPeerBinding(t, caller, slug, first, contracts))).toEqual([]);
      expect(await armedBy(() => plane.setPeerBinding(t, caller, slug, second))).toEqual([first, second].sort());
      expect(await armedBy(() => plane.archiveScopeFamilyOrRefusal(t, caller, ['active'], 'archiveScope'))).toEqual([second]);
      expect(await armedBy(() => plane.transitionScopeOrRefusal(t, caller, ['archived'], 'active', 'unarchiveScope'))).toEqual([caller, second].sort());
      expect(await armedBy(() => plane.setPeerBinding(t, caller, slug, null))).toEqual([second]);
    });
  });

  // D-83 with D-89: a named environment's scope is bound from its app's install's contract bindings
  // (`scopeContractBindingsIn`), so whatever moves them makes it due beside the install, and its alarm seats it
  // as an environment's: an environment never keeps a contract, personal data or a person production let go.
  it("makes a named environment of the app a contract binding points at due beside its install, and its alarm seats it as an environment's", async () => {
    const [caller, target] = [await install(), await install()];
    const name = `e${ulid().toLowerCase().slice(-6)}`;
    const staging = await install({ kind: 'preview', slug: previewScopeSlug(slug, name), forkedFrom: target, forkedAt: new Date().toISOString() });
    await host().admin.defineEnvironment(staff, { tenantId: t, vertical: slug, name });
    await inDirectory(async (plane, due) => {
      const armedBy = async (write: () => unknown): Promise<string[]> => {
        due.length = 0;
        await write();
        return [...new Set(due.filter((item) => item.kind === 'reconcile').map((item) => item.unit))].sort();
      };
      // Made, narrowed, its caller moved to another version (a promote), and cleared.
      expect(await armedBy(() => plane.setPeerBinding(t, caller, slug, target, JSON.stringify(['owed.orders', 'owed.lists'])))).toContain(staging);
      expect(await armedBy(() => plane.setPeerBinding(t, caller, slug, target, JSON.stringify(['owed.lists'])))).toContain(staging);
      expect(await armedBy(() => plane.bindScopeVersion(caller, version, slug))).toContain(staging);
      expect(await armedBy(() => plane.setPeerBinding(t, caller, slug, null))).toContain(staging);
    });
    const app = deployment();
    expect(await fire(t, staging, app)).toBeUndefined();
    expect(app.asked).toEqual([staging]);
  });

  // D-83 with D-89, fail closed: only the tenant's alarm takes back at once what production lets go, so with
  // the switch off an environment is bound from production for no contract, on the seat (which reads this
  // answer) and on the relay alike. Switched off after a seat, the next seat's answer is that nothing is held.
  it('binds a named environment from production only while the switch is on, and an unbind or a switch-off ends it', async () => {
    const other = `${slug}-pair`;
    const otherVersion = ulid();
    await host().admin.registerVertical(staff, { slug: other, name: 'Pair', source: 'cli', ownerTenant: t });
    await host().admin.publishVersion(staff, {
      id: otherVersion, verticalSlug: other, version: `1.0.${otherVersion.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${other}-1`,
    });
    const planted = async (vertical: string, v: string, extra: { kind?: string; slug?: string } = {}): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host().provisionScope(staff, { tenantId: t, scopeId: s, vertical, ...extra });
      await host().admin.activateScope(staff, t, s);
      await host().admin.bindScopeVersion(staff, t, s, v);
      return s;
    };
    const name = `e${ulid().toLowerCase().slice(-6)}`;
    const environment = async (vertical: string, v: string): Promise<ScopeId> => {
      const s = await planted(vertical, v, { kind: 'preview', slug: previewScopeSlug(vertical, name) });
      await host().admin.defineEnvironment(staff, { tenantId: t, vertical, name });
      return s;
    };
    const [caller, target] = [await planted(slug, version), await planted(other, otherVersion)];
    const [callerStaging, targetStaging] = [await environment(slug, version), await environment(other, otherVersion)];
    const off = { RECONCILE_OWNER: undefined };
    const held = (plane: ControlPlaneDO) => Promise.resolve(plane.contractBindingsTo(t, targetStaging)).then((rows) => rows.map((r) => r.callerScopeId));

    await inDirectory(async (plane) => {
      expect(await plane.setPeerBinding(t, caller, other, target, JSON.stringify(['owed.orders']))).toMatchObject({ ok: true });
      // Production itself is bound either way; it is the environment that waits for the switch.
      expect((await Promise.resolve(plane.contractBindingsTo(t, target))).map((r) => r.callerScopeId)).toEqual([caller]);
    }, off);
    await inDirectory(async (plane) => expect(await held(plane)).toEqual([]), off);
    await inDirectory(async (plane) => expect(await held(plane)).toEqual([callerStaging]));
    // Seated while on, then switched off: the directory holds nothing for it, so its next seat takes it back.
    await inDirectory(async (plane) => expect(await held(plane)).toEqual([]), off);
    await inDirectory(async (plane) => {
      expect(await plane.setPeerBinding(t, caller, other, null)).toMatchObject({ ok: true });
      expect(await held(plane)).toEqual([]);
    });
  });

  it('reconciles the install when the alarm fires, writes the receipt as itself, and then wakes nothing', async () => {
    const s = await install();
    const app = deployment();
    expect(await fire(t, s, app)).toBeUndefined();
    expect(app.asked).toEqual([s]);
    expect(await record(s)).toMatchObject({ provisionedVersionId: version, retirementsFinishedVersionId: version });
    const [receipt] = await host().admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'markScopeProvisioned', order: 'desc', limit: 1 });
    expect(receipt?.actor).toBe(RECONCILE_ALARM_ACTOR);

    // Up to date: the check reads the directory and asks the install nothing.
    expect(await fire(t, s, app)).toBeUndefined();
    expect(app.asked).toEqual([s]);
  });

  it('keeps a refused reconcile on its back-off without a receipt, and drops one the app cannot run', async () => {
    const s = await install();
    const at = Date.now();
    const refused = await fire(t, s, deployment(503));
    expect(refused).toMatchObject({ attempts: 1 });
    expect(refused!.nextAt).toBeGreaterThanOrEqual(at + 60_000);
    // One that keeps failing is asked four times a day, not on every quarter hour.
    const standing = await fire(t, s, deployment(503), 12);
    expect(standing!.nextAt).toBeGreaterThanOrEqual(at + 6 * 60 * 60_000);
    expect(await fire(t, s, deployment(501))).toBeUndefined();
    expect((await record(s))?.provisionedVersionId).toBeNull();
  });

  it('ends a standing back-off for new work, also when it lands during a run that fails, and for nothing else', async () => {
    const s = await install();
    const ns = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
    await runInDurableObject(ns.get(ns.idFromName(tenantDueWorkName(t))), async (_instance, state) => {
      const key = `row:reconcile:${s}`;
      const row = () => state.storage.get<TenantDueRow>(key);
      const later = () => Date.now() + 120_000;
      let during: (() => Promise<unknown>) | undefined;
      const app = deployment(503);
      const owner: InstanceType<typeof TenantDueWorkDO> = new TenantDueWorkDO(state, {
        ...env, RECONCILE_OWNER: 'tenant', PLATFORM_SECRET: app.PLATFORM_SECRET,
        DISPATCH: { get: () => ({ fetch: async (url: string, init: RequestInit) => (await during?.(), app.DISPATCH.get().fetch(url, init)) }) },
      } as never);
      const held = { kind: 'reconcile', unit: s, dueAt: 1, nextAt: Date.now() + 6 * 3_600_000, attempts: 10, generation: 1 } as const;

      // The pass's hand-over, and the receipt a run writes, leave it.
      await state.storage.put('tenant', t);
      await state.storage.put(key, held);
      await owner.ensure(t, [{ kind: 'reconcile', unit: s, dueAt: later() }]);
      expect(await row()).toMatchObject({ attempts: 10, nextAt: held.nextAt });
      const bound = later();
      await owner.ensure(t, [{ kind: 'reconcile', unit: s, dueAt: bound, fresh: true }]);
      expect(await row()).toMatchObject({ attempts: 0, nextAt: bound });

      // The old version's run is refused after the bind: the bind's own time stands.
      const inFlight = async (fresh: boolean): Promise<{ left: TenantDueRow | undefined; dueAt: number }> => {
        await state.storage.put(key, { ...held, nextAt: Date.now() - 1 });
        const dueAt = later();
        during = () => owner.ensure(t, [{ kind: 'reconcile', unit: s, dueAt, ...(fresh ? { fresh } : {}) }]);
        await owner.alarm();
        return { left: await row(), dueAt };
      };
      const changed = await inFlight(true);
      expect(changed.left).toMatchObject({ attempts: 0, nextAt: changed.dueAt });
      expect((await inFlight(false)).left).toMatchObject({ attempts: 11 });
      await state.storage.deleteAll();
    });
  });

  it('leaves a check on the tenant alarm for each install a promote warmed, the kick lost or not', async () => {
    const s = scopeId.parse(ulid());
    const left: TenantDueItem[] = [];
    const at = Date.now();
    const ns = Reflect.get(env, 'RECONCILE_WARMUP') as DurableObjectNamespace;
    await runInDurableObject(ns.get(ns.idFromName(reconcileWarmupName(slug))), async (_instance, state) => {
      const started = await startReconcileWarmup(state.storage, slug, version, new Date(at + 3_600_000));
      state.storage.sql.exec(`INSERT INTO warmup_targets (seq, tenant_id, scope_id) VALUES (1, ?, ?)`, t, s);
      await state.storage.put('state', { ...started, phase: 'warming', total: 1 });
      const warmup = new ReconcileWarmupDO(state, {
        ...env, ...deployment(), RECONCILE_OWNER: 'tenant', PLATFORM_DRAIN_KICK: undefined,
        TENANT_DUE_WORK: {
          idFromName: (name: string) => name,
          get: () => ({ ensure: async (_t: string, items: TenantDueItem[]) => (left.push(...items), { held: 0, started: 1, overdue: 0 }) }),
        },
      } as never);
      await warmup.alarm();
      expect(await warmup.status()).toMatchObject({ phase: 'done', woken: 0, lost: 1 });
    });
    expect(left).toEqual([{ kind: 'reconcile', unit: s, dueAt: expect.any(Number), fresh: true }]);
    expect(left[0]!.dueAt).toBeGreaterThanOrEqual(at + RECONCILE_WARMUP_CHECK_MS);
  });

  it('has the pass hand over what it would have reconciled', async () => {
    const s = await install();
    const app = deployment();
    const handed: TenantDueItem[] = [];
    const TENANT_DUE_WORK = {
      idFromName: (name: string) => name,
      get: () => ({ ensure: async (_t: string, items: TenantDueItem[]) => (handed.push(...items), { held: 0, started: items.length, overdue: 0 }) }),
    };
    // Past whatever else this pool's directory holds, so the window is not the variable.
    await worker.scheduled({} as ScheduledController, {
      ...env, ...app, RECONCILE_OWNER: 'tenant', PROVISION_RECONCILE_BATCH: '10000', TENANT_DUE_WORK,
    } as never);
    // Beside other due work for the scope (its lifecycle delivery), the reconcile is handed over and not run.
    expect(handed.filter((item) => item.unit === s && item.kind === 'reconcile')).toEqual([expect.objectContaining({ kind: 'reconcile' })]);
    expect(app.asked).not.toContain(s);
  });
});
