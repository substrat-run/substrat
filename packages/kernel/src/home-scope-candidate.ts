/**
 * What makes a scope a home candidate (K-64, D-75, #3625), apart from `home-scope.ts` so that the
 * peer resolution can read it: `home-scope.ts` reaches `app-environments.ts`, which reaches
 * `peer.ts`, so `peer.ts` importing it would be a runtime import cycle (#1978). This module
 * imports nothing of the kernel's but the type name.
 */
import { HOME_SCOPE_TYPE } from './scope-types.js';

/**
 * SQL: the predicate a `scopes` row meets to be a candidate for its app's home in production —
 * live, primary, parentless, of type `home` (`NULL` is `home`, every row from before types). One
 * string, so the lookup and the refusal cannot disagree.
 */
export const HOME_SCOPE_CANDIDATE_SQL =
  "status NOT IN ('archived', 'reaped') AND parent_scope_id IS NULL AND forked_from IS NULL " +
  "AND (kind IS NULL OR kind <> 'preview') AND (scope_type IS NULL OR scope_type = 'home')";

/**
 * `HOME_SCOPE_CANDIDATE_SQL` over a scope already read, for a rule that holds rows rather than a
 * directory (the peer resolution, #3625): live, primary, parentless, of type `home`. The two say
 * the same thing, and `homeScopeAmong` orders as `homeScopeIn` does.
 */
export function isHomeScopeCandidate(scope: {
  readonly status: string;
  readonly parentScopeId: string | null;
  readonly forkedFrom: string | null;
  readonly kind: string | null;
  readonly scopeType?: string | null | undefined;
}): boolean {
  return scope.status !== 'archived' && scope.status !== 'reaped' && scope.parentScopeId === null &&
    !scope.forkedFrom && scope.kind !== 'preview' && (scope.scopeType == null || scope.scopeType === HOME_SCOPE_TYPE);
}

/**
 * The home scope among `scopes`, all of one app in one tenant: the earliest home candidate by
 * `createdAt`, then by id, as `homeScopeIn` orders the directory's rows. Null when none is one.
 */
export function homeScopeAmong<S extends Parameters<typeof isHomeScopeCandidate>[0] & { readonly id: string; readonly createdAt: string }>(
  scopes: Iterable<S>,
): S | null {
  let home: S | null = null;
  for (const s of scopes) {
    if (!isHomeScopeCandidate(s)) continue;
    if (home === null || s.createdAt < home.createdAt || (s.createdAt === home.createdAt && s.id < home.id)) home = s;
  }
  return home;
}
