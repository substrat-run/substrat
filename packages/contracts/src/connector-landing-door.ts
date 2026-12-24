import { z } from 'zod';
import { scopeId, tenantId } from './ids.js';
import { connectionId } from './connections.js';
import { CONNECTOR_PLATFORM_HOST, connectorCallNonce } from './connector-send-nonce.js';
import { WIRE_ENVELOPE_HEADER, WIRE_ENVELOPE_MAX_LIFETIME_SECONDS, WIRE_SIGNATURE_HEADER } from './wire-signing.js';

/**
 * A signed callback door for a `reconcile` served over a hop (docs/rfc/connector-scripts.md §5.1, owner
 * decision 2026-12-08).
 *
 * A connector whose reconcile branches on what each landing answers (Scrive's) cannot answer its landings
 * up front, so over a hop it is handed a door instead: a token the ROUTER signs with its K-58 envelope when
 * it dispatches the call. The token names the script (its audience), the call's tenant and one scope, the
 * connection and the record (its target, {@link connectorLandingDoorTarget}), the door's id (its body) and
 * an expiry no later than the call's own timeout. Through it the script may make two kinds of request, and
 * only these: invoke one of the operations the platform opened the door for, as the connection, and upload
 * one attachment to that scope. Each carries a nonce of its own, so a retried request lands once and is
 * answered what it was answered the first time. The platform keeps the door in the connection's own state
 * and closes it when the call answers.
 *
 * The script reaches the door through the egress worker's `connector.substrat.internal` line, which hands
 * the router the dispatch policy as the caller. The router verifies the token against that policy (the
 * script, the tenant, the connection), never against anything the script says, and hands the control
 * plane only what it verified.
 */

/** Where the platform keeps a door and its landings, in the connection's own state. */
export const CONNECTOR_LANDING_DOOR_PREFIX = 'substrat:landing-door:';

/** The longest a door lives: the longest envelope K-58 signs. A call's own timeout shortens it. */
export const CONNECTOR_LANDING_DOOR_MAX_SECONDS = WIRE_ENVELOPE_MAX_LIFETIME_SECONDS;

/**
 * The largest invoke body the line reads: the landing and its operation input, as JSON. An operation's input is
 * a record's fields, not a file (a file is an upload, bounded by the attachment limit), so a body past this is
 * refused before it is parsed, whether or not it declares its length.
 */
export const CONNECTOR_LANDING_INVOKE_MAX_BYTES = 256 * 1024;

/** The paths the line answers for a door. */
export const CONNECTOR_LANDING_INVOKE_PATH = '/landing/invoke';
export const CONNECTOR_LANDING_UPLOAD_PATH = '/landing/upload';
export const CONNECTOR_LANDING_INVOKE_URL = `https://${CONNECTOR_PLATFORM_HOST}${CONNECTOR_LANDING_INVOKE_PATH}`;
export const CONNECTOR_LANDING_UPLOAD_URL = `https://${CONNECTOR_PLATFORM_HOST}${CONNECTOR_LANDING_UPLOAD_PATH}`;
/** An upload's landing travels in this header, its bytes as the body. */
export const CONNECTOR_LANDING_HEADER = 'x-substrat-landing';

/**
 * What the token's envelope signs as its target: the door's path, naming the connection and the record.
 * The router rebuilds it from the dispatch policy's connection and the record the request names, so a
 * token presented for another connection or another record does not verify.
 */
export function connectorLandingDoorTarget(connection: string, record: string): string {
  return `/internal/connector-door/${encodeURIComponent(connection)}/${encodeURIComponent(record)}`;
}

/** The door a `reconcile` over a hop carries: its id, and the router's envelope and signature over it. */
export const connectorLandingDoor = z
  .object({
    id: connectorCallNonce,
    envelope: z.string().min(1).max(4096),
    signature: z.string().min(1).max(256),
  })
  .strict();
export type ConnectorLandingDoor = z.infer<typeof connectorLandingDoor>;

/** What the control plane asks the router for when it places a reconcile on a script: a door with this id, living this long. */
export const connectorLandingDoorAsk = z
  .object({
    id: connectorCallNonce,
    seconds: z.number().int().positive().max(CONNECTOR_LANDING_DOOR_MAX_SECONDS),
  })
  .strict();
export type ConnectorLandingDoorAsk = z.infer<typeof connectorLandingDoorAsk>;

const landingBase = { door: connectorCallNonce, record: z.string().min(1).max(200), nonce: connectorCallNonce };

/** One landing through the door: an operation, as the connection, in the door's scope. */
export const connectorLandingInvoke = z
  .object({ ...landingBase, kind: z.literal('invoke'), operation: z.string().min(1).max(128), input: z.unknown().optional() })
  .strict();

