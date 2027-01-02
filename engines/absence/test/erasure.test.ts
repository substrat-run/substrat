/** A subject erasure in this engine's own tables (K-46): the notes go, the ledger and its sum stay. */
import { dataSubjectId, platformActorId } from '@substrat-run/contracts';
import { engineHarness } from '@substrat-run/engine-test-kit';
import { ulid } from '@substrat-run/kernel';
import { expect, it } from 'vitest';
import {
  PERM,
  absenceModule,
  balanceAsOf,
  configureLeaveType,
  decideAbsence,
  listEntries,
  listRequests,
  recordEntry,
  requestAbsence,
  type AbsenceSubject,
} from '../src/index.js';

const person = (name: string): AbsenceSubject => ({
  ref: { entityType: 'employee', entityId: name },
  dataSubjectId: dataSubjectId.parse(ulid()),
});

it("blanks the notes on the erased person's rows, whoever wrote them, and nothing else", async () => {
  const h = await engineHarness({ modules: [absenceModule] });
  try {
    const staff = platformActorId.parse(ulid());
    const [ada, bo] = [person('ada'), person('bo')];
    const author = await h.run((ctx) => {
      configureLeaveType(ctx, { key: 'vacation' });
      for (const subject of [ada, bo]) {
        recordEntry(ctx, {
          subject,
          leaveTypeKey: 'vacation',
          entryKind: 'accrual',
          delta: '25',
          effectiveDate: '2030-01-01',
          note: `agreed with ${subject.ref.entityId}`,
        });
        const request = requestAbsence(ctx, {
          subject,
          leaveTypeKey: 'vacation',
          startDate: '2030-06-03',
          endDate: '2030-06-04',
          days: '2',
          note: `${subject.ref.entityId} visits a clinic`,
        });
        decideAbsence(ctx, { requestId: request.id, decision: 'approve' });
      }
      return ctx.principal;
    }, Object.values(PERM));

    const notes = (subject: AbsenceSubject) =>
      h.run(
        (ctx) => ({
          entries: listEntries(ctx, { subject: subject.ref }).map((e) => e.note),
          requests: listRequests(ctx, { subject: subject.ref }).map((r) => r.note),
          balance: balanceAsOf(ctx, { subject: subject.ref, leaveTypeKey: 'vacation' }),
        }),
        [PERM.read],
      );
    const before = { ada: await notes(ada), bo: await notes(bo) };
    expect(before.ada.entries).toContain('agreed with ada');
    expect(before.ada.requests).toEqual(['ada visits a clinic']);

    const erase = (id: string) => h.host.admin.shredSubject(staff, h.tenant, h.scope, dataSubjectId.parse(id));
    const module = absenceModule.manifest.id;
    const receipt = await erase(ada.dataSubjectId);
    expect(receipt.verticalRows).toEqual([
      { module, entityType: 'absence-entry', mode: 'blank', rows: 1 },
      { module, entityType: 'absence-request', mode: 'blank', rows: 1 },
    ]);
    expect(await notes(ada)).toEqual({
      entries: before.ada.entries.map(() => null),
      requests: [null],
      balance: before.ada.balance,
    });
    expect(await notes(bo)).toEqual(before.bo);

    // The one who wrote and decided is not who the rows are about.
    expect((await erase(author)).verticalRows?.map((r) => r.rows)).toEqual([0, 0]);
    expect(await notes(bo)).toEqual(before.bo);
  } finally {
    await h.close();
  }
});
