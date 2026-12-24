import {
  CONNECTOR_LANDING_DOOR_PREFIX,
  connectorLanding,
  type ConnectorLandingAnswer,
  type ConnectorLandingVerified,
  z,
} from '@substrat-run/contracts';
import type { FirstPartyConnectionState } from './first-party-connections.js';

/**
 * The platform's half of a signed callback door (docs/rfc/connector-scripts.md §5.1, owner decision
 * 2026-12-08): opened before a `reconcile` is sent over a hop, used by the script through the router,
 * closed when the call answers.
 *
 * Everything lives in the CONNECTION's own state, as a send's nonce and a carried call's lease do: no
 * table, no column. `substrat:landing-door:<door>` is the door (its one scope, its record, the operations
 * it may invoke, the uploads it has left, its expiry, open or closed), and `substrat:landing-door:<door>:<nonce>`
 * is one landing, holding the answer it was given, so a retried request with the same nonce is answered
 * the same and lands once. The router verified the token before anything here runs: the script, the
 * tenant, the connection and the record are its, never the script's word.
 */

const door = z
  .object({
    status: z.enum(['open', 'closed']),
    scopeId: z.string(),
    record: z.string(),
    operations: z.array(z.string()),
    uploads: z.number().int().nonnegative(),
    /** How many landings passed the fence: each one moves the door row, so a close between read and fence is seen. */
    landed: z.number().int().nonnegative().optional(),
    until: z.string(),
  })
  .strict();
type Door = z.infer<typeof door>;

const landingRow = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending'), until: z.string() }).strict(),
  z.object({ status: z.literal('answered'), until: z.string(), answer: z.unknown() }).strict(),
]);

const doorKey = (id: string) => `${CONNECTOR_LANDING_DOOR_PREFIX}${id}`;
const landingKey = (id: string, nonce: string) => `${CONNECTOR_LANDING_DOOR_PREFIX}${id}:${nonce}`;
const refused = (reason: Extract<ConnectorLandingAnswer, { outcome: 'refused' }>['reason']): ConnectorLandingAnswer => ({ outcome: 'refused', reason });

/** Open a door for one call: its one scope, its record, the operations it may invoke and the uploads it may make, until `until`. */
export async function openLandingDoor(
  state: FirstPartyConnectionState,
  open: { id: string; scopeId: string; record: string; operations: readonly string[]; uploads: number; until: number },
  now: number = Date.now(),
): Promise<void> {
  await purgeLandingDoors(state, now);
  const value: Door = {
    status: 'open',
    scopeId: open.scopeId,
    record: open.record,
    operations: [...open.operations],
    uploads: open.uploads,
    until: new Date(open.until).toISOString(),
  };
  if (!(await state.swap(doorKey(open.id), undefined, value))) throw new Error('a landing door could not be opened: its id is on record already; nothing was sent');
}

/**
 * The call has answered (or failed, or thrown): the door is closed, and every later use of it is refused. Kept until its expiry.
 *
 * Close always wins. It writes 'closed' over whatever the row holds rather than swapping, so no burst of landings
 * moving the row can make it lose: a landing fences by swapping over the row it read, and once this has written,
 * no landing's read matches, so its swap loses, it re-reads a closed door, and it is refused.
 */
export async function closeLandingDoor(state: FirstPartyConnectionState, id: string): Promise<void> {
  const current = door.safeParse(await state.get(doorKey(id)));
  if (!current.success || current.data.status === 'closed') return;
  await state.put(doorKey(id), { ...current.data, status: 'closed' });
}

/** What a landing reaches, as the connection, in the door's one scope. */
export interface LandingDoorTargets {
  invoke(scopeId: string, operation: string, input: unknown): Promise<unknown>;
  upload(scopeId: string, file: { entity: { entityType: string; entityId: string }; filename: string; contentType: string; visibility: 'internal' | 'customer'; body: Uint8Array }): Promise<{ id: string }>;
}

/**
 * One landing through a door. Refused, before the scope is reached, when the door is not this verified
 * call's (another id or record), is closed or expired, names another scope, invokes an operation the door
 * was not opened for, or uploads past the door's one upload. A landing whose nonce was answered is
 * answered the same, without reaching the scope again; one still in flight is `unavailable`, retried later.
 * What the scope answers, a refusal included, is the answer: the connector branches on it as in process.
 */
