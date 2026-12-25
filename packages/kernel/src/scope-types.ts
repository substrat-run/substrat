/**
 * Scope types on a host (#2993, K-64): which modules a scope of each type runs, and the type a
 * provision gives a scope. Both adapters read these, so a pure host and a Durable Object agree on
 * what a scope of a type is.
 *
 * The declaration and its full rules are `@substrat-run/contracts` (`scopeTypeOffences`, which
 * `definePermissions` applies at load). A host is handed the declared surface as its
 * `permissions` and holds again only what it acts on: a `home` type, unique names, and modules the
 * surface lists. A host given no `permissions`, or a surface declaring no types, has one `home`
 * type running every registered module, as every host does today.
 */
import {
  childAsParentRefusal,
  childTypeRefusal,
  HOME_SCOPE_TYPE,
  SCOPE_TYPE_NAME,
  scopeTypesOfManifestJson,
  substratError,
  type ModuleId,
  type PrincipalId,
  type SubstratError,
} from '@substrat-run/contracts';

export { HOME_SCOPE_TYPE };

/** A scope type as a host reads it off its `permissions`: a name, the modules it runs and its roles. */
export interface HostScopeTypeDeclaration {
  readonly name: string;
  readonly modules: readonly string[];
  /** The vertical's roles that exist on a scope of this type (#2993 part 3). Absent: none. */
  readonly roles?: readonly string[];
  /** The types a scope of this type may hold as children (#2995). Absent: none. */
  readonly children?: readonly string[];
  /**
   * How a request may reach a scope of this type (#2995): `direct`, `parent`, `app` (K-64) or several.
   * Absent: the contract's default, `direct` for the home type and `parent` for any other.
   */
  readonly accepts?: readonly ('direct' | 'parent' | 'app')[];
  /**
   * #3962: the role a scope's owner is seated in on a scope of this type, one of its {@link roles}.
   * Absent: the app's one owner role, seated only where the type holds it.
   */
  readonly ownerRole?: string;
}

/**
 * The `_substrat_meta` key a Durable Object records its scope's type under (#2993 part 3), as it
 * records its tenant: written once at provision, read at wake. Absent is `home`, which every scope
 * from before scope types is. It describes this store, never the data, so no dump carries it
 * (`STORE_LOCAL_META_KEYS`): a copy's type is the one its own provision fixed.
 */
export const SCOPE_TYPE_META_KEY = 'scope_type';

/**
 * The `_substrat_meta` key a Durable Object records its scope's PARENT under (#2995, K-64), beside its
 * type: written once, when the platform provisions the scope as a child, and read at each door. Absent
 * is no parent. Store-local like the type (`STORE_LOCAL_META_KEYS`), so no dump carries it: a copy
 * carries no link, and a load into a child's own store keeps the one its provision fixed.
 */
export const PARENT_SCOPE_META_KEY = 'parent_scope';

/**
 * The modules each type runs. `declared: false` is the one implicit `home` type, whose module set
 * is every module registered (`null`), so nothing about such a host changes.
 */
export type ScopeTypePlan =
  | { readonly declared: false }
  | {
      readonly declared: true;
      /** Each type's modules. */
      readonly types: ReadonlyMap<string, ReadonlySet<string>>;
      /** Each type's roles (#2993 part 3). */
      readonly roles: ReadonlyMap<string, ReadonlySet<string>>;
      /** Every role some type names: the roles a scope-role door judges by type. */
      readonly typedRoles: ReadonlySet<string>;
      /** Each type's child types (#2995). */
      readonly children: ReadonlyMap<string, ReadonlySet<string>>;
      /** How each type may be reached (#2995). */
      readonly accepts: ReadonlyMap<string, ReadonlySet<ScopeAccess>>;
      /** The owner role of each type that declares one (#3962). */
      readonly ownerRoles: ReadonlyMap<string, string>;
    };

/**
 * How a request reaches a scope (#2995): routed to it, or from its parent's host code through the
 * door, as a person (`parent`) or as the app itself (`app`, K-64).
 */
export type ScopeAccess = 'direct' | 'parent' | 'app';

/** What a host's `permissions` carries for this: its listed modules, and its types if declared. */
export interface ScopeTypeSource {
  readonly modules: readonly { manifest: { id: string } }[];
  readonly scopeTypes?: readonly HostScopeTypeDeclaration[];
}

