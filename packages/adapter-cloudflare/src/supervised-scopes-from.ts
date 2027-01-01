import { SCOPE_SUPERVISED_BINDING } from './scope-facet-move.js';

/**
 * Track B (#3466): the two options a host needs in an app that runs both scope classes, read off the
 * script's env. For an entry written by hand whose app declares `substrat.handWrittenEntry.scopes:
 * "new-supervised"`, spread into every `CloudflareScopeHost` it builds:
 *
 * ```ts
 * new CloudflareScopeHost({ scope: env.SCOPE, permissions, ...supervisedScopesFrom(env) })
 * ```
 *
 * The push binds the supervisor class (`SCOPE_SUPERVISED`) from that declaration, so the env says which
 * form of release this is: with the binding, a scope is served where the record of its class says and a
 * new one starts in a facet; without it, nothing is added and the host is what it was. A generated entry
 * writes the same two options out (`renderEntry`).
 */
export function supervisedScopesFrom(env: object): { supervisedScope?: DurableObjectNamespace; newScopes?: 'supervised' } {
  const supervisedScope = (env as Record<string, unknown>)[SCOPE_SUPERVISED_BINDING] as DurableObjectNamespace | undefined;
  return supervisedScope === undefined ? {} : { supervisedScope, newScopes: 'supervised' };
}
