/**
 * The door module as data (25d A, scope-facets.md §9).
 *
 * An app's door module (`substrat.entry.door`, its `DOOR`) is mostly data: which roles an invite may
 * name, whether the tenant holds several sites, the members section's roles. Its code is the five hooks
 * (`me`, `inviteLinks.admits`, `ownerClaim.onClaimed`, `invites.send` and `cancel`), and an entry whose
 * routes run in their facet already runs those there (`bridgedDoorOptions`), refusing any other function.
 *
 * So an entry whose scopes and routes all run as facets need not import the module at all: the CLI reads
 * it once, when the entry is rendered, with `doorDeclarationOf`, which writes a marker where each hook
 * stands, and the entry holds the JSON. `readDoorDeclaration` hands it back for `bridgedDoorOptions`,
 * which puts the facet's bridge where each marker is. The routes facet still imports the module, and
 * runs the hooks from it.
 */

/** What marks a value as a door declaration, rather than a door module's options. */
export const DOOR_DECLARATION_KIND = 'substrat.door-declaration';

/** The one version this copy reads and writes. A later one is refused, never read in part. */
export const DOOR_DECLARATION_VERSION = 1;

/** What stands where a hook stood: the routes facet runs it, and `bridgedDoorOptions` puts its bridge here. */
export const ROUTES_FACET_HOOK = 'substrat:routes-facet-hook';

/** Where a door module may hold code: the hooks `bridgedDoorOptions` runs in the routes facet. */
const HOOK_PATHS: ReadonlySet<string> = new Set([
  'DOOR.me',
  'DOOR.inviteLinks.admits',
  'DOOR.ownerClaim.onClaimed',
  'DOOR.invites.send',
  'DOOR.invites.cancel',
]);

/** A door module's options, as JSON. */
export interface DoorDeclaration {
  readonly kind: typeof DOOR_DECLARATION_KIND;
  readonly version: typeof DOOR_DECLARATION_VERSION;
  /** The options, each hook a `ROUTES_FACET_HOOK`. */
  readonly door: Readonly<Record<string, unknown>>;
}

function isPlain(value: object): boolean {
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Walk `value` (also `world-declaration.ts`'s), handing each leaf to `leaf` with its path, and refuse what JSON would not carry as it is:
 * a non-plain object (a `Date`, a `Map`, a class instance), a cycle, a bigint or a symbol.
 */
export function walk(value: unknown, at: string, leaf: (value: unknown, at: string) => unknown, seen: Set<object>, why: string): unknown {
  if (typeof value === 'bigint' || typeof value === 'symbol') throw new Error(`${why}: ${at} is a ${typeof value}, which JSON does not carry`);
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(`${why}: ${at} is ${value}, which JSON does not carry`);
  if (value === null || typeof value !== 'object') return leaf(value, at);
  if (seen.has(value)) throw new Error(`${why}: ${at} is reached twice; a declaration is a tree`);
  if (!isPlain(value)) throw new Error(`${why}: ${at} is a ${value.constructor?.name ?? 'object'}, which JSON does not carry as it is`);
  seen.add(value);
  if (Array.isArray(value)) {
    const out = value.map((inner, i) => walk(inner, `${at}[${i}]`, leaf, seen, why));
    seen.delete(value);
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (inner === undefined) continue;
    out[key] = walk(inner, `${at}.${key}`, leaf, seen, why);
  }
  seen.delete(value);
  return out;
}

/**
 * A door module's `DOOR` as JSON: each hook a marker, everything else as written. Refuses any other
 * function, naming where it is, as `bridgedDoorOptions` does: the routes facet runs the hooks and nothing
 * else of the module, so nothing else may be code.
 */
export function doorDeclarationOf(door: object): DoorDeclaration {
  const why = 'doorDeclarationOf';
  if (door === null || typeof door !== 'object' || Array.isArray(door)) throw new Error(`${why}: DOOR is not an object of the door's options`);
  const data = walk(door, 'DOOR', (value, at) => {
    if (typeof value !== 'function') return value;
    if (HOOK_PATHS.has(at)) return ROUTES_FACET_HOOK;
    throw new Error(
      `${why}: the door module's ${at} is code the door would run in the script; an app whose routes run in their facet ` +
        'hands the door data and its hooks (me, inviteLinks.admits, ownerClaim.onClaimed, invites.send and cancel) only',
    );
  }, new Set(), why) as Record<string, unknown>;
  return { kind: DOOR_DECLARATION_KIND, version: DOOR_DECLARATION_VERSION, door: data };
}

/**
 * The door's options from a `doorDeclarationOf`, for `bridgedDoorOptions`, which puts the routes facet's
 * bridge where each hook stood. Throws on anything else, a later version, or a marker where no hook goes:
 * left there, it would be a string where the door calls a function.
 */
export function readDoorDeclaration<D extends object = Record<string, unknown>>(value: unknown): D {
  const why = 'readDoorDeclaration: not a door declaration this copy reads';
  if (value === null || typeof value !== 'object') throw new Error(`${why}: ${value === null ? 'null' : typeof value}`);
  const decl = value as Partial<DoorDeclaration>;
  if (decl.kind !== DOOR_DECLARATION_KIND) throw new Error(`${why}: kind ${JSON.stringify(decl.kind)}`);
  if (decl.version !== DOOR_DECLARATION_VERSION) throw new Error(`${why}: version ${JSON.stringify(decl.version)}`);
  const door = decl.door;
  if (door === null || typeof door !== 'object' || Array.isArray(door)) throw new Error(`${why}: door is not an object`);
  return walk(door, 'DOOR', (leaf, at) => {
    if (typeof leaf === 'function') throw new Error(`${why}: ${at} is a function, and a declaration holds data`);
    if (leaf === ROUTES_FACET_HOOK && !HOOK_PATHS.has(at)) throw new Error(`${why}: ${at} marks a hook, and no hook goes there`);
    return leaf;
  }, new Set(), why) as D;
}
