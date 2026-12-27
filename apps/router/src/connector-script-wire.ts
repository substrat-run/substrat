import { CONNECTOR_SCRIPT_SIGNED_ROLES, CONNECTOR_SCRIPT_WIRE_STATE_HEADER } from '@substrat-run/contracts';
import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER, signWireEnvelope, wireSigningKeyOf, wireSigningOn } from '@substrat-run/contracts/wire-signing';
import type { Env } from './worker.js';

/**
 * The router's half of a connector script's signed door (docs/rfc/connector-scripts.md §3.5, D-73).
 *
 * Behind `CONNECTOR_SCRIPT_WIRE`, set in no environment and effective only beside `WIRE_SIGN` and a usable
 * `WIRE_ROUTER_KEY`, the router signs a call to a `substrat-connector-*` script with its K-58 key, for the
 * roles the door covers ({@link CONNECTOR_SCRIPT_SIGNED_ROLES}) and no other. The envelope is a router
 * `call`: its audience is the script, its tenant and scope the empty pair (a probe is connection-level and
 * the script is dispatched with the reserved empty scope; the tenant is in the signed body), its actor the
 * platform, and its body the exact bytes sent.
 *
 * Unlike `routerCall`, which refuses a call it cannot sign, a script call that cannot be signed is sent
 * unsigned: the script holds no legacy credential to withhold, and a `signed-only` script refuses the
 * unsigned call itself. Off, nothing here runs and the call is today's, byte for byte.
 */

export type ConnectorScriptSigning =
  | { readonly signed: true; readonly headers: Readonly<Record<string, string>> }
  | { readonly signed: false; readonly reason: 'uncovered' | 'unset' | 'key' | 'claims' };

/** Whether the switch is on: exactly `on`, as every router flag reads. */
export function connectorScriptWireOn(env: Pick<Env, 'CONNECTOR_SCRIPT_WIRE'>): boolean {
  return wireSigningOn(env.CONNECTOR_SCRIPT_WIRE);
}

/** Whether the door covers `role`. */
export function connectorScriptRoleCovered(role: string): boolean {
  return (CONNECTOR_SCRIPT_SIGNED_ROLES as readonly string[]).includes(role);
}

/**
 * The envelope headers for one call, or why there are none. Only called with the switch on. `path` is the
 * route the call is sent on and `body` the exact bytes, so the script verifies what it received.
 */
export async function signConnectorScriptCall(
  env: Pick<Env, 'WIRE_SIGN' | 'WIRE_ROUTER_KEY'>,
  call: { readonly script: string; readonly role: string; readonly path: string; readonly body: string },
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<ConnectorScriptSigning> {
  if (!connectorScriptRoleCovered(call.role)) return { signed: false, reason: 'uncovered' };
  if (!wireSigningOn(env.WIRE_SIGN) || !env.WIRE_ROUTER_KEY) return { signed: false, reason: 'unset' };
  let key;
  try {
    key = await wireSigningKeyOf(env.WIRE_ROUTER_KEY);
  } catch {
    return { signed: false, reason: 'key' };
  }
  try {
    const issued = await signWireEnvelope(key, {
      iss: 'router',
      kind: 'call',
      aud: call.script,
      actor: 'platform',
      method: 'POST',
      target: call.path,
      body: call.body,
      iat: nowSeconds,
    });
    return { signed: true, headers: { [WIRE_ENVELOPE_HEADER]: issued.header, [WIRE_SIGNATURE_HEADER]: issued.signature } };
  } catch {
    return { signed: false, reason: 'claims' };
  }
}

/**
 * The one line the router writes per script call while the switch is on: the script, the role, whether
 * it was signed (and why not), the status, and the wire state the script answered in
 * {@link CONNECTOR_SCRIPT_WIRE_STATE_HEADER} (null when it answered none), so a script in a weaker state
 * than meant shows here. Never the envelope, the signature, the body or a credential. Nothing is stored.
 */
export function logConnectorScriptWire(
  call: { readonly script: string; readonly role: string },
  signing: ConnectorScriptSigning,
  response: { readonly status: number; readonly headers: { get(name: string): string | null } } | null,
): void {
  console.log(
    JSON.stringify({
      router: 'connector-script-wire',
      script: call.script,
      role: call.role,
      signed: signing.signed,
      ...(signing.signed ? {} : { reason: signing.reason }),
      status: response?.status ?? null,
      state: response?.headers.get(CONNECTOR_SCRIPT_WIRE_STATE_HEADER) ?? null,
    }),
  );
}
