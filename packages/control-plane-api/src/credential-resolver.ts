import {
  credentialRef,
  credentialResolution,
  credentialResolutionCaller,
  isVerticalConnectorProvider,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  type CredentialInjectionScheme,
  type CredentialResolution,
  type OpenConnection,
  type ScopeId,
  type TenantId,
  type VerticalConnectorDeclaration,
  type VerticalConnectorField,
} from '@substrat-run/contracts';
import { isPrimaryScope } from '@substrat-run/kernel';
import { resolveVerticalConnectorTarget, type VerticalConnectorReads } from './vertical-connectors.js';

/**
 * The resolver behind credential injection (broker RFC §8.2–8.3, Track D, #3476; D-81): the
 * control plane, where a connection's credential is stored sealed, opening it for the fence
 * (`apps/vertical-egress`) to inject into one request. The fence asks with the caller the router set
 * on the dispatch and a reference app code named (`x-substrat-credential`); this answers the value,
 * the field's D-81 binding and how it rides, or a refusal that names no value.
 *
 * **The caller's own connection, and nothing wider.** The tenant, app and scope come from the
 * dispatch, never from the reference. The connector must be one the scope's RUNNING version declares
 * (the same read a connector call is resolved by, so a promote that drops it stops it here at the next
 * call), the field must be a secret field of it that names the hosts it may be sent to, and the
 * connection opened is the live one of that (tenant, app, provider[, account]). A scope that is not
 * an install (a preview, a fork, a named environment) is answered only from a connection of its own,
 * as its connector calls are (#3530 step 6), and the tenant's is never opened for it.
 *
 * **Vertical-defined connectors only.** A first-party connector's credential (a plain slug) is used by
 * the platform's own code and never handed to an app's request: the app declares no binding for it,
 * and injecting it would hand the app the tenant's account at that provider.
 *
 * **It covers a credential sent as it is** (RFC §8.3): an expired one is refused rather than refreshed,
 * since a refresh needs the connector. A value that could not ride in a header (a control character,
 * too long) is refused, never trimmed.
 *
 * Bound nowhere yet: the control plane exports it as an entrypoint behind its own switch, and the
 * fence's `CREDENTIALS` binding is set in no environment.
 */

export interface CredentialResolverDeps {
  /** The directory and registry reads a connector call is resolved by. */
  reads: VerticalConnectorReads;
  /** `HostAdmin.openConnection`: the live connection's opened credential, or undefined. Throws when several are live and no account is named. */
  open(tenantId: TenantId, vertical: string, provider: string, account?: string, ownerScopeId?: ScopeId): Promise<OpenConnection | undefined>;
  /** How the field's value rides on the request, as the connector declares it; null when it declares none. */
  scheme(declaration: VerticalConnectorDeclaration, field: VerticalConnectorField): CredentialInjectionScheme | null;
  now(): string;
}

const refuse = (status: number, reason: string): CredentialResolution => ({ ok: false, status, reason });

/** `openConnection`'s refusal of an unselected read with several live connections, as both hosts word it. */
const isSeveralLive = (e: unknown, provider: string): boolean =>
  e instanceof Error && e.message.includes(`has multiple live '${provider}' connections`);

/** Answer one reference for one caller. Never throws for a refusal; a read that fails throws, and the fence answers it as no answer. */
export async function resolveInjectedCredential(deps: CredentialResolverDeps, rawCaller: unknown, rawRef: unknown): Promise<CredentialResolution> {
  const caller = credentialResolutionCaller.safeParse(rawCaller);
  if (!caller.success) return refuse(400, 'the caller is not one the router sets on a dispatch: { vertical, tenantId, scopeId }');
  const tenant = tenantIdSchema.safeParse(caller.data.tenantId);
  const scope = scopeIdSchema.safeParse(caller.data.scopeId);
  if (!tenant.success || !scope.success) return refuse(400, 'the caller names no valid tenant and scope');
  const ref = credentialRef.safeParse(rawRef);
  if (!ref.success) return refuse(400, 'the reference does not name a credential: { provider, field, account? }');

  const { vertical } = caller.data;
  const { provider, field, account } = ref.data;
  const named = `${provider} field '${field}'`;
  if (!isVerticalConnectorProvider(provider)) {
    return refuse(403, `${provider} is a platform connector: its credential is used by the platform's own code and is never injected into an app's request`);
  }

  const record = await deps.reads.scope(tenant.data, scope.data);
  if (!record || record.vertical !== vertical) return refuse(403, `scope ${scope.data} is not an install of '${vertical}' in this tenant`);
  // A scope that is not an install calls out only through a connection of its own (#3530 step 6);
  // `resolveVerticalConnectorTarget` refuses it unless it is a named environment given its own.
  const owner = isPrimaryScope(record) ? undefined : scope.data;
  const target = await resolveVerticalConnectorTarget(deps.reads, {
    tenantId: tenant.data,
    vertical,
    scopeId: scope.data,
    provider,
    connectionOwner: scope.data,
  });
  if ('refused' in target) return refuse(403, target.refused);

  const declared = target.declaration.fields.find((f) => f.key === field);
  if (!declared) return refuse(404, `${provider} declares no field '${field}'`);
  if (!declared.secret) return refuse(409, `${named} is not secret, so it is not a credential and is never injected`);
  if (!declared.sentTo) {
    return refuse(409, `${named} names no host it may be sent to (sentTo), so it is never injected; push a version that declares one (D-81)`);
  }
  const scheme = deps.scheme(target.declaration, declared);
  if (!scheme) return refuse(409, `${provider} declares no way to inject field '${field}'`);

  let open: OpenConnection | undefined;
  try {
    open = await deps.open(tenant.data, vertical, provider, account, owner);
  } catch (e) {
    // The one refusal `openConnection` throws: several live connections and no account named. Any
    // other throw (an unseal, the directory's RPC) is a failure, not an answer, and is rethrown, so
    // the fence answers it as no answer rather than handing the app a permanent refusal. Matched on
    // the message both hosts write, since an error class does not survive the Durable Object hop.
    if (account === undefined && isSeveralLive(e, provider)) {
      return refuse(409, `more than one ${provider} connection is live; name the account in the reference`);
    }
    throw e;
  }
  if (!open) return refuse(404, `no live ${provider} connection${account ? ` for that account` : ''}`);
  if (open.expiresAt !== null && Date.parse(open.expiresAt) <= Date.parse(deps.now())) {
    return refuse(409, `the ${provider} connection's credential has expired; reconnect it`);
  }
  const value = (open.secret as Record<string, unknown>)[field];
  if (typeof value !== 'string' || value.length === 0) return refuse(404, `the ${provider} connection holds no value for '${field}'`);

  const answer = credentialResolution.safeParse({ ok: true, value, binding: declared.sentTo, scheme });
  // Only the value can fail here: the binding and the scheme were parsed where they were declared.
  if (!answer.success) return refuse(422, `the stored value of ${named} cannot be sent in a header`);
  return answer.data;
}
