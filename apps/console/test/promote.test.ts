import { describe, expect, it } from 'vitest';
import type { ExportBreak } from '@substrat-run/contracts';
import { afterCopyRefusal, exportBreakAckNeeded, promoteAckSatisfied } from '../src/lib/promote';

const row = { tenantId: 't', scopeId: 's', vertical: 'acme/board', version: 'v', type: 'crm.a', schemaVersion: 1, incoming: null } as unknown as ExportBreak;

describe('the console promote dialog: the export-break acknowledgement (#1705 PR 3)', () => {
  it('is required exactly when the impact read names an app, here or in another tenant', () => {
    expect(exportBreakAckNeeded({ kind: 'ready', affected: [row], otherTenants: 0 })).toBe(true);
    expect(exportBreakAckNeeded({ kind: 'ready', affected: [], otherTenants: 2 })).toBe(true);
    expect(exportBreakAckNeeded({ kind: 'ready', affected: [], otherTenants: 0 })).toBe(false);
    // Unreadable or loading does not block: the registry's gate still refuses a breaking promote.
    expect(exportBreakAckNeeded({ kind: 'error', message: 'x' })).toBe(false);
    expect(exportBreakAckNeeded({ kind: 'loading' })).toBe(false);
  });

  it('Promote waits for every acknowledgement the dialog shows, each on its own', () => {
    const needs = { permission: true, migration: false, exportBreak: true };
    const review = { kind: 'ready', permission: null, migration: null, binding: { base: 'v1', digest: '0'.repeat(64) } } as const;
    expect(promoteAckSatisfied(needs, { permissionChange: true }, review)).toBe(false);
    expect(promoteAckSatisfied(needs, { exportBreak: true }, review)).toBe(false);
    expect(promoteAckSatisfied(needs, { permissionChange: true, exportBreak: true }, review)).toBe(true);
    expect(promoteAckSatisfied(needs, { permissionChange: true, exportBreak: true }, { ...review, binding: null })).toBe(false);
    expect(promoteAckSatisfied({ permission: false, migration: false, exportBreak: false }, {}, { kind: 'loading' })).toBe(true);
  });
});

describe('the console promote dialog: a release that takes no copy (K-79)', () => {
  // A platform-owned app with one sealed install, whose copies then do not fit: each refusal asks only
  // for its own acknowledgement, and the one given for the other is kept with what it was shown.
  it('keeps the acknowledgement that was not refused, and asks again for the one that was', () => {
    const skips = [{ scopeId: 's1', reason: 'carried away' }];
    const first = afterCopyRefusal({ migrationChange: true }, null, { none: null, skips });
    expect(first.ack).toEqual({ migrationChange: true });
    const ticked = { ...first.ack, copySkipped: ['s1'] };
    const second = afterCopyRefusal(ticked, first.gap, { none: { installs: 2, teams: 1 }, skips: null });
    expect(second).toEqual({ ack: ticked, gap: { none: { installs: 2, teams: 1 }, skips } });
    // A count that grew is asked again; the named installs stay acknowledged.
    const third = afterCopyRefusal({ ...ticked, noCopy: { installs: 2, teams: 1 } }, second.gap, { none: { installs: 3, teams: 1 }, skips: null });
    expect(third.ack).toEqual(ticked);
    expect(third.gap.none).toEqual({ installs: 3, teams: 1 });
  });
});
