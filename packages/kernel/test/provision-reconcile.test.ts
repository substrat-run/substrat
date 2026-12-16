/**
 * K-69: the provision reconcile's one rule and the progress count read off it. The batched pass's
 * own behaviour stays pinned by platform-sweep.test.ts; this is what the on-wake handler and the
 * staff count add to it.
 */
import { describe, expect, it } from 'vitest';
import { instant, scopeId } from '@substrat-run/contracts';
import { seatedContractsOf } from '../src/peer.js';
import { ulid } from '../src/ulid.js';
import { provisionReconcileTarget, reconcileProgressOf } from '../src/provision-reconcile.js';

const SERVING = { ref: 'acme-live', versionId: 'v4' };
const AS_OF = instant.parse('2026-11-25T08:00:00.000Z');
type Row = Parameters<typeof reconcileProgressOf>[2][number];
const install = (over: Partial<Row> = {}): Row => ({
  id: scopeId.parse(ulid()),
  vertical: 'acme',
  status: 'active',
  kind: 'primary',
  forkedFrom: null,
  verticalVersionId: 'v1',
  servingRef: 'acme-live',
  provisionedVersionId: 'v4',
  retirementsFinishedVersionId: 'v4',
  boundShapes: { versionId: 'v4', types: [] },
  ...over,
});

describe('provisionReconcileTarget (K-69)', () => {
  it('targets the version the scope runs, not its pointer, and says whether the receipt or only its follow-up is behind', () => {
    // Idle since v1 through three promotes: its pointer is still v1, it runs v4.
    const idle = install({ provisionedVersionId: 'v1', retirementsFinishedVersionId: 'v1', boundShapes: { versionId: 'v1', types: [] } });
    expect(provisionReconcileTarget(idle, SERVING, [])).toEqual({ target: 'v4', receiptBehind: true });
    expect(provisionReconcileTarget(install({ provisionedVersionId: null }), SERVING, [])).toEqual({ target: 'v4', receiptBehind: true });
    expect(provisionReconcileTarget(install({ retirementsFinishedVersionId: null }), SERVING, [])).toEqual({ target: 'v4', receiptBehind: false });
    expect(provisionReconcileTarget(install({ boundShapes: null }), SERVING, [])).toEqual({ target: 'v4', receiptBehind: false });
    expect(provisionReconcileTarget(install(), SERVING, [])).toBeNull();
    // Off the serving script it runs its bound version; with none, there is nothing to target.
    expect(provisionReconcileTarget(install({ servingRef: null }), SERVING, [])).toEqual({ target: 'v1', receiptBehind: true });
    expect(provisionReconcileTarget(install({ servingRef: null, verticalVersionId: null }), SERVING, [])).toBeNull();
  });
});

describe('the contract bindings an install was last handed (app contracts step 5b)', () => {
  const PERSON = '@substrat/identity.person@1';
  const bound = seatedContractsOf([{ callerScopeId: 'S-notes', vertical: 'notes', contracts: [PERSON] }]);
  const FOLLOW_UP = { target: 'v4', receiptBehind: false };

  it('reseats legacy binding markers once even when the directory list has not changed', () => {
    const legacy = install({ boundShapes: { versionId: 'v4', types: [], contracts: [`notes S-notes ${PERSON}`] } });
    expect(provisionReconcileTarget(legacy, SERVING, bound)).toEqual(FOLLOW_UP);
    const refreshed = install({ boundShapes: { versionId: 'v4', types: [], contracts: bound } });
    expect(provisionReconcileTarget(refreshed, SERVING, bound)).toBeNull();
  });

  it('is due while the directory holds another list than the reconcile delivered, either way round, and not judged unread', () => {
    const handed = install({ boundShapes: { versionId: 'v4', types: [], contracts: bound } });
    expect(provisionReconcileTarget(install(), SERVING, bound)).toEqual(FOLLOW_UP);
    expect(provisionReconcileTarget(handed, SERVING, bound)).toBeNull();
    expect(provisionReconcileTarget(handed, SERVING, [])).toEqual(FOLLOW_UP);
    // The same count, another calling install.
    expect(provisionReconcileTarget(handed, SERVING, seatedContractsOf([{ callerScopeId: 'S-other', vertical: 'notes', contracts: [PERSON] }]))).toEqual(FOLLOW_UP);
    expect(provisionReconcileTarget(install(), SERVING, null)).toBeNull();
    // The progress count reads the same rule, each install against its own list.
    const reading = reconcileProgressOf('acme', 'v4', [handed, install()], SERVING, new Map([[handed.id, bound]]), AS_OF);
    expect([reading.reconciled, reading.behind.total]).toEqual([2, 0]);
  });
});

describe('reconcileProgressOf (K-69)', () => {
  it('counts every active install where it stands, idle ones included, copies and other verticals apart', () => {
    const reading = reconcileProgressOf(
      'acme',
      'v4',
      [
        install(),
        install(),
        install({ provisionedVersionId: 'v1' }),
        install({ provisionedVersionId: null }),
        install({ retirementsFinishedVersionId: 'v3' }),
        install({ servingRef: null, verticalVersionId: null, provisionedVersionId: null }),
        install({ kind: 'preview', forkedFrom: null }),
        install({ forkedFrom: 'S1' as never }),
        install({ status: 'archived', provisionedVersionId: null }),
        install({ vertical: 'other', provisionedVersionId: null }),
      ],
      SERVING,
      new Map(),
      AS_OF,
    );
    expect(reading).toEqual({
      vertical: 'acme',
      servingVersionId: 'v4',
      installs: 6,
      reconciled: 2,
      behind: { total: 3, receipt: 2, followUp: 1 },
      unknown: 1,
      running: [
        { versionId: 'v4', installs: 5, reconciled: 2 },
        { versionId: null, installs: 1, reconciled: 0 },
      ],
      receipts: [
        { versionId: 'v4', installs: 3 },
        { versionId: null, installs: 2 },
        { versionId: 'v1', installs: 1 },
      ],
      copies: 2,
      complete: false,
      asOf: AS_OF,
    });
    // Complete once nothing is left for a reconcile, an install with no nameable version included.
    expect(reconcileProgressOf('acme', 'v4', [install(), install({ servingRef: null, verticalVersionId: null })], SERVING, null, AS_OF).complete).toBe(true);
  });
});
