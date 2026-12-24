/**
 * From `substrat.client` and the modules it names to a rendered browser client (#4361).
 *
 * `renderClient` turns entities and operations into TypeScript. What stands before it is finding
 * them: reading the declaration, picking each named export out of the modules, and refusing a name
 * two modules disagree about. Two callers need that, `tools/client-emit.mts` in this repository and
 * `substrat client` in the CLI, and the CLI calls the copy the app pins, so it is written once here.
 *
 * Pure, like the renderer: no filesystem, no import. A caller loads the modules its own way and
 * hands over their exports. Everything the author must fix is a `ClientEmitError`.
 */
import { ClientEmitError, renderClient, type ClientConfig } from './emit-client.js';

/** One module of the model, loaded by the caller. `label` is how `substrat.client.model` names it. */
export interface ClientModule {
  readonly label: string;
  readonly exports: Readonly<Record<string, unknown>>;
}

export interface RenderedClient {
  readonly content: string;
  /** How many operations the client has a method for. */
  readonly operations: number;
}

const list = (v: string | readonly string[] | undefined): readonly string[] =>
  v === undefined ? [] : typeof v === 'string' ? [v] : v;

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isTextOrTexts = (v: unknown): boolean => isText(v) || (Array.isArray(v) && v.length > 0 && v.every(isText));
/** It becomes part of a type's name in the file, so a name TypeScript would not take is refused here. */
const isTypeName = (v: unknown): boolean => isText(v) && /^[A-Za-z_$][\w$]*$/.test(v);
const isTextMap = (v: unknown): v is Record<string, string> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every(isText);

/** What each field of a declaration may hold. package.json is typed by nobody else. */
const FIELDS: readonly (readonly [field: keyof ClientConfig, ok: (v: unknown) => boolean, says: string])[] = [
  ['model', isTextOrTexts, 'a string or a list of them'],
  ['operations', isTextOrTexts, 'a string or a list of them'],
  ['out', isText, 'a string'],
  ['name', isTypeName, 'one name TypeScript can use in a type'],
  // `entities` is optional: a declared route set (#2170) stores nothing of its own to name.
  ['entities', isTextOrTexts, 'a string or a list of them'],
  ['schemas', (v) => isTextMap(v) && Object.keys(v).every(isTypeName), 'type names, each with the export that holds its schema'],
  ['types', isTextMap, 'paths, each with a type'],
  ['authRoutes', isTextOrTexts, 'a string or a list of them'],
  [
    'session',
    (v) => v === true || (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 1 && (v as { unbound?: unknown }).unbound === true),
    'true, { "unbound": true }, or absent',
  ],
];
const REQUIRED: ReadonlySet<string> = new Set(['model', 'operations', 'out', 'name']);

/** Whether a `substrat.client.model` entry is a file of the app, rather than a package specifier. */
export const isModelFile = (entry: string): boolean =>
  entry.startsWith('.') || entry.startsWith('/') || /\.[mc]?tsx?$/.test(entry);

/** The modules a declaration names, in order. */
export const clientModels = (config: ClientConfig): readonly string[] => list(config.model);

/**
 * `substrat.client` as a list of validated declarations. A list in package.json is one client per
 * base URL the app serves; the dashboard has two. `app` names the app in a refusal.
 */
export function clientConfigs(app: string, declared: unknown): ClientConfig[] {
  const fail = (message: string): never => {
    throw new ClientEmitError(`${app}: ${message}`);
  };
  const configs: readonly unknown[] = Array.isArray(declared) ? declared : [declared];
  if (configs.length === 0) fail('substrat.client is an empty list');
  const outs = new Set<string>();
  for (const config of configs) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) fail('substrat.client is an object, or a list of them');
    const given = config as Record<string, unknown>;
    for (const [field, ok, says] of FIELDS) {
      const value = given[field];
      if (value === undefined && !REQUIRED.has(field)) continue;
      if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) fail(`substrat.client is missing \`${field}\``);
      if (!ok(value)) fail(`substrat.client.${field} is ${JSON.stringify(value)}; it has to be ${says}`);
    }
    const { out } = config as ClientConfig;
    // The file is written where it says, so it has to stay inside the app; and the suffix is what
    // tells a reviewer nobody wrote it by hand. One spelling per file, or two entries could name the
    // same one and the second would overwrite the first.
    if (!/^[A-Za-z0-9_][A-Za-z0-9_./-]*\.generated\.ts$/.test(out) || out.split('/').some((part) => ['', '.', '..'].includes(part))) {
      fail(`substrat.client.out is ${out}; name a *.generated.ts file inside the app, as a plain path`);
    }
    // Two names that differ only in case are one file on many a developer's disk.
    if (outs.has(out.toLowerCase())) fail(`two substrat.client entries write ${out}`);
    outs.add(out.toLowerCase());
  }
  return configs as ClientConfig[];
}

