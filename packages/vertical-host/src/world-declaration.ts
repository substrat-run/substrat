/**
 * The world module as data (25d A, scope-facets.md §9).
 *
 * An app's world module (`substrat.entry.world`, its `WORLD`) is its sample cast, which is data, and an
 * optional `build`, which is code: it makes the records the cast starts with, through the operations it
 * invokes as each persona and the one grant an operation cannot make. Every other app module an entry
 * whose scopes and routes all run as facets used to import is held as data already, so the world was
 * the last of the app's code the script evaluated.
 *
 * So such an entry imports no world module: the CLI reads it once, when the entry is rendered, with
 * `worldDeclarationOf`, and the entry holds the cast as JSON and whether there is a `build`. The routes
 * facet imports the module and runs `build` there (`routesWorldBuild` on the script's side,
 * `routesFacetHooks`' `worldBuild` on the facet's), over a target that invokes as a seated persona and
 * grants a declared shape between two of them, and nothing else.
 */
import type { WorldPersona } from '@substrat-run/kernel';
import { walk } from './door-declaration.js';

/** What marks a value as a world declaration, rather than a world module's `WORLD`. */
export const WORLD_DECLARATION_KIND = 'substrat.world-declaration';

/** The one version this copy reads and writes. A later one is refused, never read in part. */
export const WORLD_DECLARATION_VERSION = 1;

/** A world module's `WORLD`, as JSON. */
export interface WorldDeclaration {
  readonly kind: typeof WORLD_DECLARATION_KIND;
  readonly version: typeof WORLD_DECLARATION_VERSION;
  /** The cast, as written. */
  readonly personas: readonly WorldPersona[];
  /** Whether the module has a `build`, which the routes facet runs. */
  readonly build: boolean;
}

/** The world an entry holding the declaration hands its door: the cast, and whether the facet builds. */
export interface DeclaredWorld {
  readonly personas: readonly WorldPersona[];
  readonly build: boolean;
}

const PERSONA_TEXT = ['sub', 'name', 'email'] as const;
const PERSONA_OPTIONAL_TEXT = ['role', 'note'] as const;
const PERSONA_FLAGS = ['elsewhere', 'invited'] as const;
const PERSONA_KEYS: ReadonlySet<string> = new Set([...PERSONA_TEXT, ...PERSONA_OPTIONAL_TEXT, ...PERSONA_FLAGS]);

/** One persona, held to the fields `WorldPersona` has: anything else is a value nothing reads, or code. */
function persona(value: unknown, at: string, why: string): WorldPersona {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${why}: ${at} is not a persona`);
  const p = value as Record<string, unknown>;
  for (const key of Object.keys(p)) {
    if (p[key] === undefined) continue;
    if (!PERSONA_KEYS.has(key)) throw new Error(`${why}: ${at}.${key} is no field a persona has`);
  }
  for (const key of PERSONA_TEXT) if (typeof p[key] !== 'string') throw new Error(`${why}: ${at}.${key} is not text`);
  for (const key of PERSONA_OPTIONAL_TEXT) if (p[key] !== undefined && typeof p[key] !== 'string') throw new Error(`${why}: ${at}.${key} is not text`);
  for (const key of PERSONA_FLAGS) if (p[key] !== undefined && typeof p[key] !== 'boolean') throw new Error(`${why}: ${at}.${key} is not a flag`);
  return p as unknown as WorldPersona;
}

function personasOf(value: unknown, why: string): WorldPersona[] {
  if (!Array.isArray(value)) throw new Error(`${why}: WORLD.personas is not a list`);
  const tree = walk(value, 'WORLD.personas', (leaf, at) => {
    if (typeof leaf === 'function') throw new Error(`${why}: ${at} is code, and a persona is data`);
    return leaf;
  }, new Set(), why) as unknown[];
  const out = tree.map((p, i) => persona(p, `WORLD.personas[${i}]`, why));
  const subs = new Set<string>();
  for (const p of out) {
    if (subs.has(p.sub)) throw new Error(`${why}: WORLD.personas names '${p.sub}' twice`);
    subs.add(p.sub);
  }
  return out;
}

/**
 * A world module's `WORLD` as JSON: its cast as written and whether it has a `build`. Refuses any other
 * field and any code but `build`, naming where it is: the routes facet runs `build` and nothing else of
 * the module.
 */
export function worldDeclarationOf(world: unknown): WorldDeclaration {
  const why = 'worldDeclarationOf';
  if (world === null || typeof world !== 'object' || Array.isArray(world)) throw new Error(`${why}: WORLD is not a world (personas, and an optional build)`);
  const w = world as Record<string, unknown>;
  for (const key of Object.keys(w)) {
    if (key !== 'personas' && key !== 'build' && w[key] !== undefined) throw new Error(`${why}: WORLD.${key} is no part of a world; it holds personas and an optional build`);
  }
  if (w.build !== undefined && typeof w.build !== 'function') throw new Error(`${why}: WORLD.build is not a function`);
  return {
    kind: WORLD_DECLARATION_KIND,
    version: WORLD_DECLARATION_VERSION,
    personas: personasOf(w.personas, why),
    build: typeof w.build === 'function',
  };
}

/** The world from a `worldDeclarationOf`. Throws on anything else or a later version. */
export function readWorldDeclaration(value: unknown): DeclaredWorld {
  const why = 'readWorldDeclaration: not a world declaration this copy reads';
  if (value === null || typeof value !== 'object') throw new Error(`${why}: ${value === null ? 'null' : typeof value}`);
  const decl = value as Partial<WorldDeclaration>;
  if (decl.kind !== WORLD_DECLARATION_KIND) throw new Error(`${why}: kind ${JSON.stringify(decl.kind)}`);
  if (decl.version !== WORLD_DECLARATION_VERSION) throw new Error(`${why}: version ${JSON.stringify(decl.version)}`);
  if (typeof decl.build !== 'boolean') throw new Error(`${why}: build is not a flag`);
  return { personas: personasOf(decl.personas, why), build: decl.build };
}
