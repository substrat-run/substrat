/**
 * K-69 (rfc/tenant-scale.md §7.5, step 5): the on-wake provision reconcile against the batched pass
 * it is meant to replace, over one directory holding every shape of install a promote leaves behind.
 * The batched phase is the kernel's own (`runPlatformSweep`), the on-wake path the control plane's
 * own handler, the count the staff route's own reading; only the directory and the reach are fakes.
 *
 * The evidence the batched pass is retired on is read-only and already kept: the progress count
 * (`GET /verticals/:slug/reconcile-progress`) and the receipts' admin-log rows, which name the path
 * that wrote them (`RECONCILE_ON_WAKE_ACTOR` or the sweep's actor).
 */
import { describe, expect, it } from 'vitest';
import { PROVISION_RECONCILE_KIND, instant, platformActorId, platformRequestId, scopeId, tenantId, type PlatformRequest, type Scope } from '@substrat-run/contracts';
import { runPlatformSweep, ulid, type FetchLike, type ScopeHost } from '@substrat-run/kernel';
import { RECONCILE_ON_WAKE_ACTOR, provisionReconcileHandler, reconcileWakeOnlyOf } from '../src/provision-reconcile-intent.js';
import { readReconcileProgress } from '../src/reconcile-progress.js';
import type { PlatformDrainContext } from '../src/platform-drain.js';

const SWEEP = platformActorId.parse('01JZ00000000000000000000SW');
const T = tenantId.parse(ulid());
const FETCH = (() => Promise.reject(new Error('not used'))) as unknown as FetchLike;
/** After the promote: the newest major's script runs v5, the earlier major's still runs v3 (K-65). */
const VERTICAL = { slug: 'acme', servingRef: 'acme-m2', servingVersionId: 'v5', earlierMajors: [{ ref: 'acme-m1', versionId: 'v3' }] };

type Row = Scope & { name: string };
type Receipt = { versionId: string | null; retirementsFinishedVersionId: string | null; boundShapes: unknown };

/** Every shape an install can be in after the promote, named for the assertions. */
function seed(): Row[] {
  const row = (name: string, over: Partial<Scope>): Row =>
    ({
      name,
      id: scopeId.parse(ulid()),
      tenantId: T,
      vertical: 'acme',
      status: 'active',
      kind: 'primary',
      forkedFrom: null,
      servingRef: 'acme-m2',
      verticalVersionId: 'v1',
      provisionedVersionId: 'v4',
      retirementsFinishedVersionId: 'v4',
      boundShapes: { versionId: 'v4', types: [], entitlements: [] },
      ...over,
    }) as unknown as Row;
  const done = (v: string) => ({ provisionedVersionId: v, retirementsFinishedVersionId: v, boundShapes: { versionId: v, types: [], entitlements: [] } });
  return [
    row('serving, receipt behind', {}),
    row('earlier major', { servingRef: 'acme-m1', ...done('v2') }),
    row('pinned', { servingRef: null, verticalVersionId: 'v7', ...done('v6') }),
    row('follow-up only', { ...done('v5'), retirementsFinishedVersionId: null }),
    row('no receipt yet', { provisionedVersionId: null, retirementsFinishedVersionId: null, boundShapes: null }),
    row('up to date', done('v5')),
    row('preview', { kind: 'preview' as Scope['kind'] }),
    row('unknown version', { servingRef: null, verticalVersionId: null }),
  ];
}

