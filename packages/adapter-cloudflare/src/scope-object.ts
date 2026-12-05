/**
 * #3466: the scope class as its own Durable Object, with a written RPC surface (`rpc: 'listed'` on
 * `defineScopeDO`). Opt-in, default off: without it, `defineScopeDO` returns the scope class itself,
 * byte for byte as before.
 *
 * Why it exists. Workers RPC exposes every function on a Durable Object's prototype chain, and
 * TypeScript's `private` is erased at run time, so the scope class answers each of its internal
 * helpers (a dump's staging and loading steps, module registration, the import apply) as RPC to
 * whoever holds the namespace. This class is the boundary the scope supervisor already draws, for
 * the object form: its prototype holds only the scope's listed RPC methods (`SCOPE_RPC_METHODS`)
 * and the hooks the runtime itself calls (`OBJECT_RUNTIME_HOOKS`), each handed to the scope class
 * constructed inside it on the same `ctx` and `env`. Its storage is the object's storage, so the
 * scope it serves is the one the object form would serve. The facet doors (`supervisedCall`,
 * `liveAdmit`, `liveCatchUp`) are not on it: a scope run as an object has no supervisor.
 */
import type { DurableObject } from 'cloudflare:workers';
import { listedObject } from './listed-object.js';
import { SCOPE_RPC_METHODS } from './scope-facets.js';
import type { ScopeDoEnv } from './scope-do.js';

/** The handlers the runtime calls on the object itself: requests, the alarm, the hibernatable sockets. */
export const OBJECT_RUNTIME_HOOKS = ['fetch', 'alarm', 'webSocketMessage', 'webSocketClose', 'webSocketError'] as const;

type ScopeClass = new (ctx: DurableObjectState, env: ScopeDoEnv) => DurableObject<ScopeDoEnv>;

/**
 * The scope class `Scope`, behind a prototype holding only its listed surface (`listedObject`). Its
 * constructor's work (the rollback fence among it) runs when the object's does, and throws out of
 * it as it would.
 */
export function listedScopeObject(Scope: ScopeClass): ScopeClass {
  return listedObject(Scope, [...SCOPE_RPC_METHODS, ...OBJECT_RUNTIME_HOOKS]);
}
