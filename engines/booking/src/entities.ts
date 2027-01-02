import { defineEntities } from '@substrat-run/contracts';
import { z } from 'zod';

/**
 * engine-booking's entities (#697/#707).
 *
 * The first engine with TWO entities and a parent edge INSIDE itself: a
 * reservation hangs off the resource it books. Everywhere else so far the parent
 * has been the vertical's noun, so `parents` has been empty in engine registries
 * — here the edge is genuinely the engine's, because a reservation cannot exist
 * without the resource it reserves.
 *
 * A participant is a join row: declared so that an erasure may read it (K-46), and
 * never named in an `EntityRef`.
 *
 * Erasure blanks a reservation's `note`. Whom the note is about is not on the row, so
 * the module's `onSubjectErased` decides: anyone who was on the reservation, or the one
 * who made it when nobody else was. Not its maker otherwise, or erasing one receptionist
 * would empty the notes on every customer's booking. The slot, the state and who took
 * part stay: they are ids and facts, and capacity is counted from them.
 */
export const bookingEntities = defineEntities({
  resource: {
    table: 'booking_resources',
    fields: z.object({
      id: z.string(),
      kind: z.string(),
      name: z.string(),
      capacity: z.number(),
      active: z.number(),
      created_at: z.string(),
    }),
  },
  reservation: {
    table: 'booking_reservations',
    fields: z.object({
      id: z.string(),
      resource_id: z.string(),
      starts_at: z.string(),
      ends_at: z.string(),
      state: z.enum(['held', 'confirmed', 'in_service', 'completed', 'expired', 'cancelled', 'no_show']),
      quantity: z.number(),
      expires_at: z.string().nullable(),
      fill_target: z.number().nullable(),
      note: z.string().nullable(),
      created_by: z.string(),
      created_at: z.string(),
    }),
    // The engine's OWN edge, not the vertical's: a reservation reserves a
    // resource, and that is true in every vertical that composes this.
    parents: ['resource'],
    erasable: ['note'],
    erasure: { mode: 'custom' },
  },
  'booking-participant': {
    table: 'booking_participants',
    fields: z.object({
      id: z.string(),
      reservation_id: z.string(),
      party_ref: z.string(),
      share_amount: z.string().nullable(),
      share_currency: z.string().nullable(),
      joined_at: z.string(),
      left_at: z.string().nullable(),
    }),
  },
});

export const resourceRow = bookingEntities.resource.fields;
export const reservationRow = bookingEntities.reservation.fields;
