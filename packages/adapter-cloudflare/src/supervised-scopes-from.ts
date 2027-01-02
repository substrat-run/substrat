import { SCOPE_END_FORM_MARK, SCOPE_OBJECT_BINDING } from '@substrat-run/contracts';
import { SCOPE_SUPERVISED_BINDING } from './scope-facet-move.js';

/**
 * Track B (#3466): the two options a host needs in an app that runs both scope classes, read off the
 * script's env. A generated entry of such an app (`substrat.entry.scopes: "new-supervised"`) spreads it into
 * its host, and an entry written by hand (`substrat.handWrittenEntry.scopes`) into every host it builds:
 *
 * ```ts
 * new CloudflareScopeHost({ scope: env.SCOPE, permissions, ...supervisedScopesFrom(env) })
 * ```
 *
 * The push binds the supervisor class (`SCOPE_SUPERVISED`) from that declaration, so the env says which
 * form of release this is: with the binding, a scope is served where the record of its class says and a
 * new one starts in a facet; without it, nothing is added and the host serves the one class `SCOPE` binds.
 * Once the platform has turned the script to the end form, `SCOPE_OBJECT` names the object form's class, for the door
 * that empties a left copy alone.
 */
export function supervisedScopesFrom(env: object): { supervisedScope?: DurableObjectNamespace; newScopes?: 'supervised'; leftObjectScope?: DurableObjectNamespace } {
  // For the control plane, which looks for this literal in the bundle: written where no build can drop it. Nothing reads it here.
  (globalThis as Record<symbol, unknown>)[Symbol.for(SCOPE_END_FORM_MARK)] = true;
  const supervisedScope = (env as Record<string, unknown>)[SCOPE_SUPERVISED_BINDING] as DurableObjectNamespace | undefined;
  const leftObjectScope = (env as Record<string, unknown>)[SCOPE_OBJECT_BINDING] as DurableObjectNamespace | undefined;
  if (supervisedScope === undefined && leftObjectScope !== undefined) return { leftObjectScope };
  return supervisedScope === undefined ? {} : { supervisedScope, newScopes: 'supervised' };
}
