import {
  WIRE_ROUTER_KEYS_VAR,
  WIRE_STATE_VAR,
  verifyWireEnvelope,
  wireRequestBinding,
  wireStateOf,
  wireVerificationKeys,
  type WireRefusalReason,
  type WireState,
  type WireVerificationKeys,
} from '@substrat-run/contracts/wire-signing';
import { BOLAGSVERKET_PROVIDER } from './connector.js';

/**
 * The script's half of a connector script's signed door (docs/rfc/connector-scripts.md §3.5, D-73): the
 * router's K-58 envelope, verified before anything runs.
 *
 * The state is read from the script's own configuration (`SUBSTRAT_WIRE_ROUTER_KEYS`,
 * `SUBSTRAT_WIRE_STATE`, the names a vertical reads), never from the call: with no key list it is
 * `legacy-only` and every header is ignored, as before this door. `dual` verifies a covered role's envelope
 * and logs a fault, but refuses nothing new. `signed-only` refuses a covered role whose envelope does not
 * verify (401), and every role the door does not cover (403), before the call runs, signed or not.
 *
 * Read with this package's contracts floor: the wire-signing surface it uses is older than the floor, and
 * the two names below mirror contracts' `CONNECTOR_SCRIPT_SIGNED_ROLES` and
 * `CONNECTOR_SCRIPT_WIRE_STATE_HEADER`, which are newer than it (`test/wire-door.test.ts` holds them equal).
 *
 * The envelope and signature headers are never logged, and the call that runs is the one parsed from the
 * very bytes verified.
 */

/** This script's own name, which an envelope's audience must be. */
export const BOLAGSVERKET_SCRIPT = 'substrat-connector-bolagsverket';

/** The roles the door covers: contracts' `CONNECTOR_SCRIPT_SIGNED_ROLES`. */
export const SIGNED_DOOR_ROLES: readonly string[] = Object.freeze(['probe-candidate', 'probe']);

/** The header every answer carries its wire state in: contracts' `CONNECTOR_SCRIPT_WIRE_STATE_HEADER`. */
export const WIRE_STATE_HEADER = 'x-substrat-wire-state';

export type WireDoorVerdict =
  | { readonly state: WireState; readonly refused: false }
  | { readonly state: WireState; readonly refused: true; readonly status: 401 | 403; readonly error: string };

/** This script's state, from its own configuration. */
export function scriptWireState(env: unknown): WireState {
  const own = (env ?? {}) as Record<string, unknown>;
  return wireStateOf({ routerKeys: own[WIRE_ROUTER_KEYS_VAR], state: own[WIRE_STATE_VAR] });
}

/** The router key set, built once per isolate for a given list. */
let keysOf: { readonly list: string; readonly keys: Promise<WireVerificationKeys> } | undefined;
function routerKeys(list: string): Promise<WireVerificationKeys> {
  if (keysOf?.list !== list) keysOf = { list, keys: wireVerificationKeys({ router: list }) };
  return keysOf.keys;
}

const log = (state: WireState, role: unknown, outcome: string, reason?: string): void =>
  console.warn(
    JSON.stringify({
      connector: 'script-wire',
      provider: BOLAGSVERKET_PROVIDER,
      state,
      role: typeof role === 'string' ? role : null,
      outcome,
      ...(reason ? { reason } : {}),
    }),
  );

/**
 * The door for one call: `text` is the exact body received (null for a GET), `role` the role parsed from
 * it. A `GET` (what the script declares, B16) carries no credential and answers facts of its code, so it is
 * admitted in every state.
 */
export async function scriptWireDoor(input: {
  readonly env: unknown;
  readonly request: { readonly method: string; readonly url: string; readonly headers: { get(name: string): string | null } };
  readonly text: string | null;
  readonly role: unknown;
  readonly nowSeconds: number;
}): Promise<WireDoorVerdict> {
  const state = scriptWireState(input.env);
  if (state === 'legacy-only' || input.request.method !== 'POST') return { state, refused: false };
  const role = input.role;
  if (typeof role !== 'string' || !SIGNED_DOOR_ROLES.includes(role)) {
    if (state === 'signed-only') {
      log(state, role, 'refused', 'uncovered');
      return { state, refused: true, status: 403, error: 'this role is not served under the signed door' };
    }
    log(state, role, 'served', 'uncovered');
    return { state, refused: false };
  }
  let reason: WireRefusalReason | 'keys' | undefined;
  let verified = false;
  try {
    const keys = await routerKeys(String((input.env as Record<string, unknown>)[WIRE_ROUTER_KEYS_VAR]));
    const verdict = await verifyWireEnvelope({
      headers: input.request.headers,
      keys,
      expected: {
        iss: 'router',
        kind: 'call',
        aud: BOLAGSVERKET_SCRIPT,
        ...wireRequestBinding(input.request),
        body: input.text ?? '',
        // A covered role acts on nothing outside, so a replay inside the window answers only the replayer.
        replay: 'none',
      },
      nowSeconds: input.nowSeconds,
      onRefusal: (r) => void (reason = r),
    });
    // A probe is connection-level: the router names no tenant or scope (the tenant is in the signed body).
    if (verdict.ok && (verdict.claims.tenantId !== null || verdict.claims.scopeId !== null)) reason = 'scope';
    else verified = verdict.ok;
  } catch {
    reason = 'keys';
  }
  if (verified) return { state, refused: false };
  if (state === 'signed-only') {
    log(state, role, 'refused', reason);
    return { state, refused: true, status: 401, error: 'this connector script answers only a call the router signed' };
  }
  log(state, role, 'served', reason);
  return { state, refused: false };
}
