/**
 * The home scope (K-64, D-75, #3625): the scope of type `home` that holds what concerns a whole
 * tenant within one app, one per (tenant, app, environment). Written once, over the directory's
 * `scopes` rows, so both adapters' directories answer it the same way.
 *
 * **Nothing is stored for it.** The home scope of production is the earliest live scope of the app
 * in the tenant that is primary (no copy, no preview), has no parent and is of type `home`: earliest
 * by `created_at`, then by scope id. Both are fixed when the scope is provisioned and never move, so
 * which install is home is recorded once, by the row itself, and needs no column, no backfill and no
 * step by anyone. A tenant with one install of an app finds it is its home scope. A tenant with
 * several keeps them all working: the earliest is home and the others stay ordinary scopes of the
 * same type (D-83 leaves several installs open). "Live" is every status but `archived` and `reaped`,
 * the ones that release a scope's slug, so a suspended home stays home and an app deleted from the
 * tenant (archived) leaves room for an install again. Archiving the home of a tenant that kept
 * another install hands the role to the next earliest one; unarchiving it takes the role back.
 *
 * **A named environment's home scope is its own scope** (D-83: a named environment is a tagged,
 * pinned preview): the preview the environment is a name over, when that preview is of type `home`.
 * A preview never counts toward production's.
 *
 * **A second is refused.** An install (`ProvisionScopeInput.install`, set by the doors that install an
 * app for a tenant: the dashboard's, and a manager's `provision-tenant`) that is parentless, of type
 * `home` and primary is refused while the app has a live home scope in the tenant
 * (`secondHomeRefusal`), judged in the directory write's own unit. A provision that is no install is
 * not judged: a copy or a preview (never primary), a child (it has a parent), and the host's own
 * primitive, which platform code and every suite use to make scopes.
 *
 * **A sibling of the home scope is refused where the app declares scope types** (#2993):
 * a provision a scope of the app asked for beside itself (`ProvisionScopeInput.sibling`:
 * `provision-sibling`, the scopes route) takes its type and no parent, so beside a home scope it is
 * a second one by another door. An app that declares types has the door K-64 gives a new scope
 * instead, a child of the home scope (`provision-child`), so there it is refused as a second install
 * is, in the same unit. An app that declares none has no child type to offer: its siblings stay the
 * ordinary scopes the paragraph above keeps working (what a multi-scope app adds sites with), until
 * the owner's word on several installs (D-83).
 *
 * **A typed child's parent defaults to the home scope** (`homeParentOf`): a new scope of a type
 * other than `home` that names no parent, and is no copy, is provisioned as a child of its app's home
 * scope in production, and is then judged as any child is (`childScopeRefusal`). With no home scope
 * it is refused as before (`parentlessScopeRefusal`).
 *
 * What is NOT here: anything moved into the home scope. What a tenant holds per app elsewhere today
 * (per-tenant stores, the tenant directory) stays where it is until the home scope is measured.
 */
import { PRODUCTION_ENVIRONMENT, substratError, type ScopeId, type SubstratError, type TenantId } from '@substrat-run/contracts';
import { previewScopeSlug } from './app-environments.js';
import { HOME_SCOPE_TYPE } from './scope-types.js';
import type { SwitchSql } from './system-switch.js';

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

/** The home scope of the app in production, or null when the tenant has no live install of it. */
function productionHomeIn(sql: SwitchSql, tenantId: string, vertical: string): ScopeId | null {
  const row = sql.all(
    `SELECT scope_id FROM scopes WHERE tenant_id = ? AND vertical = ? AND ${HOME_SCOPE_CANDIDATE_SQL}
      ORDER BY created_at, scope_id LIMIT 1`,
    tenantId, vertical,
  )[0] as { scope_id: string } | undefined;
  return row ? (row.scope_id as ScopeId) : null;
}

/**
 * The home scope of (tenant, app, environment), or null when there is none: production's is its
 * earliest live install; a named environment's is the preview it names, when that preview is live
 * and of type `home`. An environment the app does not have answers null. Read in the caller's
 * directory; nothing is written.
 */
