/**
 * K-69 (rfc/tenant-scale.md §7.5): who a promote's warm-up wakes (`reconcileWarmupPlan`). The
 * directory is a fake: the rule under test is the selection, and the reconcile rule it reuses
 * (`provisionReconcileTarget`) has its own suite.
 */
import { describe, expect, it } from 'vitest';
import { STALE_SCOPES_LIMIT_MAX, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type Scope, type StaleScope, type StaleScopeTake } from '@substrat-run/contracts';
import { reconcileWarmupEnabled, reconcileWarmupPlan } from '../src/index.js';

const actor = platformActorId.parse(ulid());
const T = tenantId.parse(ulid());
const SLUG = 'warm';
const REF = 'warm-serving';
const V2 = 'v2';
const DONE = { provisionedVersionId: V2, retirementsFinishedVersionId: V2, boundShapes: { versionId: V2 } };

const scope = (over: Partial<Scope> = {}): Scope =>
  ({
    id: scopeId.parse(ulid()),
    tenantId: T,
    vertical: SLUG,
    status: 'active',
    kind: null,
    forkedFrom: null,
    servingRef: REF,
    verticalVersionId: 'v1',
    provisionedVersionId: 'v1',
    ...over,
  }) as unknown as Scope;

const idleRow = (s: Scope, vertical = SLUG) => ({ scopeId: s.id, tenantId: T, vertical, finding: 'idle' }) as unknown as StaleScope;

const take = (idleJudged: boolean | null) => ({ day: '2026-12-01', idleJudged }) as unknown as StaleScopeTake;
const JUDGED = [take(true), take(false)];

const admin = (scopes: Scope[], idle: StaleScope[] | null, takes: StaleScopeTake[] = JUDGED) =>
  ({
    listScopes: async () => scopes,
    verticalServing: async () => ({ ref: REF, versionId: V2 }),
    ...(idle ? { listStaleScopes: async () => idle, listStaleScopeTakes: async () => takes } : {}),
  }) as unknown as Parameters<typeof reconcileWarmupPlan>[0];

describe('PROVISION_RECONCILE_WARMUP', () => {
  it('is on only when it says on', () => {
    expect([undefined, '', 'off', 'true', '1'].map(reconcileWarmupEnabled)).toEqual([false, false, false, false, false]);
    expect(reconcileWarmupEnabled(' On ')).toBe(true);
  });
});

describe('reconcileWarmupPlan (K-69)', () => {
  it('wakes the primary installs behind on what they run, in scope order, and leaves the idle ones to their own wake', async () => {
    const behind = [scope(), scope(), scope()];
    const upToDate = scope(DONE);
    const preview = scope({ kind: 'preview' });
    const fork = scope({ forkedFrom: behind[0]!.id });
    const idle = scope();
    const plan = await reconcileWarmupPlan(
      admin([...behind, upToDate, preview, fork, idle], [idleRow(idle), idleRow(behind[1]!, 'other-app')]),
      actor,
      SLUG,
    );
    const expected = behind.map((s) => s.id as string).sort();
    expect(plan).toEqual({ targets: expected.map((id) => ({ tenantId: T, scopeId: id })), idle: 1 });
  });

  it('warms nothing, and says why, when it cannot tell an idle install', async () => {
    const one = scope();
    const none = await reconcileWarmupPlan(admin([one], null), actor, SLUG);
    expect(none).toMatchObject({ targets: [], idle: 0, skipped: expect.stringMatching(/no stale-scopes report/) });
    for (const takes of [[], [take(false), take(null)]]) {
      const unjudged = await reconcileWarmupPlan(admin([one], [], takes), actor, SLUG);
      expect(unjudged).toMatchObject({ targets: [], idle: 0, skipped: expect.stringMatching(/judged idle/) });
    }
    const full = Array.from({ length: STALE_SCOPES_LIMIT_MAX }, () => idleRow(scope()));
    const crowded = await reconcileWarmupPlan(admin([one], full), actor, SLUG);
    expect(crowded).toMatchObject({ targets: [], idle: 0, skipped: expect.stringMatching(/more than one read holds/) });
  });
});