/** Render one declared client from the modules `config.model` names, in that order. */
export function renderClientFrom(app: string, config: ClientConfig, modules: readonly ClientModule[]): RenderedClient {
  const fail = (message: string): never => {
    throw new ClientEmitError(`${app}: ${message}`);
  };
  const source = modules.map((m) => m.label).join(' + ');

  /**
   * One configured export, found across the modules.
   *
   * Deliberately NOT a merged namespace. Five modules share plenty of incidental names — a
   * vertical and engine-protocol can both export an `instantiateProtocolInput`, and they are
   * genuinely different objects. A merge would have to pick a winner for a name nobody asked
   * about. So only the names the config actually NAMES are resolved, and only those are refused
   * when ambiguous, which is where an ambiguity would change the output.
   */
  const named = (name: string): unknown => {
    const hits = modules.filter((m) => name in m.exports);
    const first = hits[0];
    if (!first) return undefined;
    const conflicting = hits.slice(1).filter((m) => m.exports[name] !== first.exports[name]);
    if (conflicting.length) {
      fail(
        `'${name}' is exported by ${[first, ...conflicting].map((m) => m.label).join(' and ')}, with different values.\n` +
          `  Remedy: import it from one place, or rename one — a generated client must not\n` +
          `  depend on which module was read last.`,
      );
    }
    return first.exports[name];
  };
  const bag = (name: string): Record<string, unknown> => {
    const value = named(name);
    if (!value || typeof value !== 'object') fail(`${source} exports no \`${name}\``);
    return value as Record<string, unknown>;
  };

  const entities: Record<string, unknown> = {};
  for (const bagName of list(config.entities)) {
    for (const [name, def] of Object.entries(bag(bagName))) {
      if (entities[name] !== undefined && entities[name] !== def) {
        fail(
          `entity '${name}' is declared by two bags in substrat.client.entities.\n` +
            `  Remedy: name it once — an interface generated from whichever was read last is\n` +
            `  not a type anyone can rely on.`,
        );
      }
      entities[name] = def;
    }
  }

  // Merged in declaration order: the first bag is the vertical's own, whose prefix the method names
  // drop. A name claimed twice is refused rather than resolved, since two bags disagreeing about one
  // operation is a fact about the model.
  const operations: Record<string, unknown> = {};
  const from = new Map<string, string>();
  for (const bagName of list(config.operations)) {
    for (const [operation, op] of Object.entries(bag(bagName))) {
      const claimed = from.get(operation);
      if (claimed) {
        fail(
          `'${operation}' appears in both \`${claimed}\` and \`${bagName}\`.\n` +
            `  Remedy: bind it in one of them — two bindings for one operation is a route\n` +
            `  table that depends on which bag was read last.`,
        );
      }
      from.set(operation, bagName);
      operations[operation] = op;
    }
  }

  const extras: Record<string, unknown> = {};
  for (const exportName of Object.values(config.schemas ?? {})) extras[exportName] = named(exportName);

  // Declared auth routes (#4651), each what `defineAuthRoutes` made: read by its mark rather than
  // imported, so this stays free of a runtime dependency on contracts.
  const authRoutes: Record<string, unknown> = {};
  for (const bagName of list(config.authRoutes)) {
    for (const [name, route] of Object.entries(bag(bagName))) {
      if ((route as { kind?: unknown } | null)?.kind !== 'substrat.auth-route') {
        fail(`${bagName}.${name} is not a route defineAuthRoutes declared.\n  Remedy: declare it with defineAuthRoutes from @substrat-run/contracts.`);
      }
      if (authRoutes[name] !== undefined) fail(`auth route '${name}' is declared by two bags in substrat.client.authRoutes`);
      authRoutes[name] = route;
    }
  }

  return {
    content: renderClient(app, config, source, entities, operations, extras, authRoutes),
    operations: Object.values(operations).filter((op) => (op as { http?: unknown } | null)?.http).length,
  };
}
