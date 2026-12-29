import { z } from 'zod';
import { scopeId, tenantId } from './ids.js';

/**
 * Taking a hosted issuer (`demos/auth-server`) back to an earlier point of its own data: the
 * protocol between the control plane, whose staff routes ask, and the issuer, which does it. Every
 * path is platform-gated and addressed by the issuer's OWN scope, as `machine-client.ts`'s are:
 *
 *   - `GET  /internal/issuer-rewind`                — the points it can go back to, and whether it is closed.
 *   - `POST /internal/issuer-rewind/check`          — would it go back to this point? Changes nothing.
 *   - `POST /internal/issuer-rewind/point`          — record a point now: staff's own, or the one that undoes a rewind.
 *   - `POST /internal/issuer-rewind/start`          — go back. The issuer restarts, and comes up closed.
 *   - `POST /internal/issuer-rewind/settle`         — what became of a rewind whose answer was lost.
 *   - `POST /internal/issuer-rewind/end-everything` — end every sign-in it brought back, and open the issuer again.
 *
 * An issuer goes back only to a point it recorded itself, never across the deletion of a person, and
 * stays closed until `end-everything`. An issuer deployed before these answers 501.
 */
export const ISSUER_REWIND_PATH = '/internal/issuer-rewind';

const address = { tenantId, scopeId };
/** A point's id, and a rewind's: ULIDs, minted by the issuer and by the control plane. */
const id = z.string().min(1).max(64);

/** Before its tables changed; once a day; when staff asked; just before a rewind, to undo it. */
export const issuerPointReason = z.enum(['schema', 'daily', 'staff', 'undo']);
export type IssuerPointReason = z.infer<typeof issuerPointReason>;

export const issuerPoint = z.object({
  id,
  takenAt: z.string(),
  reason: issuerPointReason,
  /** Why the issuer cannot go back to it, in words for staff; null when it can. */
  refusal: z.string().nullable(),
});
export type IssuerPoint = z.infer<typeof issuerPoint>;

export const issuerRewindAddress = z.object(address);
export type IssuerRewindAddress = z.infer<typeof issuerRewindAddress>;

export const issuerRewindState = z.object({
  /** `open` serves. `rewound` waits for `end-everything`. `rewinding` is about to restart. `unknown`: it could not find out. */
  state: z.enum(['open', 'rewound', 'rewinding', 'unknown']),
  /** While `rewound`: from when `end-everything` is taken. */
  endFrom: z.string().nullable(),
  /** Newest first. */
  points: z.array(issuerPoint),
});
export type IssuerRewindState = z.infer<typeof issuerRewindState>;

export const issuerRewindCheck = z.object({ ...address, pointId: id });
export type IssuerRewindCheck = z.infer<typeof issuerRewindCheck>;

export const issuerPointTake = z.object({ ...address, reason: z.enum(['staff', 'undo']) });
export type IssuerPointTake = z.infer<typeof issuerPointTake>;

export const issuerRewindStart = z.object({ ...address, rewindId: id, pointId: id, undoId: id });
export type IssuerRewindStart = z.infer<typeof issuerRewindStart>;
export const issuerRewindStarted = z.object({ rewindId: id, point: issuerPoint });
export type IssuerRewindStarted = z.infer<typeof issuerRewindStarted>;

export const issuerRewindSettle = z.object({ ...address, rewindId: id });
export type IssuerRewindSettle = z.infer<typeof issuerRewindSettle>;
export const issuerRewindSettled = z.object({
  /** `restarting` is not an answer yet: ask again. The other three are final. */
  outcome: z.enum(['restarting', 'rewound', 'not-rewound', 'ended']),
});
export type IssuerRewindSettled = z.infer<typeof issuerRewindSettled>;

/** What `end-everything` did, and what it saw that staff have to look at. People are ids only. */
export const issuerRewindEnded = z.object({
  /** Every rewind this ended: more than one when the issuer was taken back again before it was opened. */
  rewindIds: z.array(id),
  endedAt: z.string(),
  signInsEnded: z.number().int(),
  mailCancelled: z.number().int(),
  shutOutAgain: z.number().int(),
  /** Administrators now who were none before the rewind, and the reverse. */
  administratorsReturned: z.array(z.string()),
  administratorsLost: z.array(z.string()),
  /** Shut out now, and not before the rewind. */
  shutOutByRewind: z.array(z.string()),
});
export type IssuerRewindEnded = z.infer<typeof issuerRewindEnded>;
