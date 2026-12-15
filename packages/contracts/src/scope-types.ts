/**
 * Scope types (#2993, K-64): a vertical declares the kinds of scope it has, each with its own
 * modules, roles and stores, and which kinds may be children of which.
 *
 * A vertical that declares none has exactly one type, {@link HOME_SCOPE_TYPE}, holding every module,
 * role and store it declares. That is what every vertical runs today, and {@link scopeTypesOf}
 * resolves it, so a reader handles one shape whether or not the vertical declared types.
 *
 * The declaration lives on the vertical's declared permission surface (`definePermissions`), beside
 * the modules and roles it partitions, so it is read by the same readers: `lint:permissions`,
 * `substrat push` and the hosts. A type names modules, roles and stores the vertical already
 * declares, by id. It adds no module, key or role of its own.
 *
 * This file is the declaration, its rules, and (#2993 part 4) the checkpoints made per type: the
 * permission diff by type, the types a migration runs on, and the promote rule that keeps a type
 * some scope holds. Which type a scope has and the modules a host runs on it are the kernel's
 * (`scope-types.ts` there); the `provision-child` intent that writes a parent link is
 * `platform-request.ts` (#2995). Store proofs (#2996) are not here.
 */

/**
 * The type every vertical has (D-75's home scope): what an install provisions, and the one type of
 * a vertical that declares none. It has no parent, so no type may name it as a child.
 */
export const HOME_SCOPE_TYPE = 'home';

/** A type's name: a lowercase slug, short enough to sit in a directory column and a log line. */
export const SCOPE_TYPE_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** A scope-store binding, as `runtimeNeeds.scopeStores[].binding` spells it. */
const STORE_BINDING = /^[A-Z][A-Z0-9_]*$/;

/**
 * How a request may reach a scope of a type.
 * - `direct`: routed to the scope itself, as every scope is reached today.
 * - `parent`: through its parent's door (#2995): host code of the parent's app calls into the child,
 *   between two transactions, as the person it acts for. A scope with a parent whose type does not
 *   accept `direct` refuses every direct request.
 * - `app`: through its parent's door, as the app itself rather than a person (K-64, the owner's
 *   decision of 2026-12-08 on #2995): host code of the parent acts in the child through a module's
 *   system door, and every check is that module's own `system:` grants in the child. Off unless
 *   declared, so no default includes it.
 */
export type ScopeTypeAccess = 'direct' | 'parent' | 'app';

/** Every {@link ScopeTypeAccess}, in the order a reader lists them. */
export const SCOPE_TYPE_ACCESSES: readonly ScopeTypeAccess[] = ['direct', 'parent', 'app'];

/** One scope type, as a vertical writes it. */
export interface ScopeTypeDeclaration {
  /** The type's name, {@link SCOPE_TYPE_NAME}. One of them is {@link HOME_SCOPE_TYPE}. */
  readonly name: string;
  /** The ids of the modules a scope of this type runs: their tables, operations and keys. */
  readonly modules: readonly string[];
  /** The keys of the vertical's roles that exist on a scope of this type. Default: none. */
  readonly roles?: readonly string[];
  /** The scope-store bindings (`runtimeNeeds.scopeStores`) a scope of this type has. Default: none. */
  readonly stores?: readonly string[];
  /** The types a scope of this type may hold as children. Default: none. */
  readonly children?: readonly string[];
  /**
   * How a request may reach it. Default: `['direct']` for the home type, `['parent']` for any other.
   * The home type has no parent, so it cannot declare `parent`.
   */
  readonly accepts?: readonly ScopeTypeAccess[];
  /**
   * #3962: the role the platform seats a scope's owner in on a scope of this type, at provisioning
   * and at the owner hand-over. One of this type's {@link roles}. Absent: the app's one owner role
   * (`ownerRoleKey`), which a host seats only where this type holds it.
   */
  readonly ownerRole?: string;
}

