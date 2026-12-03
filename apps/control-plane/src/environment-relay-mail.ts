import type { ConnectionReach, RelayCaller, ScopeId, TenantId } from '@substrat-run/contracts';
import { ENVIRONMENT_PLATFORM_MAIL_REFUSAL } from '@substrat-run/control-plane-api';
import { PREVIEW_EMAIL_REFUSAL } from './constants.js';

/**
 * The synchronous email relay for a scope that is not an install (#3530 step 6, D-83's first
 * position): whether the scope of a named environment given connections of its own may send this
 * mail now, through a mail connection its own scope owns.
 *
 * The queued send (`send-email`) reached it in #3863. This is the same rule for the relay a vertical's
 * worker calls on its own request path, under the same switch (`ENVIRONMENT_OWN_MAIL`). Off, every
 * scope that is not an install is refused as it always was, and nothing is read for it.
 *
 * On, in order:
 * 1. Only an environment given connections of its own (`connectionReach` is `own`). A preview no
 *    environment names, a fork, a snapshot, and an environment taken back to `none` are refused as before.
 * 2. Only with a `from`: a mail with none would go as the platform, and the platform's sender is not a
 *    connection of the environment's.
 * 3. Only on a call the egress worker proved came from THAT scope. The relay admits a proven caller's
 *    same-vertical sibling for an install (#2803); an environment's mail is never sent for a sibling, and
 *    never on the platform credential alone.
 *
 * Admitted, the relay sends only an address one of the scope's own connections covers (`sendAsTenant`
 * with the scope as `ownerScopeId`), never the tenant's in their place.
 */

/** Why an environment's mail was not sent on a call that did not come from that environment's own scope. */
export const ENVIRONMENT_RELAY_MAIL_CALLER_REFUSAL =
  "an environment's mail is sent only on a call proven to come from that environment's own scope — call the relay from its worker";

export type EnvironmentRelayMailVerdict = { ok: true; ownerScopeId: ScopeId } | { ok: false; error: string };

export async function environmentRelayMail(input: {
  /** The control plane's `ENVIRONMENT_OWN_MAIL`. */
  setting: string | undefined;
  tenantId: TenantId;
  scopeId: ScopeId;
  from: string | undefined;
  /** The caller the gateway proved for this request, if any (`relayCallerOf`). */
  caller: RelayCaller | undefined;
  /** The directory's `connectionReach` for the named scope; read only once the switch is on. */
  reach: () => Promise<ConnectionReach>;
}): Promise<EnvironmentRelayMailVerdict> {
  if (input.setting !== 'on') return { ok: false, error: PREVIEW_EMAIL_REFUSAL };
  if ((await input.reach()) !== 'own') return { ok: false, error: PREVIEW_EMAIL_REFUSAL };
  if (input.from === undefined) return { ok: false, error: ENVIRONMENT_PLATFORM_MAIL_REFUSAL };
  const caller = input.caller;
  if (!caller || caller.tenantId !== input.tenantId || caller.scopeId !== input.scopeId) {
    return { ok: false, error: ENVIRONMENT_RELAY_MAIL_CALLER_REFUSAL };
  }
  return { ok: true, ownerScopeId: input.scopeId };
}