export async function landThroughDoor(
  state: FirstPartyConnectionState,
  verified: ConnectorLandingVerified,
  rawLanding: unknown,
  targets: LandingDoorTargets,
  io: { now?: () => number; bytes?: Uint8Array } = {},
): Promise<ConnectorLandingAnswer> {
  const now = (io.now ?? Date.now)();
  const parsed = connectorLanding.safeParse(rawLanding);
  if (!parsed.success) return refused('door');
  const landing = parsed.data;
  if (landing.door !== verified.door || landing.record !== verified.record) return refused('door');
  const heldDoor = await state.get(doorKey(landing.door));
  const open = door.safeParse(heldDoor);
  if (!open.success || open.data.record !== verified.record) return refused('door');
  if (open.data.scopeId !== verified.scopeId || (landing.scopeId !== undefined && landing.scopeId !== open.data.scopeId)) return refused('scope');
  if (open.data.status === 'closed') return refused('closed');
  if (Date.parse(open.data.until) <= now) return refused('expired');

  const key = landingKey(landing.door, landing.nonce);
  const seen = landingRow.safeParse(await state.get(key));
  if (seen.success) return seen.data.status === 'answered' ? (seen.data.answer as ConnectorLandingAnswer) : refused('unavailable');

  if (landing.kind === 'invoke' && !open.data.operations.includes(landing.operation)) return refused('operation');
  if (landing.kind === 'upload') {
    if (io.bytes === undefined || io.bytes.byteLength !== landing.length) return refused('door');
    if (open.data.uploads < 1) return refused('uploads');
  }
  // Claimed before the scope is reached: of two requests with one nonce, one lands and the other is told to retry.
  const pending = { status: 'pending', until: open.data.until };
  if (!(await state.swap(key, undefined, pending))) return refused('unavailable');
  // Fenced on the door: the row is moved over what was read, so a door closed (the call answered) or an
  // upload spent between the read above and here lands nothing. An invoke as well as an upload.
  const fence = await fenceDoor(state, landing.door, landing.kind, heldDoor, now);
  if (fence !== 'ok') {
    await state.swap(key, pending, null);
    return refused(fence);
  }
  let answer: ConnectorLandingAnswer;
  try {
    const result =
      landing.kind === 'invoke'
        ? await targets.invoke(open.data.scopeId, landing.operation, landing.input)
        : await targets.upload(open.data.scopeId, {
            entity: landing.entity,
            filename: landing.filename,
            contentType: landing.contentType,
            visibility: landing.visibility,
            body: io.bytes!,
          });
    answer = { outcome: 'landed', result: result ?? null };
  } catch (e) {
    const err = e as { status?: unknown; code?: unknown; message?: unknown };
    const status = typeof err.status === 'number' && err.status >= 400 && err.status <= 599 ? err.status : 500;
    answer = {
      outcome: 'failed',
      status,
      message: (typeof err.message === 'string' ? err.message : String(e)).slice(0, 2000),
      ...(typeof err.code === 'string' ? { code: err.code.slice(0, 128) } : {}),
    };
  }
  await state.swap(key, { status: 'pending', until: open.data.until }, { status: 'answered', until: open.data.until, answer });
  return answer;
}

/**
 * Move the door row over the one a landing read: an upload spends one of its uploads, an invoke counts itself.
 * A swap that loses is re-read: a closed or expired door, or an upload with none left, is the landing's
 * refusal; a door another landing moved first is fenced again, a few times, before the landing is told to retry.
 */
async function fenceDoor(
  state: FirstPartyConnectionState,
  id: string,
  kind: 'invoke' | 'upload',
  read: unknown,
  now: number,
): Promise<'ok' | 'closed' | 'expired' | 'uploads' | 'unavailable'> {
  let held = read;
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = door.safeParse(held);
    if (!current.success || current.data.status === 'closed') return 'closed';
    if (Date.parse(current.data.until) <= now) return 'expired';
    if (kind === 'upload' && current.data.uploads < 1) return 'uploads';
    const moved: Door =
      kind === 'upload' ? { ...current.data, uploads: current.data.uploads - 1 } : { ...current.data, landed: (current.data.landed ?? 0) + 1 };
    if (await state.swap(doorKey(id), held, moved)) return 'ok';
    held = await state.get(doorKey(id));
  }
  return 'unavailable';
}

/** Remove this connection's doors and landings whose expiry has passed. */
export async function purgeLandingDoors(state: FirstPartyConnectionState, now: number): Promise<void> {
  for (const row of await state.list(CONNECTOR_LANDING_DOOR_PREFIX)) {
    if (row.value === null || row.value === undefined) continue;
    const until = (row.value as { until?: unknown }).until;
    if (typeof until !== 'string' || Date.parse(until) <= now) await state.swap(row.key, row.value, null);
  }
}
