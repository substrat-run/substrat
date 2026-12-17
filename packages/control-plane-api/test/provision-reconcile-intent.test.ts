/**
 * K-69 (rfc/tenant-scale.md §7.5): the control plane's half of the on-wake provision reconcile. The
 * scope's half (which wakes ask) is adapter-cloudflare/test/reconcile-on-wake.test.ts; this is what
 * the drain does with an ask, over a fake directory and a fake reach.
 */
import { describe, expect, it } from 'vitest';
import {
  PROVISION_RECONCILE_KIND,
  instant,
  platformActorId,
  platformRequestId,
  provisionReconcileResult,
  scopeId,
  tenantId,
  type PlatformRequest,
  type ProvisionReconcileResult,
  type Scope,
} from '@substrat-run/contracts';
import { seatedContractsOf, ulid, type ContractBindingTo, type ReconcileOutcome } from '@substrat-run/kernel';
import { drainScopePlatformRequests, type PlatformDrainContext } from '../src/platform-drain.js';
import { provisionReconcileHandler, reconcileOnWakeEnabled, runOwnedReconcile } from '../src/provision-reconcile-intent.js';
import type { InstallReconcileDeps } from '../src/provision-reconcile-intent.js';

const T = tenantId.parse(ulid());
const S = scopeId.parse(ulid());
const ACTOR = platformActorId.parse(ulid());
const ctx: PlatformDrainContext = {
  tenantId: T,
  scopeId: S,
  vertical: 'acme',
  scope: { kind: 'primary', forkedFrom: null },
  lifecycle: { scope: 'active', tenant: 'active' },
};
const ask = (): PlatformRequest => ({
  id: platformRequestId.parse(ulid()),
  kind: PROVISION_RECONCILE_KIND,
  payload: { wokeOn: 'v4' },
  requestedBy: { system: 'reconcile-on-wake' },
  impersonation: null,
  status: 'pending',
  attempts: 0,
  lastError: null,
  failure: null,
  result: null,
  requestedAt: instant.parse(new Date().toISOString()),
  settledAt: null,
});

/** An install idle since v1, now running v4 on the stable script, and the calls the handler made. */
function world(over: Partial<Scope> = {}, reach: (target: string) => Promise<'unsupported' | ReconcileOutcome> = async () => ({ retirementsFinished: true })) {
  const calls: string[] = [];
  const bindings: ContractBindingTo[] = [];
  const rec = {
    id: S,
    tenantId: T,
    vertical: 'acme',
    status: 'active',
    kind: 'primary',
    forkedFrom: null,
    verticalVersionId: 'v1',
    servingRef: 'acme-live',
    provisionedVersionId: 'v1',
    retirementsFinishedVersionId: 'v1',
    boundShapes: { versionId: 'v1', types: [], entitlements: [] },
    ...over,
  } as unknown as Scope;
  const deps: InstallReconcileDeps = {
    actor: ACTOR,
    admin: {
      getScopeRecord: async () => (calls.push('read'), rec),
      contractBindingsTo: async () => bindings,
      listEntitlements: async () => [],
      verticalServing: async () => ({ ref: 'acme-live', versionId: 'v4', doClasses: [], migrationTag: 't' }),
      markScopeProvisioned: async (_a, _t, _s, version, outcome) => {
        calls.push(`mark ${version} ${JSON.stringify(outcome)}`);
        Object.assign(rec, {
          provisionedVersionId: version,
          retirementsFinishedVersionId: outcome?.retirementsFinished ? version : null,
          boundShapes: outcome?.boundShapes
            ? { versionId: version, types: outcome.boundShapes, entitlements: outcome.entitlements, ...(outcome.contracts ? { contracts: outcome.contracts } : {}) }
            : null,
        });
      },
    },
    reconcile: async (_t, _s, target) => (calls.push(`reconcile ${target}`), reach(target)),
  };
  const handler = (enabled = true, deliveryPath?: ProvisionReconcileResult['deliveryPath']) =>
    provisionReconcileHandler({ ...deps, enabled, ...(deliveryPath ? { deliveryPath } : {}) });
  return { calls, handler, deps, bindings };
}