/** A type as every reader sees it: defaults applied, lists sorted, nothing optional. */
export interface ScopeType {
  readonly name: string;
  readonly modules: readonly string[];
  readonly roles: readonly string[];
  /**
   * The scope-store bindings it has, or `null` for the implicit home type of a vertical that
   * declares no types: that type has whatever stores `runtimeNeeds` declares, as every scope does
   * today, and this surface does not see `runtimeNeeds`.
   */
  readonly stores: readonly string[] | null;
  readonly children: readonly string[];
  readonly accepts: readonly ScopeTypeAccess[];
  /** #3962: the declared owner role, or `null` for the app's one owner role (`ownerRoleKey`). */
  readonly ownerRole: string | null;
  /** True for the one type a vertical that declares none is given. */
  readonly implicit: boolean;
}

/** What the resolver reads: the vertical's modules and roles, and its types if it declares any. */
export interface ScopeTypeSurface {
  readonly modules: readonly { manifest: { id: string; permissions?: readonly { key: string }[] } }[];
  readonly roles: readonly { key: string; permissions: readonly string[] }[];
  readonly scopeTypes?: readonly ScopeTypeDeclaration[];
}

const sorted = (values: readonly string[]): string[] => [...values].sort();

/**
 * The vertical's scope types, resolved: its own declaration with defaults applied, or the one
 * implicit home type when it declares none. Throws on a declaration {@link scopeTypeOffences} finds
 * fault with, so no reader acts on a surface that does not hold together.
 */
export function scopeTypesOf(surface: ScopeTypeSurface): ScopeType[] {
  const declared = surface.scopeTypes;
  if (declared === undefined) {
    return [
      {
        name: HOME_SCOPE_TYPE,
        modules: sorted(surface.modules.map((m) => m.manifest.id)),
        roles: sorted(surface.roles.map((r) => r.key)),
        stores: null,
        children: [],
        accepts: ['direct'],
        ownerRole: null,
        implicit: true,
      },
    ];
  }
  const offences = scopeTypeOffences(surface);
  if (offences.length) throw new Error(scopeTypeMessage(offences));
  return declared
    .map((t) => ({
      name: t.name,
      modules: sorted(t.modules),
      roles: sorted(t.roles ?? []),
      stores: sorted(t.stores ?? []),
      children: sorted(t.children ?? []),
      accepts: sorted(t.accepts ?? (t.name === HOME_SCOPE_TYPE ? ['direct'] : ['parent'])) as ScopeTypeAccess[],
      ownerRole: t.ownerRole ?? null,
      implicit: false,
    }))
    .sort((a, b) => (a.name === HOME_SCOPE_TYPE ? -1 : b.name === HOME_SCOPE_TYPE ? 1 : a.name.localeCompare(b.name)));
}

/** The resolved type of that name, or `undefined` when the vertical has none of that name. */
export function scopeTypeNamed(types: readonly ScopeType[], name: string): ScopeType | undefined {
  return types.find((t) => t.name === name);
}

/**
 * Everything wrong with a vertical's declared scope types, one sentence each; `[]` when it holds
 * together or declares none. The rules:
 *
 * - A declared list is not empty, and it has a {@link HOME_SCOPE_TYPE}: an install provisions one.
 * - Names follow {@link SCOPE_TYPE_NAME} and are unique.
 * - A type's modules, roles and children name what the vertical declares, each once.
 * - Every module and every role is in at least one type. One in none never runs, or is never
 *   seated, while every reader of the surface still counts it.
 * - A role holds only keys the modules of each type it is in declare. A key no module of the scope
 *   declares is a grant to nothing there.
 * - No type names the home type as a child, and the home type does not accept `parent` or `app`: it
 *   has no parent. Every other type is a child of some type, or nothing could ever provision it.
 * - A child type declares no children (#2995): children are one level deep.
 * - A type is reached somehow: `accepts` is not empty, and names `direct`, `parent` or `app` only.
 * - A type's `ownerRole` (#3962) is one of its own roles: the owner is seated in a role the type holds.
 */
