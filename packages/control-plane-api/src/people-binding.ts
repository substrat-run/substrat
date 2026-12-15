/**
 * K-63, target §4: the install binding a dependent to its master.
 *
 * A dependent takes its people from the app its running version names as `people.master`
 * (`substrat.people`, or a dependency's `people`, which `substrat push` folds into it). Push makes
 * that master an app the dependent `calls`, so the person question is a peer call, resolved by the
 * router per tenant (`resolvePeerInstanceFrom`). Left to slug resolution, the master is "the one
 * live install of that app in the tenant", which moves when the tenant installs a second one
 * (every person shut out as ambiguous) or archives the first and installs another (the dependent
 * asks a different master about people whose ids it holds from the old one).
 *
 * So an install records which master install the dependent takes its people from, as the scope's
 * peer binding for the master's app (#1720's table, audited as `setPeerBinding`). From then on the
 * router asks that install, and when it goes away the binding is invalidated and the dependent
 * admits nobody until the tenant chooses again, which is K-63's failure mode, never a silent move.
 *
 * Without a choice, only an install with exactly one candidate is bound. Zero or several bind
 * nothing and say so, for the tenant to install the master or choose one on the app's peers panel.
 * With a choice (the install form's, or the resume's, when the tenant has several masters), the
 * chosen install is bound if it is one of the candidates, and refused if it is not: a choice is
 * never widened to "any install of the master". A binding the scope already holds is the tenant's
 * earlier choice and is never replaced here, invalidated or not, with a choice or without one.
 *
 * The row records that it is the master's (`peer_bindings.people`, K-63): every write the tenant makes
 * of the dependent's binding to its master records it, this route's and the peers panel's, so the
 * binding is the dependency's own record and not only where a call happens to go. A directory switched
 * to enforce it (`PEOPLE_MASTER_BINDING=enforce`) refuses a dependent's call to a master no such row
 * names. Rows written before the record existed are recorded by `POST /people-bindings/backfill`.
 *
 * Target architecture: the binding is the first half of §3's "binding an install makes", written
 * through today's peer binding. The erasure fan-out (`dependent-people.ts`) still finds dependents by
 * declaration.
 */
