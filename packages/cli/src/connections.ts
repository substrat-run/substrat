import { NO_SCOPE_BINDINGS_REASON, type ConnectionScopeBindingInput, type ControlPlaneError } from '@substrat-run/control-plane-client';
import { planeFor, refusalBody, viaPlane, bodyOrStatus } from './plane.js';

export interface ConnectionCommandOptions {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  connectionId: string;
}

export function bindConnectionScope(opts: ConnectionCommandOptions & { scopeId: string; input: ConnectionScopeBindingInput }) {
  return viaPlane(
    () => planeFor(opts.controlPlaneUrl, opts.header).bindConnectionScope(opts.tenantId, opts.connectionId, opts.scopeId, opts.input),
    (e) => noScopeBindings(e) ?? new Error(`connection bind refused (${e.status}): ${bodyOrStatus(e)}`),
  );
}

/** A bind refused because the connection's provider holds no scope bindings at all (mail, e-signing), in words. */
function noScopeBindings(e: ControlPlaneError): Error | undefined {
  const body = refusalBody(e) as { reason?: string } | null;
  return body?.reason === NO_SCOPE_BINDINGS_REASON
    ? new Error("connection bind refused: this connection's provider holds no scope bindings, so there is nothing to bind")
    : undefined;
}

export function removeConnectionBinding(opts: ConnectionCommandOptions & { scopeId: string }) {
  return viaPlane(
    () => planeFor(opts.controlPlaneUrl, opts.header).removeConnectionBinding(opts.tenantId, opts.connectionId, opts.scopeId),
    (e) => new Error(`connection unbind refused (${e.status}): ${bodyOrStatus(e)}`),
  );
}

export function listConnectionBindings(opts: ConnectionCommandOptions) {
  return viaPlane(
    () => planeFor(opts.controlPlaneUrl, opts.header).listConnectionBindings(opts.tenantId, opts.connectionId),
    (e) => new Error(`connection bindings refused (${e.status}): ${bodyOrStatus(e)}`),
  );
}

/**
 * `substrat connection bindings`: the list as JSON on stdout, as before. An empty list is also said in
 * words on stderr, since a provider that holds no scope bindings (mail, e-signing) answers one too.
 */
export async function printConnectionBindings(opts: ConnectionCommandOptions) {
  const bindings = await listConnectionBindings(opts);
  console.log(JSON.stringify(bindings, null, 2));
  if (bindings.length === 0) console.error('No scope bindings: this connection holds none, and a provider such as mail or e-signing holds none at all.');
  return bindings;
}
