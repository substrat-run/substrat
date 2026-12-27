import type { Connection } from '@substrat-run/contracts';

/**
 * Whether a connection serves the source routes (#4315): a read link, processing, every upload step,
 * the mode door, and the ending of open uploads.
 *
 * `error` says only that the connection's last use failed. It is a note, not a gate: a routed call,
 * the sweep, a sync, a bind and a probe all admit it, and the next good use of the connection sets it
 * `active` again. Refused here, it would also be stuck here, since a source route refuses before it
 * calls the storage: one upload whose answer was never read would close every scope's reads until a
 * sweep or a person put it right. A refused credential is answered further in, by the storage
 * (`source_credential_refused`, RFC §4.13 row 9).
 *
 * A withdrawn connection (`revoked`) leaves the listing these routes read and is refused, as before;
 * `expired` is refused too, though nothing writes it today. A lapsed OAuth grant is written `error`
 * instead, and it is still safe here: a source route injects no OAuth token, and a lapse deletes the
 * refresh token, so no call is made with it.
 */
export const sourceConnectionLive = (connection: Pick<Connection, 'status'>): boolean =>
  connection.status === 'active' || connection.status === 'error';
