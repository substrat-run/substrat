/**
 * A call another app makes AS a person, taken by an app that OWNS its people (D-96), for its local dev
 * server: the dev half of the hosted door's `delegations` (`workerDoor({ delegations })`).
 *
 * The caller is an app this one's declared `delegations` name on the `peer` channel. The token must
 * verify as a `peer` delegation minted for this app (`devLogin({ delegation })`'s `resolveOnBehalf`),
 * and the person is who this app's own directory says the login is, in the one scope the dev server
 * serves: a login bound to nobody there is refused, never let in, and nothing is written. The keys
 * are the token's, capped by the declaration, and the call only reads (`readOnly`), as hosted, since
 * nothing tells the door whether one owner runs both apps.
 */
import type { PrincipalId, ScopeId, TenantId } from '@substrat-run/contracts';
import type { DevDirectory, DevLogin } from './harness.js';

/** The refusals, in the hosted door's words. */
export type OwnerDelegatedRefusal = 'not-delegated' | 'token-refused' | 'unknown';

export interface DevOwnerDelegatedOptions {
  /** `devLogin(…)` with `delegation: { actors: [<caller's client>], channels: ['peer'] }`. */
  login: Pick<DevLogin, 'resolveOnBehalf'>;
  /** This app's declared `delegations`: the manifests' `delegations`. */
  delegations: readonly { actor?: string; contract?: string; permissions: readonly string[] | 'own'; channels?: readonly string[] }[];
  /** The identity pool `devLogin` reads (`host.admin`): who a login is here. */
  directory: Pick<DevDirectory, 'resolveIdentity'>;
  provider: string;
  /** The one scope the dev server serves. */
  node: { tenantId: TenantId; scopeId: ScopeId };
}

export interface DevOwnerDelegated {
  delegated(call: { token: string; callerVertical: string }): Promise<
    | { principal: PrincipalId; scope: string[]; actor: string; readOnly: true; bound?: { contract: string; keys: string[] }[] }
    | { refused: OwnerDelegatedRefusal }
  >;
}

export function devOwnerDelegated(opts: DevOwnerDelegatedOptions): DevOwnerDelegated {
  return {
    async delegated(call) {
      // Before the token is read: a caller the declaration does not name on the peer channel.
      const onPeer = opts.delegations.filter(
        (d): d is typeof d & { permissions: readonly string[] } => (d.channels ?? []).includes('peer') && d.permissions !== 'own',
      );
      const entries = onPeer.filter((d) => d.actor === call.callerVertical);
      // D-89 (row 14): an entry naming a contract delegates to whichever install is bound here for it. Its
      // keys go on as `bound`, and the scope host counts them only for an install it finds bound.
      const throughContracts = onPeer.filter((d) => d.contract !== undefined);
      if (entries.length === 0 && throughContracts.length === 0) return { refused: 'not-delegated' };
      const ceiling = new Set(entries.flatMap((d) => d.permissions));
      const subject = await opts.login.resolveOnBehalf(call.token);
      if (!subject?.delegation) return { refused: 'token-refused' };
      const identity = await opts.directory.resolveIdentity(opts.node.tenantId, opts.provider, subject.sub);
      if (!identity || identity.scopeId !== opts.node.scopeId) return { refused: 'unknown' };
      const delegated = subject.delegation.scope;
      const bound = throughContracts
        .map((d) => ({ contract: d.contract!, keys: delegated.filter((k) => d.permissions.includes(k)) }))
        .filter((b) => b.keys.length > 0);
      return {
        principal: identity.principal,
        scope: delegated.filter((k) => ceiling.has(k)),
        ...(bound.length > 0 ? { bound } : {}),
        actor: subject.delegation.actor,
        readOnly: true,
      };
    },
  };
}
