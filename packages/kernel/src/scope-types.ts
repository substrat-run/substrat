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
import { HOME_SCOPE_TYPE, SCOPE_TYPE_NAME, substratError } from '@substrat-run/contracts';

export { HOME_SCOPE_TYPE };

/** A scope type as a host reads it off its `permissions`: a name, the modules it runs and its roles. */
export interface HostScopeTypeDeclaration {
  readonly name: string;
  readonly modules: readonly string[];
  /** The vertical's roles that exist on a scope of this type (#2993 part 3). Absent: none. */
  readonly roles?: readonly string[];
}

/**
 * The `_substrat_meta` key a Durable Object records its scope's type under (#2993 part 3), as it
 * records its tenant: written once at provision, read at wake. Absent is `home`, which every scope
 * from before scope types is. It describes this store, never the data, so no dump carries it
 * (`STORE_LOCAL_META_KEYS`): a copy's type is the one its own provision fixed.
 */
export const SCOPE_TYPE_META_KEY = 'scope_type';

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
    };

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
  }
  if (!types.has(HOME_SCOPE_TYPE)) {
    throw new Error(`no scope type is named '${HOME_SCOPE_TYPE}': it is the type an install provisions, and every vertical has one`);
  }
  return { declared: true, types, roles, typedRoles };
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
  return `role '${roleKey}' does not exist on a '${type}' scope: the vertical declares it on other scope types only`;
}