describe('the provision-reconcile intent handler (K-69)', () => {
  it('reconciles an install that slept through several promotes against the version it runs, and writes that receipt', async () => {
    const { calls, handler } = world();
    await expect(handler()(ctx, ask())).resolves.toEqual({ status: 'done', result: { outcome: 'reconciled', versionId: 'v4' } });
    expect(calls).toEqual(['read', 'reconcile v4', 'mark v4 {"retirementsFinished":true}']);
  });

  it('runs nothing for an install already reconciled, a copy, a 501 (no receipt), or with the switch off', async () => {
    const current = world({ provisionedVersionId: 'v4', retirementsFinishedVersionId: 'v4', boundShapes: { versionId: 'v4', types: [], entitlements: [] } });
    await expect(current.handler()(ctx, ask())).resolves.toEqual({ status: 'done', result: { outcome: 'up-to-date', versionId: 'v4' } });
    expect(current.calls).toEqual(['read']);

    const copy = world({ kind: 'preview' });
    await expect(copy.handler()(ctx, ask())).resolves.toMatchObject({ result: { outcome: 'not-an-install' } });
    expect(copy.calls).toEqual(['read']);

    const unsupported = world({}, async () => 'unsupported');
    await expect(unsupported.handler()(ctx, ask())).resolves.toEqual({ status: 'done', result: { outcome: 'unsupported', versionId: 'v4' } });
    expect(unsupported.calls).toEqual(['read', 'reconcile v4']);

    const off = world();
    await expect(off.handler(false)(ctx, ask())).resolves.toEqual({ status: 'done', result: { outcome: 'switched-off' } });
    expect(off.calls).toEqual([]);
    expect([undefined, '', 'on', 'yes'].map(reconcileOnWakeEnabled)).toEqual([true, true, true, true]);
    expect(['off', ' OFF ', '0', 'false'].map(reconcileOnWakeEnabled)).toEqual([false, false, false, false]);
  });

  it('a refused reconcile writes no receipt and leaves the ask pending, so the next drain retries it', async () => {
    const { calls, handler } = world({}, async () => {
      throw new Error('the deployment answered 503');
    });
    const settled: unknown[] = [];
    const report = await drainScopePlatformRequests(
      {
        listPlatformRequests: async () => [ask()],
        settlePlatformRequest: async (_t, _s, _id, body) => void settled.push(body),
      },
      ctx,
      { [PROVISION_RECONCILE_KIND]: handler() },
    );
    expect(report).toMatchObject({ pending: 1, done: 0, failed: 0 });
    expect(settled).toEqual([expect.objectContaining({ status: 'pending', lastError: 'the deployment answered 503' })]);
    expect(calls).toEqual(['read', 'reconcile v4']);
  });

  it.each(['broker-kick', 'drain'] as const)('journals the %s path on an up-to-date install', async (deliveryPath) => {
    const current = world({ provisionedVersionId: 'v4', retirementsFinishedVersionId: 'v4', boundShapes: { versionId: 'v4', types: [], entitlements: [] } });
    const intent = { ...ask(), payload: { wokeOn: 'v4', deliveryPath: 'invented-by-caller' } };
    const settled: unknown[] = [];
    const report = await drainScopePlatformRequests(
      {
        listPlatformRequests: async () => [intent],
        settlePlatformRequest: async (_t, _s, _id, body) => void settled.push(provisionReconcileResult.parse(body.result)),
      },
      ctx,
      { [PROVISION_RECONCILE_KIND]: current.handler(true, deliveryPath) },
    );
    expect(report).toMatchObject({ done: 1, pending: 0, failed: 0 });
    expect(settled).toEqual([{ outcome: 'up-to-date', versionId: 'v4', deliveryPath }]);
    expect(current.calls).toEqual(['read']);
  });
});

describe('an install reconciled from its tenant alarm (K-69, RECONCILE_OWNER)', () => {
  it('asks again while the reconcile leaves something open, and is done once nothing is owed', async () => {
    const answers: ReconcileOutcome[] = [
      { retirementsFinished: false, boundShapes: [], entitlements: [] },
      { retirementsFinished: true, boundShapes: [], entitlements: [] },
    ];
    const open = world({}, async () => answers.shift()!);
    await expect(runOwnedReconcile(open.deps, T, S)).resolves.toBe('retry');
    await expect(runOwnedReconcile(open.deps, T, S)).resolves.toBe('done');
    open.calls.length = 0;
    await expect(runOwnedReconcile(open.deps, T, S)).resolves.toBe('done');
    expect(open.calls).toEqual(['read']);
  });

  it('a contract binding the install has not delivered makes it due, and once delivered it is settled', async () => {
    const bound = world({ provisionedVersionId: 'v4', retirementsFinishedVersionId: 'v4', boundShapes: { versionId: 'v4', types: [], entitlements: [] } } as never, async () => ({
      retirementsFinished: true, boundShapes: [], entitlements: [], contracts: seatedContractsOf(bound.bindings),
    }));
    await expect(runOwnedReconcile(bound.deps, T, S)).resolves.toBe('done');
    expect(bound.calls).toEqual(['read']);
    bound.bindings.push({ callerScopeId: S, vertical: 'caller', contracts: ['acme.orders'] });
    await expect(runOwnedReconcile(bound.deps, T, S)).resolves.toBe('done');
    expect(bound.calls).toContain('reconcile v4');
    bound.calls.length = 0;
    await expect(runOwnedReconcile(bound.deps, T, S)).resolves.toBe('done');
    expect(bound.calls).toEqual(['read']);
  });
});
