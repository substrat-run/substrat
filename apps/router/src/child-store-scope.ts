import { ROUTE_MEMORY_TTL_MS, type RouteMemoryCache, type ScopeLink } from '@substrat-run/adapter-cloudflare/routing';

/**
 * K-64 (#2995): whether a store call may name a scope other than the one it was dispatched to. Reach
 * follows the parent link: a child of the dispatched scope is reached, a sibling never is (#2407). The
 * link is the directory's, so an app cannot claim one: a preview, which holds no children, reaches no
 * scope of the install it was copied from whatever its code says. One level: the link names the
 * dispatched scope itself, so a child of a child is refused. The parent's own lifecycle is not read
 * here: a call comes only from a dispatch, and a scope that is not active is not dispatched.
 */

/** A scope's link, or undefined for one the tenant does not hold. `fresh` asks the directory past any memory. */
export type ScopeLinkReader = (tenantId: string, scopeId: string, opts?: { readonly fresh: true }) => Promise<ScopeLink | undefined>;

interface ChildStoreCaller {
  readonly tenantId: string;
  readonly scopeId: string;
  readonly vertical: string;
  readonly deploymentRef?: string | null;
}

/**
 * Whether `link` is an active child of the calling scope, of the same app, on the script the call came
 * from. The script, because the binding and the store driver are judged by the caller's version, and a
 * child follows its parent onto its script: one elsewhere reads as unknown. A dispatch that names no
 * deployment, and a child dispatched per version, therefore reach nothing.
 */
const isChildOf = (link: ScopeLink | undefined, caller: ChildStoreCaller): boolean =>
  link !== undefined &&
  link.parentScopeId === caller.scopeId &&
  link.vertical === caller.vertical &&
  link.status === 'active' &&
  link.servingRef !== null &&
  link.servingRef === caller.deploymentRef;

/**
 * Judged by what the isolate remembers first, then by the directory. Only a yes is taken from memory:
 * a no may be a child provisioned, or moved with its parent, since it was read.
 */
export async function childScopeReached(read: ScopeLinkReader, caller: ChildStoreCaller, scopeId: string): Promise<boolean> {
  if (isChildOf(await read(caller.tenantId, scopeId), caller)) return true;
  return isChildOf(await read(caller.tenantId, scopeId, { fresh: true }), caller);
}

/**
 * `read` behind one isolate's memory, kept as long as a route is (K-72, inside D-77's five minutes): a
 * child suspended since is refused by its own door in the app before the call leaves, and here once
 * the entry lapses. Holds plain data only.
 */
export function rememberedScopeLink(
  read: (tenantId: string, scopeId: string) => Promise<ScopeLink | undefined>,
  cache: RouteMemoryCache,
  now: () => number = Date.now,
): ScopeLinkReader {
  return async (tenantId, scopeId, opts) => {
    const key = `link:${tenantId}/${scopeId}`;
    if (!opts?.fresh) return cache.get(key, now())?.value as ScopeLink | undefined;
    const link = await read(tenantId, scopeId);
    if (link) cache.set(key, link, now() + ROUTE_MEMORY_TTL_MS);
    return link;
  };
}