export function scopeTypeOffences(surface: ScopeTypeSurface): string[] {
  const declared = surface.scopeTypes;
  if (declared === undefined) return [];
  const out: string[] = [];
  if (declared.length === 0) {
    out.push(
      `scopeTypes is empty. Leave it out for one '${HOME_SCOPE_TYPE}' type holding everything, or declare '${HOME_SCOPE_TYPE}' and the rest`,
    );
    return out;
  }
  const moduleKeys = new Map<string, Set<string>>();
  for (const m of surface.modules) {
    moduleKeys.set(m.manifest.id, new Set((m.manifest.permissions ?? []).map((p) => p.key)));
  }
  const roles = new Map(surface.roles.map((r) => [r.key, r] as const));
  const names = new Set<string>();
  for (const t of declared) {
    if (!SCOPE_TYPE_NAME.test(t.name)) {
      out.push(`scope type '${t.name}': a name is a lowercase slug of at most 32 characters (${SCOPE_TYPE_NAME.source})`);
    }
    if (names.has(t.name)) out.push(`scope type '${t.name}' is declared twice`);
    names.add(t.name);
  }
  if (!names.has(HOME_SCOPE_TYPE)) {
    out.push(`no scope type is named '${HOME_SCOPE_TYPE}': it is the type an install provisions, and every app has one`);
  }

  const inSomeType = { modules: new Set<string>(), roles: new Set<string>() };
  const heldAsChild = new Set<string>();
  for (const t of declared) {
    const where = `scope type '${t.name}'`;
    const twice = (list: readonly string[], what: string) => {
      const seen = new Set<string>();
      for (const v of list) {
        if (seen.has(v)) out.push(`${where} lists ${what} '${v}' twice`);
        seen.add(v);
      }
    };
    twice(t.modules, 'module');
    twice(t.roles ?? [], 'role');
    twice(t.stores ?? [], 'store');
    twice(t.children ?? [], 'child type');

    if (t.modules.length === 0) out.push(`${where} runs no module. A type is its modules, so declare at least one`);
    const keys = new Set<string>();
    for (const id of t.modules) {
      const own = moduleKeys.get(id);
      if (!own) {
        out.push(`${where} names module '${id}', which this app does not declare in modules`);
        continue;
      }
      inSomeType.modules.add(id);
      for (const k of own) keys.add(k);
    }
    for (const key of t.roles ?? []) {
      const role = roles.get(key);
      if (!role) {
        out.push(`${where} names role '${key}', which this app does not declare in roles`);
        continue;
      }
      inSomeType.roles.add(key);
      const foreign = role.permissions.filter((p) => !keys.has(p)).sort();
      if (foreign.length) {
        out.push(
          `${where} holds role '${key}', whose key${foreign.length > 1 ? 's' : ''} ${foreign.map((k) => `'${k}'`).join(', ')} ` +
            `no module of this type declares. A role on a scope holds only keys that scope's modules declare`,
        );
      }
    }
    for (const store of t.stores ?? []) {
      if (!STORE_BINDING.test(store)) {
        out.push(`${where} names store '${store}': a store is named by its binding (${STORE_BINDING.source}), as runtimeNeeds.scopeStores declares it`);
      }
    }
    for (const child of t.children ?? []) {
      if (child === HOME_SCOPE_TYPE) {
        out.push(`${where} names '${HOME_SCOPE_TYPE}' as a child. The home type has no parent`);
      } else if (!declared.some((d) => d.name === child)) {
        out.push(`${where} names child type '${child}', which is not declared`);
      } else {
        heldAsChild.add(child);
      }
    }
    const accepts = t.accepts ?? (t.name === HOME_SCOPE_TYPE ? ['direct'] : ['parent']);
    if (accepts.length === 0) out.push(`${where} accepts nothing, so no request could reach it`);
    for (const a of accepts) {
      if (!SCOPE_TYPE_ACCESSES.includes(a)) out.push(`${where} accepts '${String(a)}': a type accepts 'direct', 'parent', 'app' or several`);
    }
    for (const throughParent of ['parent', 'app'] as const) {
      if (t.name === HOME_SCOPE_TYPE && accepts.includes(throughParent)) {
        out.push(`scope type '${HOME_SCOPE_TYPE}' accepts '${throughParent}', but the home type has no parent`);
      }
    }
    if (t.ownerRole !== undefined && !(t.roles ?? []).includes(t.ownerRole)) {
      out.push(
        `${where} seats its owner in role '${t.ownerRole}', which it does not hold. Name the owner role in the type's roles`,
      );
    }
  }
  for (const t of declared) {
    // #2995: one level. A child's own children would be a parent link two deep, which no host
    // provisions, so a declaration that needs one is refused here rather than at the first intent.
    if (heldAsChild.has(t.name) && (t.children ?? []).length > 0) {
      out.push(
        `scope type '${t.name}' is a child type and declares children of its own. Children are one level deep: ` +
          `name them as children of the type that holds '${t.name}'`,
      );
    }
    if (t.name !== HOME_SCOPE_TYPE && names.has(t.name) && !heldAsChild.has(t.name)) {
      out.push(`scope type '${t.name}' is no type's child, so nothing could provision it. Name it in a parent type's children`);
    }
  }
  for (const m of surface.modules) {
    if (!inSomeType.modules.has(m.manifest.id)) {
      out.push(`module '${m.manifest.id}' is in no scope type, so no scope would run it. Name it in a type's modules, or drop it from modules`);
    }
  }
  for (const r of surface.roles) {
    if (!inSomeType.roles.has(r.key)) {
      out.push(`role '${r.key}' is in no scope type, so no scope would hold it. Name it in a type's roles, or drop it from roles`);
    }
  }
  return out;
}

