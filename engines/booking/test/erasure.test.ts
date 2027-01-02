/** A subject erasure in this engine's own tables (K-46): whose note goes, and that the booking itself stays. */
import { dataSubjectId, platformActorId } from '@substrat-run/contracts';
import { engineHarness } from '@substrat-run/engine-test-kit';
import { ulid } from '@substrat-run/kernel';
import { expect, it } from 'vitest';
import {
  PERM,
  bookingModule,
  createResource,
  getReservation,
  holdReservation,
  joinReservation,
  leaveReservation,
  listReservations,
} from '../src/index.js';

it("blanks the note on a participant's reservation, and on one its maker holds alone, and keeps the slots", async () => {
  const h = await engineHarness({ modules: [bookingModule] });
  try {
    const all = Object.values(PERM);
    const [ada, bo] = [dataSubjectId.parse(ulid()), dataSubjectId.parse(ulid())];
    const reception = await h.run((ctx) => {
      const court = createResource(ctx, { kind: 'court', name: 'Court 1' });
      const hold = (hour: number, note: string) =>
        holdReservation(ctx, {
          resourceId: court.id,
          startsAt: `2030-01-01T${hour}:00:00Z`,
          endsAt: `2030-01-01T${hour + 1}:00:00Z`,
          expiresAt: '2029-12-31T00:00:00Z',
          note,
        }).id;
      const left = hold(10, 'ada left');
      const { participant } = joinReservation(ctx, { reservationId: left, partyRef: ada });
      leaveReservation(ctx, { reservationId: left, participantId: participant.id });
      const both = hold(11, 'ada and bo');
      for (const partyRef of [ada, bo]) joinReservation(ctx, { reservationId: both, partyRef });
      joinReservation(ctx, { reservationId: hold(12, 'bo'), partyRef: bo });
      hold(13, 'nobody on it');
      return ctx.principal;
    }, all);

    const read = () =>
      h.run((ctx) => {
        const rows = listReservations(ctx, {});
        return {
          notes: rows.map((r) => r.note),
          rest: rows.map(({ note: _, ...r }) => ({ ...r, people: getReservation(ctx, r.id).participants })),
        };
      }, all);
    const erase = (id: string) =>
      h.host.admin.shredSubject(platformActorId.parse(ulid()), h.tenant, h.scope, dataSubjectId.parse(id));
    const { notes, rest } = await read();
    expect(notes).toEqual(['ada left', 'ada and bo', 'bo', 'nobody on it']);

    // The receptionist made all four: only the one that is about nobody else.
    await erase(reception);
    expect(await read()).toEqual({ notes: ['ada left', 'ada and bo', 'bo', null], rest });
    await erase(ada);
    expect(await read()).toEqual({ notes: [null, null, 'bo', null], rest });
  } finally {
    await h.close();
  }
});