export function homeScopeIn(
  sql: SwitchSql,
  tenantId: TenantId | string,
  vertical: string,
  environment: string = PRODUCTION_ENVIRONMENT,
): ScopeId | null {
  if (environment === PRODUCTION_ENVIRONMENT) return productionHomeIn(sql, tenantId, vertical);
  const named = sql.all('SELECT 1 FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, vertical, environment);
  if (named.length === 0) return null;
  const row = sql.all(
    `SELECT scope_id FROM scopes
      WHERE tenant_id = ? AND vertical = ? AND kind = 'preview' AND slug = ?
        AND status NOT IN ('archived', 'reaped') AND (scope_type IS NULL OR scope_type = 'home')
      ORDER BY created_at, scope_id LIMIT 1`,
    tenantId, vertical, previewScopeSlug(vertical, environment),
  )[0] as { scope_id: string } | undefined;
  return row ? (row.scope_id as ScopeId) : null;
}

/**
 * #2993: the `conflict` reason on the refusal of a sibling beside a typed app's home scope, so a door
 * that asked for the sibling (the `provision-sibling` drain) can tell it from any other conflict and
 * settle it at once: no retry changes it.
 */
export const SIBLING_OF_HOME_REASON = 'sibling_of_home' as const;

/** What a provision is, as far as the home rule reads it. */
export interface HomeClaimFacts {
  readonly vertical: string | null;
  /** The type the provision gives the scope. */
  readonly type: string;
  readonly parentScopeId: string | null;
  readonly forkedFrom: string | null;
  readonly kind: string;
  /** `ProvisionScopeInput.install`: the provision is a door installing the app for the tenant. */
  readonly install?: boolean;
  /** `ProvisionScopeInput.sibling`: a scope of the app asked for this one beside itself (#2993). */
  readonly sibling?: boolean;
  /** The app declares scope types, by the host's own declaration or by its deployed version's. */
  readonly typed?: boolean;
}

/**
 * Whether a NEW scope claims its app's home in production: an install, or a sibling of an app that
 * declares scope types (#2993), that is parentless, of type `home`, primary and of an app. A sibling
 * of an untyped app, a copy, a preview, a child and a provision that says neither do not.
 */
export function claimsHome(facts: HomeClaimFacts): boolean {
  return (
    (facts.install === true || (facts.sibling === true && facts.typed === true)) &&
    facts.vertical !== null &&
    facts.type === HOME_SCOPE_TYPE &&
    facts.parentScopeId === null &&
    facts.forkedFrom === null &&
    facts.kind !== 'preview'
  );
}

/**
 * Why a NEW scope may not be provisioned because its app already has a home scope in the tenant, or
 * null. `conflict`: the tenant has the app, and that is a fact about the directory, not the input.
 * Read in the directory write's own unit, so two installs racing cannot both pass.
 */
export function secondHomeRefusal(
  sql: SwitchSql,
  tenantId: string,
  scopeId: string,
  facts: HomeClaimFacts,
): SubstratError | null {
  if (!claimsHome(facts)) return null;
  const home = productionHomeIn(sql, tenantId, facts.vertical!);
  if (home === null || home === scopeId) return null;
  if (facts.install !== true) {
    return substratError(
      'conflict',
      `tenant ${tenantId} has '${facts.vertical}' with home scope ${home}, and an app that declares scope types has one ` +
        `home scope per tenant and environment: a new scope is a child of it (provision-child), not a sibling beside it`,
      { reason: SIBLING_OF_HOME_REASON },
    );
  }
  return substratError(
    'conflict',
    `tenant ${tenantId} already has '${facts.vertical}': its home scope is ${home}, and an app has one home scope per ` +
      `tenant and environment. Add a scope beside it, or a child of it, instead of a second install`,
  );
}

/**
 * The parent a NEW scope is given when it names none (#3625): its app's home scope in production,
 * for a scope of a type other than `home` that is no copy. `null` otherwise, and when the app has no
 * home scope in the tenant, which `parentlessScopeRefusal` then refuses as before. The parent it
 * answers is judged as any named parent is.
 */
export function homeParentOf(
  sql: SwitchSql,
  tenantId: string,
  facts: { readonly vertical: string | null; readonly type: string; readonly forkedFrom: string | null },
): ScopeId | null {
  if (facts.type === HOME_SCOPE_TYPE || facts.forkedFrom !== null || facts.vertical === null) return null;
  return productionHomeIn(sql, tenantId, facts.vertical);
}