/** The offences as the one error a load or a lint prints. */
export function scopeTypeMessage(offences: readonly string[]): string {
  return `definePermissions: the declared scope types do not hold together (#2993):\n${offences.map((o) => `  - ${o}`).join('\n')}`;
}

/** A type as the registry carries it (#2993 part 4): every list present and sorted. */
export interface RegistryScopeTypeLike {
  readonly name: string;
  readonly modules: readonly string[];
  readonly roles: readonly string[];
  readonly stores: readonly string[];
  readonly children: readonly string[];
  readonly accepts: readonly string[];
  /** #3962: absent when the type declares none, so a registry from before it reads the same. */
  readonly ownerRole?: string;
}

/**
 * One scope type that changed between two versions (#2993 part 4): the permission diff, made per
 * type. Each list is what the type gained or lost. A version with no declared types has none to
 * diff, so going from none to some lists every type as new, and the reverse every type as gone.
 */
export interface ScopeTypeChange {
  name: string;
  isNew: boolean;
  isGone: boolean;
  addedModules: string[];
  removedModules: string[];
  addedRoles: string[];
  removedRoles: string[];
  addedStores: string[];
  removedStores: string[];
  addedChildren: string[];
  removedChildren: string[];
  addedAccepts: string[];
  removedAccepts: string[];
  /**
   * #3962: the role its owner is seated in, when that moved. `null` on a side is the app's one owner
   * role (`ownerRoleKey`), which the registry does not carry.
   */
  ownerRole?: { from: string | null; to: string | null };
}

const missingFrom = (from: readonly string[] | undefined, to: readonly string[] | undefined): string[] => {
  const had = new Set(from ?? []);
  return (to ?? []).filter((v) => !had.has(v));
};

/** Every declared type that moved going from `from` to `to`, by name. Both absent: `[]`. */
export function scopeTypeChanges(
  from: readonly RegistryScopeTypeLike[] | undefined,
  to: readonly RegistryScopeTypeLike[] | undefined,
): ScopeTypeChange[] {
  const before = new Map((from ?? []).map((t) => [t.name, t]));
  const after = new Map((to ?? []).map((t) => [t.name, t]));
  const out: ScopeTypeChange[] = [];
  for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const b = before.get(name);
    const a = after.get(name);
    const change: ScopeTypeChange = {
      name,
      isNew: !b && !!a,
      isGone: !!b && !a,
      addedModules: missingFrom(b?.modules, a?.modules),
      removedModules: missingFrom(a?.modules, b?.modules),
      addedRoles: missingFrom(b?.roles, a?.roles),
      removedRoles: missingFrom(a?.roles, b?.roles),
      addedStores: missingFrom(b?.stores, a?.stores),
      removedStores: missingFrom(a?.stores, b?.stores),
      addedChildren: missingFrom(b?.children, a?.children),
      removedChildren: missingFrom(a?.children, b?.children),
      addedAccepts: missingFrom(b?.accepts, a?.accepts),
      removedAccepts: missingFrom(a?.accepts, b?.accepts),
    };
    // #3962: a new type names the owner role it declares; a gone one goes with its own.
    const fromOwner = b?.ownerRole ?? null;
    const toOwner = a?.ownerRole ?? null;
    if (a && fromOwner !== toOwner) change.ownerRole = { from: fromOwner, to: toOwner };
    const moved = Object.entries(change).some(
      ([k, v]) => k !== 'name' && (Array.isArray(v) ? v.length > 0 : v === true || (typeof v === 'object' && v !== null)),
    );
    if (moved) out.push(change);
  }
  return out;
}