/** One attachment uploaded through the door to the door's scope; its bytes are the request's body, exactly `length` of them. */
export const connectorLandingUpload = z
  .object({
    ...landingBase,
    kind: z.literal('upload'),
    scopeId: scopeId.optional(),
    entity: z.object({ entityType: z.string().min(1).max(64), entityId: z.string().min(1).max(200) }).strict(),
    filename: z.string().min(1).max(255),
    contentType: z.string().min(1).max(255),
    visibility: z.enum(['internal', 'customer']),
    length: z.number().int().nonnegative(),
  })
  .strict();

export const connectorLanding = z.discriminatedUnion('kind', [
  connectorLandingInvoke.extend({ scopeId: scopeId.optional() }).strict(),
  connectorLandingUpload,
]);
export type ConnectorLanding = z.infer<typeof connectorLanding>;

/** What the router verified of a door, handed to the control plane with the landing. Nothing here comes from the script. */
export const connectorLandingVerified = z
  .object({
    script: z.string().min(1),
    tenantId,
    scopeId,
    connectionId,
    record: z.string().min(1).max(200),
    door: connectorCallNonce,
  })
  .strict();
export type ConnectorLandingVerified = z.infer<typeof connectorLandingVerified>;

/**
 * Why a landing was refused before it reached the scope. `door` (no such door, or another record's),
 * `closed` (the call answered), `expired`, `scope` (another scope than the door's), `operation` (not one
 * the door was opened for), `uploads` (the door's one upload is spent), `token` (the router did not
 * verify it), `caller` (not a connector script's dispatch for one connection), `unavailable`.
 */
export const CONNECTOR_LANDING_REFUSALS = ['door', 'closed', 'expired', 'scope', 'operation', 'uploads', 'token', 'caller', 'unavailable'] as const;
export type ConnectorLandingRefusal = (typeof CONNECTOR_LANDING_REFUSALS)[number];

/**
 * A landing's answer. `landed`: what the in-process door answered (an invoke's result, an upload's id).
 * `failed`: what the scope answered when it refused, in the words the in-process door threw, so the
 * connector branches as it does in process. `refused`: the door's own refusal, before the scope.
 */
export const connectorLandingAnswer = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('landed'), result: z.unknown() }).strict(),
  z.object({ outcome: z.literal('failed'), status: z.number().int().min(400).max(599), message: z.string().max(2000), code: z.string().max(128).optional() }).strict(),
  z.object({ outcome: z.literal('refused'), reason: z.enum(CONNECTOR_LANDING_REFUSALS) }).strict(),
]);
export type ConnectorLandingAnswer = z.infer<typeof connectorLandingAnswer>;

/** A scope's refusal of a landing, thrown by the client as the in-process door threw it. */
export class ConnectorLandingFailed extends Error {
  override readonly name = 'ConnectorLandingFailed';
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/**
 * The script's half: the two doors a reconcile is handed in process (`scope().invoke`, `attachments().upload`),
 * built over the door its call carried. Each request mints its own nonce and keeps it across its own
 * retries, so a request that was answered is answered the same again and never lands twice.
 */
export function connectorLandingDoorClient(
  fetch: (input: string, init: RequestInit) => Promise<Response>,
  call: { door: ConnectorLandingDoor; record: string },
  mint: () => string,
): {
  scope(): Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;
  attachments(): Promise<{ upload(input: { entity: { entityType: string; entityId: string }; filename: string; contentType: string; visibility: 'internal' | 'customer'; body: Uint8Array }): Promise<{ id: string }> }>;
} {
  const token = { [WIRE_ENVELOPE_HEADER]: call.door.envelope, [WIRE_SIGNATURE_HEADER]: call.door.signature };
  const answerOf = async (response: Response): Promise<unknown> => {
    const read = connectorLandingAnswer.safeParse(await response.json().catch(() => null));
    if (!read.success) throw new Error('the landing door answered something that is not a landing answer');
    if (read.data.outcome === 'refused') throw new Error(`the landing door refused the landing (${read.data.reason})`);
    if (read.data.outcome === 'failed') throw new ConnectorLandingFailed(read.data.message, read.data.status, read.data.code);
    return read.data.result;
  };
  return {
    scope: async () => ({
      invoke: async (operation, input) => {
        const landing = { door: call.door.id, record: call.record, nonce: mint(), kind: 'invoke' as const, operation, ...(input !== undefined ? { input } : {}) };
        return answerOf(await fetch(CONNECTOR_LANDING_INVOKE_URL, { method: 'POST', headers: { ...token, 'content-type': 'application/json' }, body: JSON.stringify(landing) }));
      },
    }),
    attachments: async () => ({
      upload: async ({ body, ...file }) => {
        const landing = { door: call.door.id, record: call.record, nonce: mint(), kind: 'upload' as const, ...file, length: body.byteLength };
        const result = await answerOf(
          await fetch(CONNECTOR_LANDING_UPLOAD_URL, { method: 'POST', headers: { ...token, [CONNECTOR_LANDING_HEADER]: JSON.stringify(landing) }, body: body as Uint8Array<ArrayBuffer> }),
        );
        return z.object({ id: z.string() }).passthrough().parse(result) as { id: string };
      },
    }),
  };
}