import {
  LIST_PAGE_MAX,
  peopleOfManifestJson,
  type PeopleMasterBinding,
  type PlatformActorId,
  type Scope,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { isPeerInstanceOf, samePeerVertical, resolveVerticalInstanceFrom, type HostAdmin } from '@substrat-run/kernel';
import { runningVersionOf } from './platform-scope-stores.js';

export type PeopleBindingAdmin = Pick<
  HostAdmin,
  'verticalServing' | 'versionManifest' | 'peerBinding' | 'peerBindings' | 'getScopeRecord' | 'getTenant' | 'listScopes'
>;

/**
 * What to bind, before anything is written: a final answer, the one write to make, or a refusal of
 * the tenant's choice (it names no live install of the master), which the route answers as 409.
 */
export type PeopleBindingPlan =
  /** `unmarked`: a `kept` row that does not yet record it is the master's (K-63), by the name it stands under. */
  | { readonly done: PeopleMasterBinding; readonly unmarked?: string }
  | { readonly bind: { readonly master: string; /** The chosen install's registered app. */ readonly app: string; readonly targetScopeId: ScopeId } }
  | { readonly refused: string };

/** The tenant's active scopes, every page: a master's install may be spelled `<tenantSlug>/<slug>`. */
async function activeScopesOf(admin: PeopleBindingAdmin, actor: PlatformActorId, tenantId: TenantId): Promise<Scope[]> {
  const found: Scope[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await admin.listScopes(actor, { tenantId, status: ['active'], limit: LIST_PAGE_MAX, ...(cursor ? { cursor } : {}) });
    found.push(...page);
    if (page.length < LIST_PAGE_MAX) return found;
    cursor = page.at(-1)!.id;
  }
}

/**
 * Decide the binding for `scope`, a dependent install, reading only. The write, when there is one,
 * is the caller's, so it can audit it as every peer binding is audited. `chosen` is the master
 * install the tenant picked, when it picked one.
 */
export async function planPeopleBinding(
  admin: PeopleBindingAdmin,
  actor: PlatformActorId,
  scope: Pick<Scope, 'id' | 'tenantId' | 'vertical' | 'verticalVersionId' | 'servingRef'>,
  chosen?: ScopeId,
): Promise<PeopleBindingPlan> {
  const { versionId } = await runningVersionOf(admin, actor, scope);
  if (!scope.vertical || !versionId) return { done: { outcome: 'no-version' } };
  const master = peopleOfManifestJson(await admin.versionManifest(actor, scope.vertical, versionId))?.master;
  if (!master) return { done: { outcome: 'no-master' } };

  const tenant = { id: scope.tenantId, slug: (await admin.getTenant(actor, scope.tenantId))?.slug ?? null };
  // A peers-panel choice can stand under the pinned spelling even when the exact app is live.
  // Never backfill over that choice, including when its target is no longer available.
  const marked = (await admin.peerBindings(actor, scope.tenantId, scope.id))
    .find((row) => row.people && samePeerVertical(row.vertical, master, tenant.slug));
  if (marked) {
    const target = await admin.getScopeRecord(actor, scope.tenantId, marked.targetScopeId);
    if (marked.invalidated || !target || !isPeerInstanceOf(target, tenant, master) || !isPeerInstanceOf(target, tenant, marked.vertical)) {
      return { done: { outcome: 'bound-unavailable', master, targetScopeId: marked.targetScopeId } };
    }
    return { done: { outcome: 'kept', master, targetScopeId: marked.targetScopeId } };
  }
  const held = await admin.peerBinding(actor, scope.tenantId, scope.id, master);
  if (held) {
    return held.invalidated
      ? { done: { outcome: 'bound-unavailable', master, targetScopeId: held.targetScopeId } }
      : { done: { outcome: 'kept', master, targetScopeId: held.targetScopeId }, ...(held.people ? {} : { unmarked: held.vertical }) };
  }

  const scopes = (await activeScopesOf(admin, actor, scope.tenantId)).filter((s) => s.id !== scope.id);
  if (chosen !== undefined) {
    // Every live install of the master is a candidate the tenant may choose, under either spelling.
    const picked = scopes.find((s) => s.id === chosen && isPeerInstanceOf(s, tenant, master));
    return picked
      ? { bind: { master, app: picked.vertical!, targetScopeId: chosen } }
      : { refused: `the chosen install is not a live install of '${master}', which this app takes its people from, in this tenant` };
  }
  // The resolver prefers an exact spelling; the candidates a tenant chooses between are the same set.
  const live = scopes.filter((s) => isPeerInstanceOf(s, tenant, master));
  const exact = live.filter((s) => s.vertical === master);
  const candidates = exact.length > 0 ? exact : live;
  // Several bind nothing, even where a call would reach the master's home scope (#3625): a binding is
  // kept for good, so it is the tenant's choice, never the platform's.
  if (candidates.length > 1) return { done: { outcome: 'ambiguous', master, candidates: candidates.map((s) => s.id) } };
  const resolution = resolveVerticalInstanceFrom(scopes, tenant, master);
  if (resolution.outcome === 'resolved') return { bind: { master, app: candidates[0]!.vertical!, targetScopeId: resolution.instance.scopeId } };
  return { done: { outcome: 'not-installed', master } };
}

/** The most installs one page of `POST /people-bindings/backfill` walks. */
export const PEOPLE_BACKFILL_PAGE_MAX = 100;

/**
 * One install's line on a page of the people-binding backfill (K-63). `current`: its binding already
 * records its master. `would-mark`/`marked`: it holds a live binding to its master that did not record
 * it, recorded on a real run with the target unchanged. `would-bind`/`bound`: it holds none, and the
 * tenant has exactly one live install of the master, the one its calls reach today. `undecided`: none
 * the platform may pick (several, none, or one that went away), for the tenant to choose. An install
 * whose running version takes its people from nobody is left out.
 */
export type PeopleBackfillEntry =
  | { readonly tenantId: TenantId; readonly scopeId: ScopeId; readonly outcome: 'current' | 'would-mark' | 'marked' | 'would-bind' | 'bound'; readonly master: string; readonly targetScopeId: ScopeId }
  | { readonly tenantId: TenantId; readonly scopeId: ScopeId; readonly outcome: 'undecided'; readonly master: string; readonly reason: PeopleMasterBinding['outcome'] | 'refused' }
  | { readonly tenantId: TenantId; readonly scopeId: ScopeId; readonly outcome: 'failed'; readonly master: string; readonly reason: string };

/** What `POST /people-bindings/backfill` answers; `nextCursor` is null on the last page. */
export interface PeopleBackfillPage {
  readonly vertical: string;
  readonly dryRun: boolean;
  readonly nextCursor: string | null;
  readonly installs: readonly PeopleBackfillEntry[];
}
