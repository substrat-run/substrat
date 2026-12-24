import {
  CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES,
  CONNECTOR_SCRIPT_PREFIX,
  connectionId,
  connectorLanding,
  connectorLandingAnswer,
  connectorLandingDoorTarget,
  connectorLandingVerified,
  tenantId,
  z,
  type ConnectorLandingAnswer,
  type ConnectorLandingDoor,
  type ConnectorLandingDoorAsk,
} from '@substrat-run/contracts';
import {
  WIRE_ENVELOPE_HEADER,
  WIRE_SIGNATURE_HEADER,
  signWireEnvelope,
  verifyWireEnvelope,
  wireSigningKeyOf,
  wireSigningOn,
  wireVerificationKeys,
} from '@substrat-run/contracts/wire-signing';
import type { Env } from './worker.js';

/**
 * The router's half of a signed callback door (docs/rfc/connector-scripts.md §5.1, owner decision
 * 2026-12-08: the door is on the router, beside the dispatch and the envelope keys).
 *
 * When the router dispatches a `reconcile` to a connector script it signs, with its own K-58 key, a token
 * for the door the control plane opened ({@link signLandingDoor}). The script presents it on each landing,
 * through the egress worker's line, which hands the router the dispatch's policy as the caller. The router
 * verifies the token against that caller ({@link handleConnectorLanding}): its audience is the script, its
 * tenant the policy's, its target names the policy's connection and the record the landing names, its body
 * the door's id. Only then is the control plane handed what was verified, and the landing.
 */

/** What the egress worker hands the router as the landing's caller: the dispatch's policy, never the script's word. */
const landingCaller = z
  .object({ script: z.string().startsWith(CONNECTOR_SCRIPT_PREFIX).max(128), tenantId, connectionId })
  .strict();

const refused = (reason: Extract<ConnectorLandingAnswer, { outcome: 'refused' }>['reason']): ConnectorLandingAnswer => ({ outcome: 'refused', reason });

/** The router's signing key, or null while it signs nothing (`WIRE_SIGN` off) or holds no usable key. */
async function routerKeyOf(env: Env) {
  if (!wireSigningOn(env.WIRE_SIGN) || !env.WIRE_ROUTER_KEY) return null;
  try {
    return await wireSigningKeyOf(env.WIRE_ROUTER_KEY);
  } catch {
    return null;
  }
}

/**
 * The door a reconcile carries to a script: the router's envelope over the door's target and id, for this
 * script, tenant and scope, living no longer than the control plane asked (at most K-58's longest
 * envelope). Null when the router cannot sign, and then the call is not sent.
 */
export async function signLandingDoor(
  env: Env,
  door: {
    script: string;
    tenantId: string;
    scopeId: string;
    vertical: string;
    connection: string;
    record: string;
    ask: ConnectorLandingDoorAsk;
  },
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<ConnectorLandingDoor | null> {
  const key = await routerKeyOf(env);
  if (!key) return null;
  const issued = await signWireEnvelope(key, {
    iss: 'router',
    kind: 'call',
    aud: door.script,
    tenantId: door.tenantId,
    scopeId: door.scopeId,
    vertical: door.vertical,
    actor: 'platform',
    method: 'POST',
    target: connectorLandingDoorTarget(door.connection, door.record),
    body: door.ask.id,
    iat: nowSeconds,
    exp: nowSeconds + door.ask.seconds,
  });
  return { id: door.ask.id, envelope: issued.header, signature: issued.signature };
}

/**
 * One landing a script makes through its door. Refused as `caller` when the egress worker did not hand a
 * connector script's dispatch for one connection, `token` when the router does not verify the door's token
 * for that very caller (another script, tenant, connection or record, another door, tampered, expired, or a
 * router that holds no key), and `unavailable` when the control plane is not bound or does not answer.
 * Everything else (the door's state, its scope, its operations, a nonce already answered) is the control
 * plane's to judge, against the door it opened.
 */
export async function handleConnectorLanding(
  env: Env,
  rawCaller: unknown,
  token: { envelope?: string | null; signature?: string | null },
  rawLanding: unknown,
  bytes?: Uint8Array,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<ConnectorLandingAnswer> {
  const caller = landingCaller.safeParse(rawCaller);
  if (!caller.success) return refused('caller');
  const parsed = connectorLanding.safeParse(rawLanding);
  if (!parsed.success) return refused('door');
  const landing = parsed.data;
  if (landing.kind === 'upload') {
    if (landing.length > CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES || bytes === undefined || bytes.byteLength !== landing.length) return refused('door');
  } else if (bytes !== undefined) {
    return refused('door');
  }
  const key = await routerKeyOf(env);
  if (!key) return refused('token');
  const headers = new Headers();
  if (token.envelope) headers.set(WIRE_ENVELOPE_HEADER, token.envelope);
  if (token.signature) headers.set(WIRE_SIGNATURE_HEADER, token.signature);
  const verdict = await verifyWireEnvelope({
    headers,
    keys: await wireVerificationKeys({ router: key.publicKey }),
    expected: {
      iss: 'router',
      kind: 'call',
      aud: caller.data.script,
      method: 'POST',
      target: connectorLandingDoorTarget(caller.data.connectionId, landing.record),
      body: landing.door,
      tenantId: caller.data.tenantId,
      // A door is used for every landing of its call, so its token is not spent: each landing's own
      // nonce is, in the door the control plane keeps.
      replay: 'none',
    },
    nowSeconds,
  });
  if (!verdict.ok || verdict.claims.scopeId === null) return refused('token');
  // Every field from the verified envelope or the egress worker's caller; the script's word is only the
  // record and the door, and the token was verified over both.
  const verified = connectorLandingVerified.safeParse({
    script: caller.data.script,
    tenantId: caller.data.tenantId,
    scopeId: verdict.claims.scopeId,
    connectionId: caller.data.connectionId,
    record: landing.record,
    door: landing.door,
  });
  if (!verified.success) return refused('token');
  if (!env.CONNECTOR_LANDINGS) return refused('unavailable');
  try {
    const answered = connectorLandingAnswer.safeParse(await env.CONNECTOR_LANDINGS.land(verified.data, landing, bytes));
    return answered.success ? answered.data : refused('unavailable');
  } catch {
    return refused('unavailable');
  }
}