/** The host's plan from its `permissions`. Throws, at construction, on a declaration it cannot act on. */
export function scopeTypePlanOf(permissions: ScopeTypeSource | undefined): ScopeTypePlan {
  const declared = permissions?.scopeTypes;
  if (!declared) return { declared: false };
  const listed = new Set(permissions.modules.map((m) => m.manifest.id));
  const types = new Map<string, ReadonlySet<string>>();
  const roles = new Map<string, ReadonlySet<string>>();
  const typedRoles = new Set<string>();
  const children = new Map<string, ReadonlySet<string>>();
  const accepts = new Map<string, ReadonlySet<ScopeAccess>>();
  const ownerRoles = new Map<string, string>();
  for (const t of declared) {
    if (!SCOPE_TYPE_NAME.test(t.name)) throw new Error(`scope type '${t.name}': a name is a lowercase slug (${SCOPE_TYPE_NAME.source})`);
    if (types.has(t.name)) throw new Error(`scope type '${t.name}' is declared twice`);
    const unlisted = t.modules.filter((id) => !listed.has(id));
    if (unlisted.length) {
      throw new Error(
        `scope type '${t.name}' runs ${unlisted.map((id) => `'${id}'`).join(', ')}, which this host's permissions do not list. ` +
          'A type names modules of the surface it is declared on',
      );
    }
    types.set(t.name, new Set(t.modules));
    roles.set(t.name, new Set(t.roles ?? []));
    for (const r of t.roles ?? []) typedRoles.add(r);
    children.set(t.name, new Set(t.children ?? []));
    accepts.set(t.name, new Set(t.accepts ?? (t.name === HOME_SCOPE_TYPE ? ['direct'] : ['parent'])));
    if (t.ownerRole !== undefined) {
      // #3962: the owner is seated in a role the type holds, as `scopeTypeOffences` refuses at load.
      if (!(t.roles ?? []).includes(t.ownerRole)) {
        throw new Error(`scope type '${t.name}' seats its owner in role '${t.ownerRole}', which it does not hold`);
      }
      ownerRoles.set(t.name, t.ownerRole);
    }
  }
  if (!types.has(HOME_SCOPE_TYPE)) {
    throw new Error(`no scope type is named '${HOME_SCOPE_TYPE}': it is the type an install provisions, and every app has one`);
  }
  // #2995: what a host acts on when it writes a parent link. Every child type is declared, none is
  // the home type, and a child type holds no children of its own: one level.
  for (const [name, kids] of children) {
    for (const kid of kids) {
      if (kid === HOME_SCOPE_TYPE) throw new Error(`scope type '${name}' names '${HOME_SCOPE_TYPE}' as a child. The home type has no parent`);
      if (!types.has(kid)) throw new Error(`scope type '${name}' names child type '${kid}', which is not declared`);
      if ((children.get(kid)?.size ?? 0) > 0) {
        throw new Error(`scope type '${kid}' is a child type and declares children of its own. Children are one level deep (#2995)`);
      }
    }
  }
  return { declared: true, types, roles, typedRoles, children, accepts, ownerRoles };
}

/**
 * #2993 part 4: the plan of a vertical as its STORED deploy manifest declares it, for a module-less
 * coordinator, which registers none of the vertical's modules and so has no `permissions` of its
 * own for it. The types name the modules they run, so those are the modules listed. A manifest that
 * declares no types, or none this reads, is the one implicit `home` type: such a coordinator then
 * refuses every other type, as it did before the manifest carried them.
 */
export function scopeTypePlanOfManifest(manifestJson: string | null | undefined): ScopeTypePlan {
  const declared = scopeTypesOfManifestJson(manifestJson);
  if (declared === undefined) return { declared: false };
  const modules = [...new Set(declared.flatMap((t) => t.modules))].map((id) => ({ manifest: { id } }));
  try {
    return scopeTypePlanOf({ modules, scopeTypes: declared });
  } catch {
    // A push refuses such a declaration (`pushedScopeTypeProblems`); one stored anyway is read as none.
    return { declared: false };
  }
}

/** Whether a scope of `type` runs `moduleId`. On a host with no declared types, every module runs. */
export function scopeTypeRuns(plan: ScopeTypePlan, type: string, moduleId: string): boolean {
  if (!plan.declared) return true;
  return plan.types.get(type)?.has(moduleId) ?? false;
}

