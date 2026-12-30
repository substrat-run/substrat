import { z } from 'zod';
import { AUDIT_ERROR_MAX } from './control-plane.js';
import { auditOperationId, scopeId, tenantId } from './ids.js';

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
 * stays closed until `end-everything`. A 4xx changed nothing. An issuer deployed before these answers 501.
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

/** What came back with a rewind and was gone just before it. The end takes it away again, but for what staff name. */
export const issuerRewindReturned = z.object({
  /** People who are administrators again. Ids only. */
  administrators: z.array(z.string()),
  /** Clients that are enabled again: turned off, paused or removed before the rewind. */
  clients: z.array(z.object({ clientId: z.string(), name: z.string().nullable() })),
  /** People whose password is not the one they had just before. The end clears it, and they set a new one by mail. */
  passwords: z.array(z.string()),
  /** People whose address is not the one they had just before. The end shuts them out, and staff let them in again. */
  addresses: z.array(z.string()),
  /** Linked sign-in accounts that were gone just before. */
  accounts: z.number().int(),
});
export type IssuerRewindReturned = z.infer<typeof issuerRewindReturned>;

export const issuerRewindState = z.object({
  /** `open` serves. `rewound` waits for `end-everything`. `rewinding` is about to restart. `unknown`: it could not find out. */
  state: z.enum(['open', 'rewound', 'rewinding', 'unknown']),
  /** While `rewound`: from when `end-everything` is taken. */
  endFrom: z.string().nullable(),
  /** While `rewound`: what the end takes away again. */
  returned: issuerRewindReturned.nullable(),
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

/** Of what came back, what stays: for when its removal was itself the mistake. Ids and client ids. */
export const issuerRewindKeep = z.object({
  administrators: z.array(id).max(1_000).default([]),
  clients: z.array(z.string().min(1).max(200)).max(1_000).default([]),
});
export type IssuerRewindKeep = z.infer<typeof issuerRewindKeep>;
export const issuerRewindEnd = z.object({ ...address, keep: issuerRewindKeep.optional() });
export type IssuerRewindEnd = z.infer<typeof issuerRewindEnd>;

/** What `end-everything` did, and what it saw that staff have to look at. People are ids only. */
export const issuerRewindEnded = z.object({
  /** Every rewind this ended: more than one when the issuer was taken back again before it was opened. */
  rewindIds: z.array(id),
  endedAt: z.string(),
  signInsEnded: z.number().int(),
  mailCancelled: z.number().int(),
  shutOutAgain: z.number().int(),
  /** Came back as administrators, and are none now. */
  administratorsRemoved: z.array(z.string()),
  /** Came back enabled, and are turned off. Client ids. */
  clientsStopped: z.array(z.string()),
  /** People whose password was cleared, and people shut out because their address is another. */
  passwordsCleared: z.array(z.string()),
  shutOutForAddress: z.array(z.string()),
  accountsRemoved: z.number().int(),
  /** What came back and stays, because staff named it. */
  kept: z.object({ administrators: z.array(z.string()), clients: z.array(z.string()) }),
  /** Administrators before the rewind who are none now. */
  administratorsLost: z.array(z.string()),
  /** Clients enabled before the rewind that are off or unknown now. */
  clientsLost: z.array(z.string()),
  /** Shut out now, and not before the rewind. */
  shutOutByRewind: z.array(z.string()),
});
export type IssuerRewindEnded = z.infer<typeof issuerRewindEnded>;

// -- the control plane's side: the log rows, and what its staff routes answer ----------------------------

const pointRef = z.object({ id, takenAt: z.string() });
const auditRow = { ...address, operationId: auditOperationId, error: z.string().max(AUDIT_ERROR_MAX).optional() };
const auditPhase = z.enum(['intent', 'applied', 'refused', 'unknown']);
/**
 * One row for `HostAdmin.recordIssuerRewind`: an `intent` before the issuer is asked, then its outcome,
 * paired by `operationId`. A rewind's is the rewind's own id. `applied` is written when the issuer said
 * that it went back, so an answer that was lost leaves the intent open until staff settle it.
 */
export const issuerRewindAudit = z.discriminatedUnion('change', [
  z.object({ change: z.literal('rewind'), phase: auditPhase, ...auditRow, point: pointRef, undo: pointRef, note: z.string().max(500) }).strict(),
  z.object({
    change: z.literal('end'), phase: auditPhase, ...auditRow,
    rewindIds: z.array(id).optional(),
    signInsEnded: z.number().int().optional(), mailCancelled: z.number().int().optional(), shutOutAgain: z.number().int().optional(),
    administratorsRemoved: z.number().int().optional(), clientsStopped: z.number().int().optional(),
    passwordsCleared: z.number().int().optional(), accountsRemoved: z.number().int().optional(), shutOutForAddress: z.number().int().optional(),
    kept: z.object({ administrators: z.array(z.string()), clients: z.array(z.string()) }).optional(),
  }).strict(),
]);
export type IssuerRewindAudit = z.infer<typeof issuerRewindAudit>;

/** What staff send to take an issuer back: the point, and why. The note is staff's; a tenant's log is without it. */
export const issuerRewindAsk = z.object({ pointId: id, note: z.string().trim().min(1).max(500) });

/** One rewind as the control plane's log tells it. `asked` has no outcome yet; `rewound` is not ended yet. */
export const issuerRewindEntry = z.object({
  rewindId: z.string(),
  askedAt: z.string(),
  point: pointRef,
  undo: pointRef,
  note: z.string(),
  status: z.enum(['asked', 'rewound', 'not-rewound', 'ended']),
});
export type IssuerRewindEntry = z.infer<typeof issuerRewindEntry>;

/** What the rewind undid at the issuer, or never reached it while it was closed, and staff have to do again. */
export const issuerRewindTodo = z.object({
  since: z.string(),
  /** What the platform did since then that the issuer may have been told of, oldest first. */
  done: z.array(z.object({ at: z.string(), action: z.string(), tenantId: z.string().nullable(), scopeId: z.string().nullable() })),
  /** What no log of the platform's shows. */
  check: z.array(z.string()),
  /**
   * Set when `since` is older than the window the platform keeps its log in: the list is whole from this
   * time on; before it, the list may miss some of what the platform did.
   */
  wholeFrom: z.string().optional(),
});
export type IssuerRewindTodo = z.infer<typeof issuerRewindTodo>;

export const issuerRewindOverview = issuerRewindState.extend({
  rewinds: z.array(issuerRewindEntry),
  /** Null when no rewind of the last 35 days needs anything done. */
  todo: issuerRewindTodo.nullable(),
});
export type IssuerRewindOverview = z.infer<typeof issuerRewindOverview>;