/** One directory both paths read and write, and the reach they share. */
function directory(rows: Row[]) {
  const reached: string[] = [];
  const receipts: { name: string; actor: string; versionId: string | null }[] = [];
  const nameOf = (id: string) => rows.find((r) => r.id === id)!.name;
  const admin = {
    listScopes: async (_a: unknown, filter?: { vertical?: string; status?: string }) =>
      rows.filter((r) => (!filter?.vertical || r.vertical === filter.vertical) && (!filter?.status || r.status === filter.status)),
    getScopeRecord: async (_a: unknown, _t: unknown, s: string) => rows.find((r) => r.id === s) ?? null,
    listVerticals: async () => [VERTICAL],
    contractBindingsTo: async () => [],
    listEntitlements: async () => [],
    fleetEntitlements: async () => [],
    verticalServing: async () => ({ ref: VERTICAL.servingRef, versionId: VERTICAL.servingVersionId, doClasses: [], migrationTag: 't', earlier: VERTICAL.earlierMajors }),
    listConnections: async () => [],
    markScopeProvisioned: async (actor: string, _t: unknown, s: string, versionId: string, outcome?: { retirementsFinished?: boolean; boundShapes?: string[] }) => {
      receipts.push({ name: nameOf(s), actor, versionId });
      const r = rows.find((x) => x.id === s)!;
      Object.assign(r, {
        provisionedVersionId: versionId,
        retirementsFinishedVersionId: outcome?.retirementsFinished ? versionId : null,
        boundShapes: outcome?.boundShapes ? { versionId, types: outcome.boundShapes, entitlements: [] } : null,
      });
    },
  };
  const reconcile = async (_t: unknown, s: unknown, target: unknown) => {
    reached.push(`${nameOf(s as string)} → ${String(target)}`);
    return { retirementsFinished: true, boundShapes: [] };
  };
  const host = { admin, drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }) } as unknown as ScopeHost;
  const pass = (batch?: number, wakeOnly?: string) =>
    runPlatformSweep(host, {
      actor: SWEEP,
      fetch: FETCH,
      sweepers: {},
      reconcileScopeFn: reconcile as never,
      ...(batch === undefined ? {} : { provisionReconcileBatch: batch }),
      ...(wakeOnly === undefined ? {} : { provisionReconcileWakeOnly: wakeOnly }),
    });
  const handler = provisionReconcileHandler({ admin: admin as never, actor: RECONCILE_ON_WAKE_ACTOR, enabled: true, reconcile: reconcile as never });
  /** The scope `name` wakes and its ask is drained. */
  const wake = async (name: string) => {
    const r = rows.find((x) => x.name === name)!;
    const ctx: PlatformDrainContext = { tenantId: T, scopeId: r.id, vertical: 'acme', scope: { kind: r.kind, forkedFrom: null }, lifecycle: { scope: 'active', tenant: 'active' } };
    const ask: PlatformRequest = {
      id: platformRequestId.parse(ulid()),
      kind: PROVISION_RECONCILE_KIND,
      payload: { wokeOn: 'v5' },
      requestedBy: { system: 'reconcile-on-wake' },
      impersonation: null,
      status: 'pending',
      attempts: 0,
      lastError: null,
      failure: null,
      result: null,
      requestedAt: instant.parse(new Date().toISOString()),
      settledAt: null,
    };
    return handler(ctx, ask);
  };
  const progress = () => readReconcileProgress(admin as never, SWEEP, 'acme');
  const receiptOf = (): Record<string, Receipt> =>
    Object.fromEntries(rows.map((r) => [r.name, { versionId: r.provisionedVersionId, retirementsFinishedVersionId: r.retirementsFinishedVersionId, boundShapes: r.boundShapes }]));
  return { rows, reached, receipts, pass, wake, progress, receiptOf };
}