/**
 * The type a provision gives a scope, and the rule that keeps it: the type is fixed when the scope
 * is first provisioned (#2993). `recorded` is what the directory holds for an existing scope
 * (`null` for a row from before types, which is `home`), or `undefined` for a new one.
 *
 * Refused: a type this host does not declare (`validation_failed`), and a re-provision naming a
 * type other than the one recorded (`conflict`). A re-provision that names none keeps the record.
 */
export function provisionedScopeType(
  plan: ScopeTypePlan,
  requested: string | undefined,
  recorded: string | null | undefined,
  scopeId: string,
): string {
  if (requested !== undefined) {
    const known = plan.declared ? plan.types.has(requested) : requested === HOME_SCOPE_TYPE;
    if (!known) {
      const names = plan.declared ? [...plan.types.keys()].sort() : [HOME_SCOPE_TYPE];
      throw substratError(
        'validation_failed',
        `scope type '${requested}' is not declared here (declared: ${names.join(', ')})`,
      );
    }
  }
  if (recorded === undefined) return requested ?? HOME_SCOPE_TYPE;
  const current = recorded ?? HOME_SCOPE_TYPE;
  if (requested !== undefined && requested !== current) {
    throw substratError(
      'conflict',
      `scope ${scopeId} is a '${current}' scope, and a scope's type is fixed when it is provisioned: it cannot become '${requested}'`,
    );
  }
  return current;
}

/**
 * The refusal for an operation a scope's type does not run. `not_found`, the code an unknown
 * operation answers with, because on this scope it is one: the scope carries none of that
 * module's tables.
 */
export function operationNotInScopeType(operation: string, type: string) {
  return substratError('not_found', `unknown operation: ${operation} (a '${type}' scope does not run the module that declares it)`);
}

/**
 * Why `roleKey` may not be seated at a scope of `type` (#2993 part 3), or null. A role the vertical's
 * types name exists only on the types that name it: seating a clinic's role on a record scope would
 * grant keys of modules that scope does not run. Admitted: every role on a host with no declared
 * types, and a role no type names (one the tenant defined for itself), which is left to the door's
 * own rules, as a key a host knows nothing about is.
 */
export function scopeTypeRoleRefusal(plan: ScopeTypePlan, type: string, roleKey: string): string | null {
  if (!plan.declared || !plan.typedRoles.has(roleKey)) return null;
  if (plan.roles.get(type)?.has(roleKey)) return null;
  return `role '${roleKey}' does not exist on a '${type}' scope: the app declares it on other scope types only`;
}

/**
 * The `reason` a `forbidden` refusal carries when it is `scopeTypeRoleRefusal`'s (#4137). Nothing a
 * retry changes can lift it: a scope's type is fixed at its first provision, and the roles each type
 * holds are the version's declaration. So a platform that reconciles a scope ends the attempt on it
 * at once, rather than retrying it as a blip until its ceiling, and says which seat was asked for.
 */
export const ROLE_NOT_ON_SCOPE_TYPE = 'role_not_on_scope_type';

/** `scopeTypeRoleRefusal`'s answer as the `forbidden` throw a seat door raises, said as itself (#4137). */
export function roleNotOnScopeType(refusal: string) {
  return substratError('forbidden', refusal, { reason: ROLE_NOT_ON_SCOPE_TYPE });
}

/**
 * The role a scope of `type` seats its owner in (#3962): the type's declared `ownerRole`, or `fallback`,
 * the app's one owner role (`ownerRoleKey`), when the type names none or the host declares no types.
 * Provisioning and the owner hand-over both ask it, so the two seat the same role.
 */
export function ownerRoleOfScopeType(plan: ScopeTypePlan, type: string, fallback: string): string {
  return (plan.declared ? plan.ownerRoles.get(type) : undefined) ?? fallback;
}

// -- child scopes (#2995, K-64) ----------------------------------------------------------------

/** What a host reads off its directory about the scope a child is to be provisioned under. */
export interface ParentScopeFacts {
  readonly tenantId: string;
  readonly status: string;
  readonly vertical: string | null;
  /** The parent's recorded type, `home` for a row from before types. */
  readonly type: string;
  /** The parent's own parent, `null` when it has none. */
  readonly parentScopeId: string | null;
  /** The scope it was copied from, `null` when it is no copy. */
  readonly forkedFrom: string | null;
}

