import { describe, it, expect } from 'vitest';
import { dataSubjectId } from '@substrat-run/contracts';
import { engineHarness } from '@substrat-run/engine-test-kit';
import {
  PERM,
  absenceManifest,
  absenceModule,
  cancelAbsence,
  configureLeaveType,
  decideAbsence,
  expireStaleRequests,
  recordEntry,
  requestAbsence,
} from '../src/index.js';

/**
 * The payloads engine-absence states for its events (#3367) are the payloads it emits.
 * `emittedPayloads` is declarative — the host never reads it — so nothing else would notice a
 * schema that drifted from an emit site: the generated `asyncapi.json` would publish the wrong
 * shape and stay green under its own `--check`. The compile-time half (`payloadSchemasFor` in
 * `src/events.ts`) holds each schema to its payload type; this holds the type to the bytes.
 *
 * Every type is emitted at least once — both arms of `absence.decided`, a cancellation of a
 * pending and of an approved request, and the sweep's expiry — and every outbox row is parsed by
 * the schema the module states for its (type, schemaVersion).
 */
describe('engine-absence emitted payloads (#3367)', () => {
  it('states one payload per type it emits, and every emitted payload parses under it', async () => {
    const key = (e: { type: string; schemaVersion: number }) => `${e.type}@v${e.schemaVersion}`;
    const declared = new Map((absenceModule.emittedPayloads ?? []).map((e) => [key(e), e.payload]));
    expect([...declared.keys()].sort()).toEqual(absenceManifest.events.emits.map(key).sort());

    const h = await engineHarness({ modules: [absenceModule] });
    try {
      const subject = {
        ref: { entityType: 'employee', entityId: 'emp-1' },
        dataSubjectId: dataSubjectId.parse(`01JABSENCE${'A'.repeat(15)}1`),
      };
      const ask = (ctx: Parameters<typeof requestAbsence>[0], startDate: string, days: string) =>
        requestAbsence(ctx, { subject, leaveTypeKey: 'vacation', startDate, endDate: startDate, days });
      await h.run(
        (ctx) => {
          configureLeaveType(ctx, { key: 'vacation', floor: '-2.5' });
          recordEntry(ctx, { subject, leaveTypeKey: 'vacation', entryKind: 'accrual', delta: '25', effectiveDate: '2030-01-01' });
          const approved = ask(ctx, '2030-07-01', '1.5');
          decideAbsence(ctx, { requestId: approved.id, decision: 'approve' });
          cancelAbsence(ctx, { requestId: approved.id });
          decideAbsence(ctx, { requestId: ask(ctx, '2030-08-01', '1').id, decision: 'reject' });
          cancelAbsence(ctx, { requestId: ask(ctx, '2030-09-01', '1').id });
          ask(ctx, '2020-01-01', '1');
          expect(expireStaleRequests(ctx).expired).toBe(1);
        },
        [PERM.read, PERM.request, PERM.approve, PERM.configure],
      );

      const rows = absenceManifest.events.emits.flatMap((e) => h.eventsOfType(e.type));
      expect(new Set(rows.map(key))).toEqual(new Set(declared.keys()));
      expect(new Set(h.eventsOfType('absence.decided').map((r) => (r.payload as { decision: string }).decision))).toEqual(
        new Set(['approved', 'rejected']),
      );
      const refused = rows.flatMap((r) => {
        const result = declared.get(key(r))!.safeParse(r.payload);
        return result.success ? [] : [{ type: r.type, payload: r.payload, issues: result.error.issues }];
      });
      expect(refused).toEqual([]);
    } finally {
      await h.close();
    }
  });
});