describe('the on-wake reconcile against the batched pass (K-69 parity)', () => {
  it('reaches the same installs, against the same versions, and leaves the same receipts', async () => {
    const batched = directory(seed());
    const onWake = directory(seed());
    const before = await batched.progress();
    expect(before).toMatchObject({ installs: 7, reconciled: 1, behind: { total: 5, receipt: 4, followUp: 1 }, unknown: 1, copies: 1, complete: false });

    const report = await batched.pass();
    expect(report.provisionReconcile).toMatchObject({ behind: before.behind.total, reconciled: 5, failed: 0, deferred: 0 });

    const answers: Record<string, unknown> = {};
    for (const r of onWake.rows) answers[r.name] = ((await onWake.wake(r.name)) as { result: unknown }).result;

    // An earlier major is reconciled against its own script's version, a pinned install against
    // its bound one, and neither path touches a copy or an install whose version nobody can name.
    const expected = ['serving, receipt behind → v5', 'earlier major → v3', 'pinned → v7', 'follow-up only → v5', 'no receipt yet → v5'];
    expect([...batched.reached].sort()).toEqual([...expected].sort());
    expect(onWake.reached).toEqual(expected);
    expect(onWake.receiptOf()).toEqual(batched.receiptOf());
    expect(answers).toMatchObject({
      'up to date': { outcome: 'up-to-date', versionId: 'v5' },
      preview: { outcome: 'not-an-install' },
      'unknown version': { outcome: 'up-to-date', versionId: null },
    });
    expect(await onWake.progress()).toMatchObject({ reconciled: 6, behind: { total: 0 }, complete: true });
    expect(await batched.progress()).toMatchObject({ reconciled: 6, behind: { total: 0 }, complete: true });
  });

  it('leaves the batched pass only the installs that never woke, and the admin log says which path wrote each receipt', async () => {
    const d = directory(seed());
    await d.wake('serving, receipt behind');
    await d.wake('earlier major');
    await d.wake('no receipt yet');
    // The count says what the next pass will find, before it runs, and nothing was woken to say it.
    expect(await d.progress()).toMatchObject({ behind: { total: 2, receipt: 1, followUp: 1 }, complete: false });

    const report = await d.pass();
    expect(report.provisionReconcile).toMatchObject({ behind: 2, reconciled: 2 });
    const writtenBy = (actor: string) => d.receipts.filter((r) => r.actor === actor).map((r) => r.name).sort();
    expect(writtenBy(RECONCILE_ON_WAKE_ACTOR)).toEqual(['earlier major', 'no receipt yet', 'serving, receipt behind']);
    expect(writtenBy(SWEEP)).toEqual(['follow-up only', 'pinned']);
    expect(d.receipts).toHaveLength(5);
    expect(await d.progress()).toMatchObject({ complete: true });
  });

  // #3540: one app left to the wake (`PROVISION_RECONCILE_WAKE_ONLY`). Its installs behind on a receipt
  // are reconciled by their own asks, the classes the wake never asks for stay the pass's, and unsetting
  // it gives the pass back the install that never woke. Nothing else about the phase changes.
  it('leaves one app to its own asks, keeps first receipts and follow-ups in the pass, and the restore gives the batch back', async () => {
    const d = directory(seed());
    const writtenBy = (actor: string) => d.receipts.filter((r) => r.actor === actor).map((r) => r.name).sort();
    const wakeOnly = reconcileWakeOnlyOf(' acme ', true);
    // A handler switched off would settle every ask without reconciling, so nothing is left to it then.
    expect([wakeOnly, reconcileWakeOnlyOf('acme', false), reconcileWakeOnlyOf('acme,other', true), reconcileWakeOnlyOf(undefined, true)]).toEqual(['acme', undefined, undefined, undefined]);

    const left = await d.pass(undefined, wakeOnly);
    expect(left.provisionReconcile).toMatchObject({ behind: 5, reconciled: 2, deferred: 0, leftToWake: 3 });
    expect(writtenBy(SWEEP)).toEqual(['follow-up only', 'no receipt yet']);

    // Two of the three wake: their receipts are the wake's. The pass, still told to leave the app, does not
    // take the one that slept.
    await d.wake('serving, receipt behind');
    await d.wake('earlier major');
    expect(writtenBy(RECONCILE_ON_WAKE_ACTOR)).toEqual(['earlier major', 'serving, receipt behind']);
    expect((await d.pass(undefined, wakeOnly)).provisionReconcile).toMatchObject({ behind: 1, reconciled: 0, leftToWake: 1 });
    expect(await d.progress()).toMatchObject({ behind: { total: 1 }, complete: false });

    // Restored: unset, the next pass reconciles it as it always did.
    const restored = await d.pass(undefined, reconcileWakeOnlyOf(undefined, true));
    expect(restored.provisionReconcile).toMatchObject({ behind: 1, reconciled: 1 });
    expect(restored.provisionReconcile).not.toHaveProperty('leftToWake');
    expect(writtenBy(SWEEP)).toEqual(['follow-up only', 'no receipt yet', 'pinned']);
    expect(await d.progress()).toMatchObject({ complete: true });
  });
});