/**
 * Why a scope of `childType` may not be provisioned as a child of `parent` (#2995), or null. Read
 * before the provision writes anything, by both hosts.
 *
 * - An unknown parent, and a parent of another tenant, are both `not_found`: a tenant learns nothing
 *   about another's scopes from the refusal (K-3).
 * - A child runs its parent's app (`validation_failed` otherwise).
 * - The parent is `active` and no copy (`conflict`): a copy holds no children, so deleting one never
 *   has to find any, and nothing is provisioned under a scope on its way out.
 * - One level (`validation_failed`): a parent that is itself a child holds none.
 * - The child's type is one the parent's type declares as a child (`validation_failed`). On a host
 *   that declares no types there is only `home`, which holds none.
 */
export function childScopeRefusal(
  plan: ScopeTypePlan,
  parentScopeId: string,
  parent: ParentScopeFacts | undefined,
  child: { readonly tenantId: string; readonly vertical: string | null; readonly type: string },
): SubstratError | null {
  if (!parent || parent.tenantId !== child.tenantId) {
    return substratError('not_found', `unknown parent scope for tenant: (${child.tenantId}, ${parentScopeId})`);
  }
  if (parent.vertical !== child.vertical) {
    return substratError(
      'validation_failed',
      `a child runs its parent's app: scope ${parentScopeId} runs '${parent.vertical ?? 'none'}', not '${child.vertical ?? 'none'}'`,
    );
  }
  if (parent.status !== 'active') {
    return substratError('conflict', `scope ${parentScopeId} is ${parent.status}: a child is provisioned under an active scope only`);
  }
  if (parent.forkedFrom !== null) {
    return substratError('conflict', `scope ${parentScopeId} is a copy, and a copy holds no children`);
  }
  if (parent.parentScopeId !== null) {
    return substratError('validation_failed', childAsParentRefusal(parentScopeId));
  }
  const allowed = plan.declared ? plan.children.get(parent.type) : undefined;
  if (!allowed?.has(child.type)) {
    return substratError('validation_failed', childTypeRefusal(parent.type, child.type, allowed ?? []));
  }
  return null;
}

/**
 * The parent a provision gives a scope, and the rule that keeps it (#2995): the link is written when
 * the scope is first provisioned and never moves. `recorded` is the directory's value for an existing
 * scope (`null`: no parent), or `undefined` for a new one. A re-provision restating the link, or
 * naming none, keeps it; one naming another parent, or a parent for a scope that has none, is refused.
 */
export function provisionedParent(requested: string | undefined, recorded: string | null | undefined, scopeId: string): string | null {
  if (recorded === undefined) return requested ?? null;
  if (requested !== undefined && requested !== recorded) {
    throw substratError(
      'conflict',
      recorded === null
        ? `scope ${scopeId} has no parent, and a parent link is written only when a child is provisioned`
        : `scope ${scopeId} is a child of ${recorded}, and a scope's parent is fixed when it is provisioned`,
    );
  }
  return recorded;
}

/**
 * Why a NEW scope of `type` may not be provisioned with no parent, or null (#2995, the owner's word on
 * #3604's fourth question). A type other than `home` is a child type: its scopes are provisioned under
 * a parent, by `provision-child`, so a lifecycle and a door follow the link. A copy is the exception,
 * since a copy carries no link (`forkedFrom` set): it is a parentless scope of its source's type, as
 * #2993 left it. An existing scope is never judged by this, so a row from before it re-provisions.
 */
export function parentlessScopeRefusal(type: string, parentScopeId: string | null, forkedFrom: string | null, scopeId: string): SubstratError | null {
  if (type === HOME_SCOPE_TYPE || parentScopeId !== null || forkedFrom !== null) return null;
  return substratError(
    'validation_failed',
    `scope ${scopeId} would be a '${type}' scope with no parent: a scope of a type other than '${HOME_SCOPE_TYPE}' is provisioned as a child, through provision-child`,
  );
}

/** Whether a scope of `type` admits `access`. On a host with no declared types every scope is `home`, reached directly. */
export function scopeTypeAccepts(plan: ScopeTypePlan, type: string, access: ScopeAccess): boolean {
  if (!plan.declared) return access === 'direct';
  return plan.accepts.get(type)?.has(access) ?? false;
}

/**
 * Why a direct request (the person's own door, routed to the scope) may not reach this scope, or
 * null (#2995). Only a scope WITH a parent is judged: a child whose type accepts `parent` only is
 * reached through its parent. A typed scope with no parent (provisioned by staff, or a copy, which
 * carries no link) is left as #2993 left it.
 */