/** A type change as one sentence, for every reader of the diff to show as written. */
export function scopeTypeNote(c: ScopeTypeChange): string {
  const list = (vs: readonly string[]) => vs.join(', ');
  if (c.isGone) return `scope type '${c.name}' is no longer declared`;
  const parts = [
    ...(c.addedModules.length ? [`runs ${list(c.addedModules)}`] : []),
    ...(c.removedModules.length ? [`no longer runs ${list(c.removedModules)}`] : []),
    ...(c.addedRoles.length ? [`holds role${c.addedRoles.length > 1 ? 's' : ''} ${list(c.addedRoles)}`] : []),
    ...(c.removedRoles.length ? [`no longer holds ${list(c.removedRoles)}`] : []),
    ...(c.addedStores.length ? [`has store${c.addedStores.length > 1 ? 's' : ''} ${list(c.addedStores)}`] : []),
    ...(c.removedStores.length ? [`no longer has ${list(c.removedStores)}`] : []),
    ...(c.addedChildren.length ? [`may hold ${list(c.addedChildren)} as children`] : []),
    ...(c.removedChildren.length ? [`may no longer hold ${list(c.removedChildren)}`] : []),
    ...(c.addedAccepts.length ? [`is reached ${list(c.addedAccepts)}`] : []),
    ...(c.removedAccepts.length ? [`is no longer reached ${list(c.removedAccepts)}`] : []),
    ...(c.ownerRole
      ? [
          `seats its owner in ${c.ownerRole.to ?? "the app's owner role"}` +
            (c.isNew ? '' : ` (was ${c.ownerRole.from ?? "the app's owner role"})`),
        ]
      : []),
  ];
  return `${c.isNew ? 'new scope type' : 'scope type'} '${c.name}': ${parts.join('; ')}`;
}

/**
 * The declared types whose scopes run `moduleId` (#2993 part 4): the migration diff, made per type.
 * `undefined` when the version declares no types, where every scope runs every module.
 */
export function scopeTypesRunning(
  types: readonly Pick<RegistryScopeTypeLike, 'name' | 'modules'>[] | undefined,
  moduleId: string,
): string[] | undefined {
  if (types === undefined) return undefined;
  return types.filter((t) => t.modules.includes(moduleId)).map((t) => t.name);
}

/**
 * The promote check, made per type (#2993 part 4): of the types the vertical's scopes hold
 * (`held`, from the directory), those `to` does not declare. A scope's type is fixed for its life,
 * so a version that drops one would leave its scopes running nothing they were provisioned with.
 * A version with no declared types has the one `home` type.
 */
export function scopeTypesDropped(
  held: readonly string[],
  to: readonly Pick<RegistryScopeTypeLike, 'name'>[] | undefined,
): string[] {
  const declared = new Set(to === undefined ? [HOME_SCOPE_TYPE] : to.map((t) => t.name));
  return [...new Set(held)].filter((t) => !declared.has(t)).sort();
}

/** The refusal for a non-empty {@link scopeTypesDropped}. No acknowledgement passes it. */
export function scopeTypesDroppedRefusal(vertical: string, dropped: readonly string[]): string {
  const names = dropped.map((t) => `'${t}'`).join(', ');
  return (
    `this version of '${vertical}' does not declare scope type${dropped.length > 1 ? 's' : ''} ${names}, which ` +
    `scopes of it hold. A scope's type is fixed when it is provisioned, so they would run none of their modules. ` +
    'Keep the type declared while any scope holds it'
  );
}