export function directAccessRefusal(plan: ScopeTypePlan, type: string, parentScopeId: string | null, scopeId: string): SubstratError | null {
  if (parentScopeId === null || scopeTypeAccepts(plan, type, 'direct')) return null;
  return substratError('forbidden', `scope ${scopeId} is a '${type}' scope, reached through its parent only`);
}

/**
 * Why a call from `callerScopeId` through the child door may not reach `child`, or null (#2995).
 * Reach follows the link: the calling scope is the child's own parent, in the same tenant. Any other
 * scope, a sibling included, is answered `not_found`, as an unknown scope is. Then the child's type
 * admits the caller (`forbidden` otherwise): `parent` for a call acting for a person, `app` for one
 * the app makes as itself (K-64, off unless the type declares it). Then the parent is `active`
 * (`conflict`): host code of a suspended or archived parent calls nothing.
 */
export function childDoorRefusal(
  plan: ScopeTypePlan,
  tenantId: string,
  callerScopeId: string,
  childScopeId: string,
  child: { readonly tenantId: string; readonly type: string; readonly parentScopeId: string | null } | undefined,
  parent: { readonly tenantId: string; readonly status: string } | undefined,
  access: 'parent' | 'app' = 'parent',
): SubstratError | null {
  if (!child || child.tenantId !== tenantId || child.parentScopeId !== callerScopeId || !parent || parent.tenantId !== tenantId) {
    return substratError('not_found', `scope ${childScopeId} is no child of scope ${callerScopeId} in tenant ${tenantId}`);
  }
  if (!scopeTypeAccepts(plan, child.type, access)) {
    return substratError(
      'forbidden',
      access === 'app'
        ? `scope ${childScopeId} is a '${child.type}' scope, which does not accept the app calling as itself: its type does not declare accepts 'app'`
        : `scope ${childScopeId} is a '${child.type}' scope, which does not accept calls through its parent`,
    );
  }
  if (parent.status !== 'active') {
    return substratError('conflict', `scope ${callerScopeId} is ${parent.status}, so it calls none of its children`);
  }
  return null;
}

/** The actor a child door acts as (#2995, K-64): a person, or the app as one of its modules. */
export type ChildDoorActor =
  | { readonly kind: 'person'; readonly principal: PrincipalId }
  | { readonly kind: 'app'; readonly moduleId: ModuleId };

/**
 * The actor `getChildScope` is asked to act as, checked before anything is read (#2995, K-64): a
 * person, or the app as one of its modules. The app is no person, so a person's delegation or verified
 * address handed beside it is refused rather than dropped.
 */
export function childCallerActor(
  caller: { readonly actor?: unknown } | undefined,
  options?: { readonly delegation?: unknown; readonly verifiedEmail?: unknown },
): ChildDoorActor {
  const actor = caller?.actor as Partial<{ kind: string; principal: string; moduleId: string }> | undefined;
  if (actor?.kind === 'person' && typeof actor.principal === 'string' && actor.principal !== '') {
    return { kind: 'person', principal: actor.principal as PrincipalId };
  }
  if (actor?.kind === 'app' && typeof actor.moduleId === 'string' && actor.moduleId !== '') {
    if (options?.delegation !== undefined || (options?.verifiedEmail ?? null) !== null) {
      throw substratError('validation_failed', "a call into a child as the app acts for no person: it takes no delegation and no person's address");
    }
    return { kind: 'app', moduleId: actor.moduleId as ModuleId };
  }
  throw substratError('validation_failed', 'a call into a child acts for a person, or as the app through one of its modules (#2995)');
}

/**
 * The actor `getChildScopeStore` is asked to act as (#2995, K-64): a person, or the app itself through
 * one of its modules, as for `getChildScope`. The app's call spends a proof its module's system door
 * minted in the child, and is refused where the child's type does not accept `app`. It carries no
 * person's token: a store call as the app is made as the app.
 */
export function childStoreCallerActor(
  caller: { readonly actor?: unknown } | undefined,
  options?: { readonly onBehalf?: unknown },
): ChildDoorActor {
  const actor = childCallerActor(caller);
  if (actor.kind === 'app' && options?.onBehalf !== undefined) {
    throw substratError('validation_failed', "a store call into a child as the app acts for no person: it takes no person's token");
  }
  return actor;
}
