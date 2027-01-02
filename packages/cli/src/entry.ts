/**
 * `substrat entry [dir] [--check]` — a vertical's generated worker entry, emitted where the
 * vertical is (#3525, D-76).
 *
 * In this repository `tools/entry-emit.mts` emits each opted-in vertical's entry and
 * `lint:entry --check` gates it. A vertical built anywhere else had no way to run the same
 * emitter, so this command is that tool's job for one vertical, from the vertical's own
 * directory: read `substrat.entry`, refuse a declaration the modules do not bear out, render,
 * then write the file or, with `--check`, diff it.
 *
 * ## At the model-emit version the vertical pinned
 *
 * The rendering is `renderEntry` from the VERTICAL's own `@substrat-run/model-emit`, imported
 * where the vertical resolves it, the way a push reaches the vertical's own kernel (#1677). The
 * entry is part of the vertical's source and the output is a function of the emitter's version
 * (D-76), so the version that decides it is the one in the vertical's lockfile, not whichever
 * copy came with this CLI. That also keeps the CLI free of a model-emit dependency.
 *
 * The vertical's modules are imported as data through the same bundle-and-import a push uses
 * (`importBundledAsData`), so a `.ts` provision module or model needs no loader of its own.
 *
 * Exit codes follow the repo tool's: 0 = written or clean, 1 = drift (`--check`), 2 = cannot run.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deployedEntryOf, entryWarnings, type ENTRY_KEYS } from '@substrat-run/boundary-lint';
import { foldDependencies, SUPERVISED_SCOPE_CLASS } from '@substrat-run/contracts';
import { CannotRun } from './changeset.js';
import { committedClientSource } from './client.js';
import { assertHandWrittenScopes, HAND_WRITTEN_SCOPES, handWrittenVerdict } from './hand-written-entry.js';
import { declaresSupervisedScopes, deployConfigIfAny, importBundledAsData, readDeclaredModel, resolveFromApp, SUPERVISED_SCOPES } from './push.js';
import { firstDifference, type RevisionReader } from './surface.js';

const MODEL_EMIT = '@substrat-run/model-emit';

/** `substrat.entry` in the vertical's package.json; `docs/architecture/generated-entry.md` says what each field does. */
export interface EntryDeclaration {
  out?: string;
  model?: string | string[];
  operations?: string | string[];
  ownerRole?: string;
  join?: string;
  world?: string;
  document?: string;
  attachments?: boolean;
  /** A module of the vertical's own routes, exporting `mountRoutes` (#3523). */
  routes?: string;
  /** A module of the vertical's own door options, exporting `DOOR` (#3524). */
  door?: string;
  /** A module exporting `configureHost(host)`, called on every host the entry builds (#3524). */
  host?: string;
  /** A module exporting `mcpAppRoutes(c)`, the register of the person's other apps at /api/mcp (#4532). */
  mcpApps?: string;
  /**
   * `true`: the entry mounts the module `substrat.connectors` names, the providers the app defines itself
   * (#3525). Written out rather than read off `substrat.connectors`, so an app that already declares both
   * keeps the entry it has until it asks.
   */
  connectors?: true;
  /** The key the vertical's service accounts are recorded under, roles from `SERVICE_ROLES` (#3524). */
  services?: string;
  /**
   * A dependent's people (#3161): the master's resolve operation, and its profile operation when the
   * platform is to keep each person's name (K-63); master and ttl are `substrat.people`'s.
   */
  people?: { resolve?: string; profile?: string };
  /** A master's half (#3161): keep each session's refresh token, so a route can `door.peerAs`. */
  refreshTokens?: boolean;
  /**
   * Open sign-up (#3378): the role a newcomer is given, the operation saying whom it is open to
   * (#4578), the operation making their record, and the
   * declared setting each install opens or closes it with.
   */
  signUp?: { role?: string; admits?: string; record?: string; setting?: string; rateSetting?: string };
  /**
   * `"supervised"`: the scope class is the platform's supervisor and the vertical's scope code its
   * facet (#3466, Track B), for an app with no scopes yet. `"new-supervised"`: both classes, so every
   * scope the app holds stays as one object and a new one starts behind the supervisor. Absent: the
   * scope class as one object.
   */
  scopes?: 'supervised' | 'new-supervised';
  /**
   * `"supervised"`: the delivery broker is served through the platform's supervisor too, its facet the
   * packaged broker (#3466). Off by default and only beside `scopes: "supervised"` or
   * `"new-supervised"`; beside the second, a broker object that already holds rows stays an object. A
   * push carries the broker's facet only to a plane that says it ships one (scope-facets.md §8).
   */
  broker?: 'supervised';
  /**
   * `true`: the app's own routes run in an isolate of their own, the routes facet, with no network and
   * no binding of the script's (25d, alternative A, scope-facets.md §9). Off by default, and only beside
   * supervised scopes and declared `routes`. A push carries the facet only to a plane that says it
   * ships one.
   */
  routesFacet?: true;
  /**
   * `true`: the release's main module is the platform's own host (`@substrat-run/platform-host`), the
   * published build the app pins, reading this declaration as data; the script runs none of the app's
   * code (RFC §6.4, scope-facets.md §9). Only beside `scopes: "supervised"` and `routesFacet`. A push
   * carries the host and its data only to a plane that says it uploads one.
   */
  platformHost?: true;
}

/** `true` when `keys` lists every key of `T` and no other: a key added to one side alone does not compile. */
type Lists<T, K extends readonly string[]> = [keyof Required<T>, K[number]] extends [K[number], keyof Required<T>] ? true : false;
true satisfies Lists<EntryDeclaration, (typeof ENTRY_KEYS)['entry']>;
true satisfies Lists<NonNullable<EntryDeclaration['people']>, (typeof ENTRY_KEYS)['people']>;
true satisfies Lists<NonNullable<EntryDeclaration['signUp']>, (typeof ENTRY_KEYS)['signUp']>;

interface Pkg {
  substrat?: {
    name?: string;
    slug?: string;
    permissions?: string;
    /** The module of the app's own connectors, which a push reads the declarations from. */
    connectors?: unknown;
    calls?: string[];
    people?: { master?: string; ttlSeconds?: number };
    dependencies?: unknown;
    entry?: EntryDeclaration;
    runtimeNeeds?: { entry?: string; scopeStores?: unknown[] };
    client?: unknown;
  };
}

/**
 * The contracts a vertical's `model.json` uses as the person (D-89 part C): the calls a kept refresh token
 * is for. A `model.json` that cannot be read throws its own reason, so a refusal names that and not a
 * missing dependency.
 */
function personContracts(dir: string): string[] {
  let model: ReturnType<typeof readDeclaredModel>;
  try {
    model = readDeclaredModel(dir);
  } catch (e) {
    throw new CannotRun(`substrat.entry.refreshTokens: ${e instanceof Error ? e.message : String(e)}`);
  }
  return Object.entries(model?.uses ?? {}).filter(([, use]) => (use as { as?: string }).as === 'person').map(([contract]) => contract);
}

/** The part of the vertical's model-emit the CLI calls. Typed here, never imported. */
export interface EntryEmitter {
  renderEntry?: (config: unknown) => string;
  renderScopeFacet?: (config: { name: string; provision: string }) => string;
  renderRoutesFacet?: (config: { name: string; routes: string; door?: string; world?: string; connectors?: string }) => string;
  platformHostDataOf?: (config: unknown) => unknown;
  EntryEmitError?: new (...args: never[]) => Error;
}

export interface EntryResult {
  /** 0 written or clean, 1 drifted under `--check`. Cannot-run is a thrown `CannotRun`. */
  readonly code: 0 | 1;
  /** The emitted file, relative to the vertical. */
  readonly out: string;
  /** The model-emit version that rendered it, when its package.json could be read. */
  readonly version: string | undefined;
  /** What happened: written, unchanged, clean or drifted. */
  readonly status: 'written' | 'unchanged' | 'clean' | 'drifted';
  /** `drifted`: the first line that is not the same, 1-based, and both sides of it. */
  readonly diff?: { readonly line: number; readonly committed: string | null; readonly emitted: string | null };
  /**
   * With `substrat.entry.platformHost`: the data the platform's host reads in place of the emitted entry
   * (RFC §6.4), made by the same model-emit from the same declaration. What a push ships as the host's data.
   */
  readonly hostData?: unknown;
}

const list = (v: string | string[] | undefined): string[] => (v === undefined ? [] : typeof v === 'string' ? [v] : v);
const toPosix = (p: string) => p.split('\\').join('/');

/** The import specifier the emitted file uses for `file`, both relative to the vertical. */
function specifierFor(out: string, file: string): string {
  const rel = toPosix(relative(dirname(out), file)).replace(/\.ts$/, '.js');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/**
 * The vertical's own `@substrat-run/model-emit`, imported where the vertical resolves it (see the
 * header), and its version. Throws `CannotRun`, naming the remedy, when it does not resolve.
 */
export async function pinnedModelEmit<T = EntryEmitter>(dir: string, renders = 'entry'): Promise<{ emit: T; version: string | undefined }> {
  // The specifier is spelled through `q` so `lint:deps`, which reads text, does not count it as
  // this CLI's dependency: it is the vertical's.
  const q = JSON.stringify;
  const emitter = await importBundledAsData<{ emit: T | null; url: string | null; error: string | null }>(
    dir,
    `${renders}-emitter`,
    `let emit = null, error = null;\n` +
      `try { emit = await import(${q(MODEL_EMIT)}); } catch (e) { error = String(e && e.message || e); }\n` +
      `export { emit, error };\n` +
      `export const url = (() => { try { return import.meta.resolve(${q(MODEL_EMIT)}); } catch { return null; } })();\n`,
  );
  const version = emitter.url ? versionAt(emitter.url, MODEL_EMIT) : undefined;
  if (!emitter.emit) {
    throw new CannotRun(
      `${MODEL_EMIT} does not resolve from ${dir}${emitter.error ? ` (${emitter.error.split('\n')[0]})` : ''}.\n` +
        `  Remedy: add it as a devDependency (npm i -D ${MODEL_EMIT}); the ${renders} is rendered by the version the app pins.`,
    );
  }
  return { emit: emitter.emit, version };
}

/** The version in the package.json above `url`, the resolved entry of `name`. */
export function versionAt(url: string, name: string): string | undefined {
  let dir = dirname(fileURLToPath(url));
  for (;;) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const p = JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string; version?: string };
        if (p.name === name) return p.version;
      } catch {
        // an unreadable package.json on the way up is not this package's; keep climbing
      }
    }
    const up = dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

/**
 * Emit (or with `check`, diff) the generated entry of the vertical at `dir`. Throws `CannotRun`
 * for anything the author must fix, always naming the remedy.
 */
export async function emitEntry(
  dirArg: string,
  opts: {
    readonly check?: boolean;
    /** With `check`: where the emitted file is read from. The working tree when absent. */
    readonly read?: RevisionReader;
  } = {},
): Promise<EntryResult> {
  const dir = resolve(dirArg);
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new CannotRun(`no package.json under ${dir} — run this from the app's directory, or name it (\`substrat entry <dir>\`).`);
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as Pkg;
  const s = pkg.substrat ?? {};
  const decl = s.entry;
  if (!decl) {
    throw new CannotRun(
      'package.json declares no `substrat.entry`, so there is no generated entry to emit.\n' +
        '  Declare one (out, model, operations, ownerRole): see https://substrat.net/reference/cli#entry',
    );
  }
  for (const field of ['out', 'model', 'operations', 'ownerRole'] as const) {
    const v = decl[field];
    if (!v || (Array.isArray(v) && v.length === 0)) throw new CannotRun(`substrat.entry is missing \`${field}\``);
  }
  const out = decl.out!;
  if (!/^src\/[A-Za-z0-9_/-]+\.generated\.ts$/.test(out)) {
    throw new CannotRun(`substrat.entry.out is ${out}; an emitted entry is a src/*.generated.ts file`);
  }
  // The emitted file is only the entry if the push deploys it: a second, hand-written entry
  // beside it would be what runs, and the generated one a reviewed file nobody executes. What push
  // deploys is `runtimeNeeds.entry`, else an authored wrangler.jsonc's `main` (#3524).
  const deployed = deployedEntryOf(dir, s);
  if (deployed !== out) {
    throw new CannotRun(
      `the entry substrat push deploys is ${deployed}, not ${out}.\n` +
        "  Remedy: point substrat.runtimeNeeds.entry (or, with no runtimeNeeds, wrangler.jsonc's main) at the emitted file.",
    );
  }
  if (existsSync(join(dir, 'src', 'worker.ts'))) {
    throw new CannotRun(
      "has both src/worker.ts and an emitted entry.\n  Remedy: delete src/worker.ts; one entry is the app's, and it is the generated one.",
    );
  }
  if (!s.permissions) throw new CannotRun('substrat.entry needs substrat.permissions, the provision module the host is built from');

  // ── The emitter: the vertical's own model-emit, resolved from its node_modules.
  const q = JSON.stringify;
  const { emit, version } = await pinnedModelEmit(dir);
  const { renderEntry, EntryEmitError } = emit;
  if (typeof renderEntry !== 'function') {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} has no renderEntry.\n  Remedy: upgrade it to a release that exports renderEntry.`,
    );
  }

  const load = async (field: string, file: string): Promise<Record<string, unknown>> => {
    if (!/\.ts$/.test(file) || file.startsWith('/') || file.includes('..')) {
      throw new CannotRun(`${field} names ${file}; name a .ts file inside the app`);
    }
    const path = join(dir, file);
    if (!existsSync(path)) throw new CannotRun(`${field} names ${file}, which does not exist`);
    try {
      return await importBundledAsData<Record<string, unknown>>(dir, 'entry-input', `export * from ${q(path)};\n`);
    } catch (e) {
      throw new CannotRun(
        `${file} could not be bundled and imported as data.\n  ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  // ── The provision module: what the host registers and seats.
  const provision = await load('substrat.permissions', s.permissions);
  if (!Array.isArray(provision.MODULES) || provision.MODULES.length === 0) {
    throw new CannotRun(`${s.permissions} exports no non-empty MODULES`);
  }
  if (!Array.isArray(provision.ROLES)) throw new CannotRun(`${s.permissions} exports no ROLES`);
  if (!provision.permissions || typeof provision.permissions !== 'object') {
    throw new CannotRun(`${s.permissions} exports no permissions (definePermissions(...))`);
  }
  if ('envSpec' in provision && !Array.isArray(provision.envSpec)) {
    throw new CannotRun(`${s.permissions} exports an envSpec that is not a list`);
  }
  const roles = (provision.ROLES as { key: string }[]).map((r) => r.key);
  if (!roles.includes(decl.ownerRole!)) {
    throw new CannotRun(
      `substrat.entry.ownerRole is '${decl.ownerRole}', which no role in ${s.permissions} defines (${roles.join(', ')})`,
    );
  }

  // ── The operations, resolved to the model module that exports each bag.
  const models = list(decl.model);
  const loaded: { file: string; exports: Record<string, unknown> }[] = [];
  for (const m of models) loaded.push({ file: m, exports: await load('substrat.entry.model', m) });
  const imports = new Map<string, string[]>();
  // Each bag and the model file that exports it, for the operations as data (25d A).
  const bagFiles: { file: string; bag: string }[] = [];
  const operations: Record<string, { input?: { shape?: Record<string, unknown> } }> = {};
  for (const bag of list(decl.operations)) {
    const hits = loaded.filter((m) => bag in m.exports);
    if (hits.length === 0) throw new CannotRun(`${models.join(' + ')} exports no \`${bag}\``);
    if (hits.length > 1) throw new CannotRun(`\`${bag}\` is exported by ${hits.map((h) => h.file).join(' and ')}; name it in one`);
    const value = hits[0]!.exports[bag];
    if (!value || typeof value !== 'object') throw new CannotRun(`\`${bag}\` is not a bag of declared operations`);
    for (const [name, op] of Object.entries(value as Record<string, unknown>)) {
      if (name in operations) throw new CannotRun(`'${name}' appears in two operation bags; bind it in one`);
      operations[name] = op as (typeof operations)[string];
    }
    const spec = specifierFor(out, hits[0]!.file);
    imports.set(spec, [...(imports.get(spec) ?? []), bag]);
    bagFiles.push({ file: hits[0]!.file, bag });
  }

  if (decl.join !== undefined) {
    const op = operations[decl.join];
    if (!op) {
      throw new CannotRun(`substrat.entry.join names '${decl.join}', which ${list(decl.operations).join(' + ')} does not declare`);
    }
    const keys = Object.keys(op.input?.shape ?? {});
    if (keys.length !== 1 || keys[0] !== 'displayName') {
      throw new CannotRun(`'${decl.join}' takes { ${keys.join(', ')} }; the door joins a person with { displayName } only`);
    }
  }
  for (const [field, name] of [['world', 'WORLD'], ['document', 'API_DOCUMENT']] as const) {
    const file = decl[field];
    if (file === undefined) continue;
    const mod = await load(`substrat.entry.${field}`, file);
    if (!(name in mod)) throw new CannotRun(`substrat.entry.${field} names ${file}, which exports no ${name}`);
  }

  // The vertical's own routes (#3523) and door options (#3524): modules the entry imports, so each
  // must hold the export the entry uses. What they are is the compiler's to judge; this refuses a
  // name that would fail at import.
  const ownModule = async (field: 'routes' | 'door' | 'host' | 'mcpApps', what: string, name: string, kind: 'function' | 'object') => {
    const file = decl[field];
    if (file === undefined) return undefined;
    if (file === out) throw new CannotRun(`substrat.entry.${field} names the emitted entry itself; name the module of the app's own ${what}`);
    const mod = await load(`substrat.entry.${field}`, file);
    if (!mod[name] || typeof mod[name] !== kind) {
      throw new CannotRun(`substrat.entry.${field} names ${file}, which exports no ${name} ${kind}`);
    }
    return specifierFor(out, file);
  };
  const routes = await ownModule('routes', 'routes', 'mountRoutes', 'function');
  const door = await ownModule('door', 'door options', 'DOOR', 'object');
  const host = await ownModule('host', 'host configuration', 'configureHost', 'function');
  // #4532 (D-96 step 6): the master half of the MCP chain, the register of the person's other apps.
  const mcpApps = await ownModule('mcpApps', 'register of the apps a person reaches over MCP', 'mcpAppRoutes', 'function');

  // The app's own connectors (#3525): the module a push already reads their declarations from.
  let connectors: string | undefined;
  let connectorRouting: { provider: string; events: string[] }[] | undefined;
  if (decl.connectors !== undefined) {
    if (decl.connectors !== true) throw new CannotRun('substrat.entry.connectors is true or absent; the module is the one substrat.connectors names');
    if (typeof s.connectors !== 'string' || !s.connectors) {
      throw new CannotRun('substrat.entry.connectors mounts the module substrat.connectors names, and it names none');
    }
    await assertMountsConnectors(dir);
    const mod = await load('substrat.connectors', s.connectors);
    if (typeof (mod.connectors as { declarations?: unknown } | undefined)?.declarations !== 'function') {
      throw new CannotRun(`substrat.connectors names ${s.connectors}, which exports no connectors (defineConnectors(...))`);
    }
    connectors = specifierFor(out, s.connectors);
    const declaredConnectors = (mod.connectors as { declarations(): { provider: string; events: string[] }[] }).declarations();
    connectorRouting = declaredConnectors.map(({ provider, events }) => ({ provider, events: [...events] }));
  }

  // The vertical's service accounts (#3524): one per role the provision module exports as
  // SERVICE_ROLES, each a role it defines, recorded under the declared key.
  if (decl.services !== undefined) {
    if (typeof decl.services !== 'string' || !decl.services.trim()) {
      throw new CannotRun('substrat.entry.services is the key the service accounts are recorded under; name one');
    }
    const services = provision.SERVICE_ROLES;
    if (!Array.isArray(services) || services.length === 0 || !services.every((r) => typeof r === 'string')) {
      throw new CannotRun(`substrat.entry.services needs ${s.permissions} to export SERVICE_ROLES, a non-empty list of role keys`);
    }
    const unknown = (services as string[]).filter((r) => !roles.includes(r));
    if (unknown.length) throw new CannotRun(`SERVICE_ROLES names ${unknown.join(', ')}, which no role in ${s.permissions} defines`);
    if ((services as string[]).includes(decl.ownerRole!)) {
      throw new CannotRun(`SERVICE_ROLES names the owner's role '${decl.ownerRole}'; a service account is never a person`);
    }
  }

  // The person contract (#3161, K-63). A dependent's master and ttl are the push's own
  // `substrat.people`, so the entry and the deploy manifest read one declaration; the entry adds the
  // master's resolve operation and the provision module's role map. A master keeps refresh tokens so
  // its routes can call another app as the person, which only means something if it calls one.
  // Target §3: `substrat.dependencies` folds into `calls` and `people` here as at push, so the entry
  // reads the same master whichever spelling the app wrote.
  const folded = foldDependencies({ dependencies: s.dependencies, calls: s.calls, people: s.people });
  if (folded.problems.length > 0) throw new CannotRun(`substrat.dependencies cannot be read: ${folded.problems.join('; ')}`);
  const calls = (folded.calls ?? []) as string[];
  const declaredPeople = folded.people as { master?: string; ttlSeconds?: number } | undefined;
  let people: { master: string; resolve: string; profile?: string; ttlSeconds?: number } | undefined;
  if (decl.people !== undefined) {
    if (!decl.people || typeof decl.people.resolve !== 'string' || !decl.people.resolve) {
      throw new CannotRun(`substrat.entry.people names the master's resolve operation: { "resolve": "<master>/resolve-person" }`);
    }
    const master = declaredPeople?.master;
    if (typeof master !== 'string') {
      throw new CannotRun(
        'substrat.entry.people takes its master from the people of a substrat.dependencies entry, which none declares.\n' +
          '  Remedy: add "people": {} to the substrat.dependencies entry naming the app this one takes its people from: [{ "app": "<slug>", "people": {} }].',
      );
    }
    if (!calls.includes(master)) throw new CannotRun(`substrat.dependencies takes its people from '${master}', which no entry names; asking it is a peer call`);
    if (typeof provision.rolesFromMaster !== 'function') {
      throw new CannotRun(`substrat.entry.people needs ${s.permissions} to export rolesFromMaster, the master's role keys mapped onto this app's own`);
    }
    const profile = decl.people.profile;
    if (profile !== undefined && (typeof profile !== 'string' || !profile)) {
      throw new CannotRun(`substrat.entry.people.profile names the master's profile operation: { "profile": "<master>/person-profile" }, or is absent`);
    }
    const ttlSeconds = declaredPeople!.ttlSeconds;
    people = {
      master,
      resolve: decl.people.resolve,
      ...(profile !== undefined ? { profile } : {}),
      ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
    };
  } else if (declaredPeople !== undefined) {
    throw new CannotRun(
      "a substrat.dependencies entry takes this app's people from another app, but substrat.entry does not.\n" +
        '  Remedy: declare substrat.entry.people: { "resolve": "<master>/resolve-person" }, so the entry lets people in as the master answers.',
    );
  }
  // D-96: an app that owns its people takes a call made for one of them from an app its modules delegate
  // to on the `peer` channel. The door asks that app which client it is, which is a peer call.
  const onPeer = people !== undefined
    ? []
    : (provision.MODULES as { manifest?: { delegations?: { actor?: string; permissions: unknown; channels?: string[] }[] } }[])
        .flatMap((m) => m.manifest?.delegations ?? [])
        .filter((d) => d.permissions !== 'own' && d.channels?.includes('peer'));
  // The door is handed every one of them; only an entry naming an app is checked against `calls` by name.
  // D-89 (row 14): an entry naming a contract names none, and the door asks the calling install instead.
  const delegated = onPeer.length > 0;
  // D-89 (row 14 step 3-2): an offer that opens keys lets an install bound to it, whose use is as the
  // person, read for that person with them; the door is handed every module's offers. A dependent's too
  // (D-89 part C): its master's install bound to the offer acts with them for a person.
  const offered =
    (provision.MODULES as { manifest?: { offers?: { permissions: unknown[] }[] } }[])
      .some((m) => (m.manifest?.offers ?? []).some((o) => o.permissions.length > 0));
  const unasked = onPeer.flatMap((d) => (d.actor !== undefined ? [d.actor] : [])).find((actor) => !calls.includes(actor));
  if (unasked !== undefined) {
    throw new CannotRun(
      `${s.permissions} delegates to '${unasked}' on the peer channel, and substrat.dependencies does not name it: asking which client it is is a peer call.\n` +
        `  Remedy: add { "app": "${unasked}" } to substrat.dependencies, or drop 'peer' from that delegation's channels.`,
    );
  }
  // #4532 (D-96): an app that owns its people takes a call made to its MCP endpoint for one of them from an
  // app its modules delegate to on the `mcp` channel (absent channels are `mcp` alone). The door asks that
  // app which client it is, which is a peer call, so it must be in substrat.dependencies.
  const onMcp = people !== undefined
    ? []
    : (provision.MODULES as { manifest?: { delegations?: { actor?: string; channels?: string[] }[] } }[])
        .flatMap((m) => m.manifest?.delegations ?? [])
        .filter((d) => d.actor !== undefined && (d.channels ?? ['mcp']).includes('mcp'));
  const mcpDelegated = onMcp.length > 0;
  const mcpUnasked = onMcp.map((d) => d.actor!).find((actor) => !calls.includes(actor));
  if (mcpUnasked !== undefined) {
    throw new CannotRun(
      `${s.permissions} delegates to '${mcpUnasked}' on the mcp channel, and substrat.dependencies does not name it: asking which client it is is a peer call.\n` +
        `  Remedy: add { "app": "${mcpUnasked}" } to substrat.dependencies, or drop 'mcp' from that delegation's channels.`,
    );
  }
  if (decl.refreshTokens !== undefined) {
    if (decl.refreshTokens !== true) throw new CannotRun('substrat.entry.refreshTokens is true or absent');
    // D-89 part C: a contract the model uses as the person is called as them, through the install it is bound to.
    if (calls.length === 0 && personContracts(dir).length === 0) {
      throw new CannotRun("substrat.entry.refreshTokens keeps a session's token so a route can call another app as the person, and neither substrat.dependencies names an app nor model.json uses a contract as the person");
    }
  }

  // Open sign-up (#3378): a role the provision module defines, never the owner's or a service
  // account's, for a vertical that owns its people; and a record operation it declares, taking no input.
  let signUp: { role: string; admits?: string; record?: string; setting?: string; rateSetting?: string } | undefined;
  if (decl.signUp !== undefined) {
    const { role, admits, record, setting, rateSetting } = decl.signUp ?? {};
    if (typeof role !== 'string' || !role) throw new CannotRun(`substrat.entry.signUp names the role a newcomer is given: { "role": "<role>" }`);
    if (!roles.includes(role)) throw new CannotRun(`substrat.entry.signUp gives '${role}', which no role in ${s.permissions} defines (${roles.join(', ')})`);
    if (role === decl.ownerRole) throw new CannotRun(`substrat.entry.signUp gives the owner's role '${role}'; a newcomer never takes the owner seat`);
    if (Array.isArray(provision.SERVICE_ROLES) && (provision.SERVICE_ROLES as unknown[]).includes(role)) {
      throw new CannotRun(`substrat.entry.signUp gives '${role}', a service account's role; a person signing up never holds one`);
    }
    if (decl.people !== undefined) throw new CannotRun(`substrat.entry.signUp: an app that takes its people from another app owns none, so it opens no sign-up`);
    // #4578: whom it is open to, the vertical's own operation, run as the newcomer with no input.
    if (admits !== undefined) {
      const op = operations[admits];
      if (!op) throw new CannotRun(`substrat.entry.signUp.admits names '${admits}', which ${list(decl.operations).join(' + ')} does not declare`);
      const keys = Object.keys(op.input?.shape ?? {});
      if (keys.length > 0) throw new CannotRun(`'${admits}' takes { ${keys.join(', ')} }; the door runs a sign-up's admits operation with no input`);
    }
    if (record !== undefined) {
      const op = operations[record];
      if (!op) throw new CannotRun(`substrat.entry.signUp.record names '${record}', which ${list(decl.operations).join(' + ')} does not declare`);
      const keys = Object.keys(op.input?.shape ?? {});
      if (keys.length > 0) throw new CannotRun(`'${record}' takes { ${keys.join(', ')} }; the door runs a sign-up's record operation with no input`);
    }
    if (setting !== undefined) {
      const why = signUpSettingRefusal(setting, provision.envSpec, s.permissions!);
      if (why) throw new CannotRun(why);
    }
    if (rateSetting !== undefined) {
      const why = signUpRateSettingRefusal(rateSetting, provision.envSpec, s.permissions!);
      if (why) throw new CannotRun(why);
    }
    signUp = { role, ...(admits !== undefined ? { admits } : {}), ...(record !== undefined ? { record } : {}), ...(setting !== undefined ? { setting } : {}), ...(rateSetting !== undefined ? { rateSetting } : {}) };
  }

  // Track B (#3466): the supervisor serves scopes that started behind it, and names its facet's isolate
  // by the app's slug, so a supervised entry needs the slug the push deploys under.
  let supervisor: { app: string; broker?: boolean; newScopesOnly?: boolean; routesFacet?: boolean } | undefined;
  if (decl.scopes !== undefined) {
    if (!SUPERVISED_SCOPES.has(decl.scopes)) throw new CannotRun(`substrat.entry.scopes is "supervised", "new-supervised" or absent`);
    if (typeof s.slug !== 'string' || !s.slug) throw new CannotRun(`substrat.entry.scopes: "${decl.scopes}" names the facet's isolate by the app, and substrat.slug declares none`);
    supervisor = { app: s.slug, ...(decl.scopes === 'new-supervised' ? { newScopesOnly: true } : {}) };
  }
  const brokerWhy = supervisedBrokerDeclarationRefusal(decl);
  if (brokerWhy) throw new CannotRun(brokerWhy);
  if (decl.broker !== undefined && supervisor) supervisor = { ...supervisor, broker: true };
  const routesFacetWhy = routesFacetDeclarationRefusal(decl);
  if (routesFacetWhy) throw new CannotRun(routesFacetWhy);
  if (decl.routesFacet && supervisor) supervisor = { ...supervisor, routesFacet: true };
  // RFC §6.4: the platform's own host in place of the entry, over the same declaration as data.
  const platformHostWhy = platformHostDeclarationRefusal(decl);
  if (platformHostWhy) throw new CannotRun(platformHostWhy);
  const { platformHostDataOf } = emit;
  if (decl.platformHost && typeof platformHostDataOf !== 'function') {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} has no platformHostDataOf.\n  Remedy: upgrade it to a release that makes the data the platform's host reads.`,
    );
  }

  // 25d A (scope-facets.md §9): with every scope and the routes in their facets, no scope class over the
  // modules runs in the script, and the entry holds them as their declarations, made by the app's kernel.
  const declarations = supervisor?.routesFacet && !supervisor.newScopesOnly
    ? await appDeclarationsFor(dir, s.permissions, { envSpec: 'envSpec' in provision, serviceRoles: decl.services !== undefined })
    : undefined;
  // And its operations and document as data, made by the app's vertical-host: the script imports none of its spec.
  const operationSurface = declarations !== undefined ? await operationSurfaceFor(dir, bagFiles, decl.document) : undefined;
  // And its door module's options, its hooks marked for the routes facet, which runs them from the module.
  const doorDeclaration = declarations !== undefined && decl.door !== undefined ? await doorDeclarationFor(dir, decl.door) : undefined;
  // And its world, the last of its modules: the cast as data, its build run in the routes facet.
  const worldDeclaration = declarations !== undefined && decl.world !== undefined ? await worldDeclarationFor(dir, decl.world) : undefined;

  // K-67 (#3567): an app that declares scope stores calls them from its own routes (`door.storeCall`),
  // and who such a call is for is the platform's switch to say.
  const declaredStores = s.runtimeNeeds?.scopeStores;
  const storeCalls = Array.isArray(declaredStores) && declaredStores.length > 0 && routes !== undefined;

  // #4395: the typed client the release holds, served at /api/client.ts behind the sign-in.
  const client = committedClientSource(dir, s.client);

  const config = {
    name: s.name ?? (pkg as { name?: string }).name ?? '.',
    sources: ['package.json', ...models, s.permissions],
    provision: specifierFor(out, s.permissions),
    envSpec: 'envSpec' in provision,
    operations: operationSurface !== undefined ? [] : [...imports].map(([from, names]) => ({ from, names })),
    ownerRole: decl.ownerRole!,
    ...(decl.join !== undefined ? { join: decl.join } : {}),
    ...(decl.world !== undefined ? { world: specifierFor(out, decl.world) } : {}),
    ...(decl.document !== undefined && operationSurface === undefined ? { document: specifierFor(out, decl.document) } : {}),
    ...(client !== undefined ? { client } : {}),
    ...(decl.attachments ? { attachments: true } : {}),
    ...(routes !== undefined ? { routes } : {}),
    ...(door !== undefined ? { door } : {}),
    ...(host !== undefined ? { host } : {}),
    ...(mcpApps !== undefined ? { mcpApps } : {}),
    ...(connectors !== undefined ? { connectors } : {}),
    // D-91: an entry that holds its modules as data imports no connector code; the routes facet's text carries it.
    ...(connectorRouting !== undefined && declarations !== undefined ? { connectorRouting } : {}),
    ...(decl.services !== undefined ? { services: decl.services } : {}),
    ...(people !== undefined ? { people } : {}),
    ...(delegated ? { delegations: true } : {}),
    ...(mcpDelegated ? { mcpDelegations: true } : {}),
    ...(offered ? { offers: true } : {}),
    ...(decl.refreshTokens ? { refreshTokens: true } : {}),
    // K-67: a route's store call follows the platform's switch, for an app with a store to call.
    ...(storeCalls ? { storeCalls: true } : {}),
    ...(signUp !== undefined ? { signUp } : {}),
    ...(supervisor !== undefined ? { supervisor } : {}),
    ...(declarations !== undefined ? { declarations } : {}),
    ...(operationSurface !== undefined ? { operationSurface } : {}),
    ...(doorDeclaration !== undefined ? { doorDeclaration } : {}),
    ...(worldDeclaration !== undefined ? { worldDeclaration } : {}),
  };
  let content: string;
  let hostData: unknown;
  try {
    content = renderEntry(config);
    if (decl.platformHost) hostData = platformHostDataOf!(config);
  } catch (err) {
    const isEmitError =
      (typeof EntryEmitError === 'function' && err instanceof EntryEmitError) ||
      (err instanceof Error && err.name === 'EntryEmitError');
    if (isEmitError) throw new CannotRun((err as Error).message);
    throw err;
  }

  // An emitter that predates a field ignores it rather than refusing it, so a declared module the
  // entry never imports would mean the vertical's routes are not served, or its door options not
  // applied, silently.
  for (const [field, spec, does] of [
    // A routes-facet entry imports no routes module: the facet does, and the check below holds it.
    ['routes', supervisor?.routesFacet ? undefined : routes, "mounts an app's own routes"],
    // One that holds the door module's options as data imports no door module: the check below holds it.
    ['door', doorDeclaration !== undefined ? undefined : door, "applies an app's own door options"],
    ['host', host, "configures the host an app declares"],
    ['mcpApps', mcpApps, "lists the person's other apps at an app's MCP endpoint"],
    // One that holds its modules as data imports no connectors module: the check below holds it.
    ['connectors', declarations !== undefined ? undefined : connectors, "mounts an app's own connectors"],
    ['services', decl.services, "mints an app's service accounts"],
    ['people', people?.resolve, "takes a dependent's people from its master"],
    ['people.profile', people?.profile, "keeps the platform's copy of a dependent's people's names"],
  ] as const) {
    if (spec !== undefined && !content.includes(q(spec)) && !content.includes(`'${spec}'`)) {
      throw new CannotRun(
        `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.${field}.\n  Remedy: upgrade it to a release that ${does}.`,
      );
    }
  }

  if (declarations !== undefined && connectors !== undefined && !content.includes('facetConnectorCalls')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not run substrat.entry.connectors beside routesFacet.\n  Remedy: upgrade it to a release that runs an app's own connectors in an isolate of their own.`,
    );
  }

  // An older emitter ignores the field: every call the declaration admits would be refused.
  if (delegated && !content.includes('delegations')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render the delegations ${s.permissions} declares.\n  Remedy: upgrade it to a release that lets an app that owns its people take a call made for one of them.`,
    );
  }

  // An older emitter ignores it: every MCP call the declaration admits would be refused (#4532).
  if (mcpDelegated && !/^\s*mcpDelegations:/m.test(content)) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render the mcp-channel delegations ${s.permissions} declares.\n  Remedy: upgrade it to a release that lets an app take an MCP call another app makes for one of its people.`,
    );
  }

  // The door option as it is written, an unquoted key opening its line: an older emitter's prose says
  // "offers" too, and a supervised entry's declared-app JSON carries the modules' `"offers":`.
  if (offered && !/^\s*offers:/m.test(content)) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render the offers ${s.permissions} declares.\n  Remedy: upgrade it to a release that lets an install bound to an offer read for the person it acts for.`,
    );
  }

  if (decl.refreshTokens && !content.includes('refreshTokens')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.refreshTokens.\n  Remedy: upgrade it to a release that keeps a master's refresh tokens.`,
    );
  }

  // An older emitter ignores the field: the app would deploy admitting nobody its declaration lets in.
  if (signUp !== undefined && !content.includes('signUp')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.signUp.\n  Remedy: upgrade it to a release that opens sign-up.`,
    );
  }
  // And one that ignores the setting would deploy sign-up open on an install that closed it. The
  // property itself is looked for, since the key alone may also be a role's or the services record's.
  if (signUp?.setting !== undefined && !content.includes(`setting: '${signUp.setting}'`) && !content.includes(`"setting":${q(signUp.setting)}`)) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.signUp.setting.\n  Remedy: upgrade it to a release that lets each install close sign-up.`,
    );
  }
  // And one that ignores the rate would deploy sign-up with no limit where an install set one.
  if (signUp?.rateSetting !== undefined && !content.includes(`rateSetting: '${signUp.rateSetting}'`) && !content.includes(`"rateSetting":${q(signUp.rateSetting)}`)) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.signUp.rateSetting.\n  Remedy: upgrade it to a release that lets each install limit its sign-ups.`,
    );
  }
  // #4578: an emitter that drops `admits` would open sign-up to everyone the declaration meant to narrow.
  if (signUp?.admits !== undefined && !content.includes(`admits: (scope) => scope.invoke(${q(signUp.admits)})`) && !content.includes(`admits: (scope) => scope.invoke('${signUp.admits}')`) && !content.includes(`"admits":${q(signUp.admits)}`)) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.signUp.admits, so sign-up would be open to everyone.\n  Remedy: upgrade it to a release that opens sign-up only to whom an app's own operation admits.`,
    );
  }

  // An older emitter ignores the field and renders the scope class as an object: the app would
  // deploy unsupervised while its declaration says otherwise.
  if (supervisor !== undefined && !content.includes(q(supervisor.app)) && !content.includes(`'${supervisor.app}'`)) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.scopes.\n  Remedy: upgrade it to a release that serves scopes through the supervisor.`,
    );
  }
  // And one that knows the supervisor but not the second class would make it the only one: every scope
  // the app already holds would be refused.
  if (supervisor?.newScopesOnly && !content.includes(SUPERVISED_SCOPE_CLASS) && !content.includes('"newScopesOnly":true')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.scopes: "new-supervised".\n  Remedy: upgrade it to a release that runs both scope classes.`,
    );
  }

  // An older emitter ignores the field: the app would run its broker as before while its declaration says otherwise.
  if (supervisor?.broker && !content.includes('defineDeliveryBrokerSupervisorDO')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.broker.\n  Remedy: upgrade it to a release that serves the broker through the supervisor.`,
    );
  }

  // Both scope classes and the broker: an emitter that does not keep the broker objects would run every
  // broker through the supervisor, whose fence refuses each one that already holds rows.
  if (supervisor?.broker && supervisor.newScopesOnly && !content.includes('keepObjectBrokers')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.broker beside scopes: "new-supervised".\n  Remedy: upgrade it to a release that keeps a broker holding rows as an object.`,
    );
  }

  // An older emitter ignores the field and imports the routes into the script: the app's code would run
  // beside every binding while its declaration says it runs in the facet.
  if (supervisor?.routesFacet && !content.includes('registerRoutesDoor')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render substrat.entry.routesFacet.\n  Remedy: upgrade it to a release that runs an app's routes in their facet.`,
    );
  }

  // One that knows the routes facet but not the declarations would import the provision module, and run
  // the modules' code in the script while the declaration says every scope runs it in its facet.
  // And one that knows the declarations but not the operations as data would import the app's spec.
  if (operationSurface !== undefined && !content.includes('readOperationSurface(')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render the app's operations as data.\n  Remedy: upgrade it to a release that holds the operations so when every scope and the routes run in their facets.`,
    );
  }
  if (doorDeclaration !== undefined && !content.includes('readDoorDeclaration<')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render the app's door options as data.\n  Remedy: upgrade it to a release that holds them so when every scope and the routes run in their facets.`,
    );
  }
  if (worldDeclaration !== undefined && !content.includes('readWorldDeclaration(')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render the app's world as data.\n  Remedy: upgrade it to a release that holds it so when every scope and the routes run in their facets.`,
    );
  }
  if (declarations !== undefined && !content.includes('declaredApp(')) {
    throw new CannotRun(
      `${MODEL_EMIT}${version ? ` ${version}` : ''} does not render the app's declarations.\n  Remedy: upgrade it to a release that holds the modules as data when every scope and the routes run in their facets.`,
    );
  }

  const artifact = join(dir, out);
  const raw = opts.check && opts.read ? opts.read(out) : existsSync(artifact) ? readFileSync(artifact, 'utf8') : undefined;
  // Compared with line endings normalised: a Windows checkout (git's autocrlf) holds the emitted
  // `\n` file as `\r\n`, which is the same entry, not a hand edit.
  const current = raw?.replace(/\r\n/g, '\n');
  const withData = hostData !== undefined ? { hostData } : {};
  if (opts.check) {
    if (current === undefined) {
      throw new CannotRun(`${out} does not exist.\n  A missing artifact is a broken setup, not drift.\n  Remedy: run \`substrat entry\` and commit the result.`);
    }
    const diff = firstDifference(current, content);
    return diff ? { code: 1, out, version, status: 'drifted', diff, ...withData } : { code: 0, out, version, status: 'clean', ...withData };
  }
  if (current === content) return { code: 0, out, version, status: 'unchanged', ...withData };
  writeFileSync(artifact, content);
  return { code: 0, out, version, status: 'written', ...withData };
}

/**
 * The app's declarations (25d A, scope-facets.md §9): what its provision module states, as data, made by the
 * `@substrat-run/kernel` the app pins (`appDeclarationsOf`), since its modules were bound with that copy.
 * Throws `CannotRun`, naming the remedy, when it does not resolve, predates them, or refuses a module.
 */
export async function appDeclarationsFor(dir: string, provision: string, data: { envSpec: boolean; serviceRoles: boolean }): Promise<unknown> {
  // Spelled through `q`, as `pinnedModelEmit` spells its specifier: the kernel is the app's, not this CLI's.
  const q = JSON.stringify;
  const kernel = '@substrat-run/kernel';
  const made = await importBundledAsData<{ declarations: unknown; missing: boolean; error: string | null; url: string | null }>(
    dir,
    'entry-declarations',
    `import * as provision from ${q(join(dir, provision))};\n` +
      `let declarations = null, missing = false, error = null;\n` +
      `try {\n` +
      `  const kernel = await import(${q(kernel)});\n` +
      `  if (typeof kernel.appDeclarationsOf !== 'function') missing = true;\n` +
      `  else declarations = kernel.appDeclarationsOf(provision.permissions, {` +
      `${data.envSpec ? ' envSpec: provision.envSpec,' : ''}${data.serviceRoles ? ' serviceRoles: provision.SERVICE_ROLES,' : ''} });\n` +
      `} catch (e) { error = String(e && e.message || e); }\n` +
      `export { declarations, missing, error };\n` +
      `export const url = (() => { try { return import.meta.resolve(${q(kernel)}); } catch { return null; } })();\n`,
  );
  const version = made.url ? versionAt(made.url, kernel) : undefined;
  const at = `${kernel}${version ? ` ${version}` : ''}`;
  if (made.missing) {
    throw new CannotRun(
      `${at} cannot state the app's modules as data, and with every scope and the routes in their facets the entry holds them so.\n` +
        '  Remedy: upgrade it to a release that exports appDeclarationsOf.',
    );
  }
  if (made.error !== null) throw new CannotRun(`${at} cannot state ${provision}'s modules as data: ${made.error.split('\n')[0]}`);
  return made.declarations;
}

/**
 * The app's declared operations as data (25d A, scope-facets.md §9): what `mountOperations` reads off them, and
 * the app's `API_DOCUMENT` when it names one, made by the `@substrat-run/vertical-host` the app pins
 * (`operationSurfaceOf`), since the entry's `readOperationSurface` is that copy's. Throws `CannotRun`, naming
 * the remedy, when it does not resolve, predates it, or refuses the operations.
 */
export async function operationSurfaceFor(dir: string, bags: readonly { file: string; bag: string }[], document?: string): Promise<unknown> {
  const q = JSON.stringify;
  const host = '@substrat-run/vertical-host';
  const made = await importBundledAsData<{ surface: unknown; missing: boolean; error: string | null; url: string | null }>(
    dir,
    'entry-operations',
    bags.map((b, i) => `import { ${b.bag} as bag${i} } from ${q(join(dir, b.file))};\n`).join('') +
      (document !== undefined ? `import { API_DOCUMENT } from ${q(join(dir, document))};\n` : '') +
      `let surface = null, missing = false, error = null;\n` +
      `try {\n` +
      `  const host = await import(${q(host)});\n` +
      `  if (typeof host.operationSurfaceOf !== 'function') missing = true;\n` +
      `  else surface = host.operationSurfaceOf({ ${bags.map((_b, i) => `...bag${i}`).join(', ')} }` +
      `${document !== undefined ? ', { document: API_DOCUMENT }' : ''});\n` +
      `} catch (e) { error = String(e && e.message || e); }\n` +
      `export { surface, missing, error };\n` +
      `export const url = (() => { try { return import.meta.resolve(${q(host)}); } catch { return null; } })();\n`,
  );
  const version = made.url ? versionAt(made.url, host) : undefined;
  const at = `${host}${version ? ` ${version}` : ''}`;
  if (made.missing) {
    throw new CannotRun(
      `${at} cannot state the app's operations as data, and with every scope and the routes in their facets the entry holds them so.\n` +
        '  Remedy: upgrade it to a release that exports operationSurfaceOf.',
    );
  }
  if (made.error !== null) throw new CannotRun(`${at} cannot state the app's operations as data: ${made.error.split('\n')[0]}`);
  return made.surface;
}

/**
 * The app's door module's options as data (25d A, scope-facets.md §9): its `DOOR`, each hook a marker for the
 * routes facet, made by the `@substrat-run/vertical-host` the app pins (`doorDeclarationOf`), since the entry's
 * `readDoorDeclaration` is that copy's. Throws `CannotRun`, naming the remedy, when it does not resolve,
 * predates it, or refuses the module (code beside the hooks).
 */
export async function doorDeclarationFor(dir: string, door: string): Promise<unknown> {
  const q = JSON.stringify;
  const host = '@substrat-run/vertical-host';
  const made = await importBundledAsData<{ declaration: unknown; missing: boolean; error: string | null; url: string | null }>(
    dir,
    'entry-door',
    `import { DOOR } from ${q(join(dir, door))};\n` +
      `let declaration = null, missing = false, error = null;\n` +
      `try {\n` +
      `  const host = await import(${q(host)});\n` +
      `  if (typeof host.doorDeclarationOf !== 'function') missing = true;\n` +
      `  else declaration = host.doorDeclarationOf(DOOR);\n` +
      `} catch (e) { error = String(e && e.message || e); }\n` +
      `export { declaration, missing, error };\n` +
      `export const url = (() => { try { return import.meta.resolve(${q(host)}); } catch { return null; } })();\n`,
  );
  const version = made.url ? versionAt(made.url, host) : undefined;
  const at = `${host}${version ? ` ${version}` : ''}`;
  if (made.missing) {
    throw new CannotRun(
      `${at} cannot state the app's door options as data, and with every scope and the routes in their facets the entry holds them so.\n` +
        '  Remedy: upgrade it to a release that exports doorDeclarationOf.',
    );
  }
  if (made.error !== null) throw new CannotRun(`${at} cannot state ${door}'s door options as data: ${made.error.split('\n')[0]}`);
  return made.declaration;
}

/**
 * The app's world module as data (25d A, scope-facets.md §9): its `WORLD`'s cast and whether it has a
 * `build`, made by the `@substrat-run/vertical-host` the app pins (`worldDeclarationOf`), since the entry's
 * `readWorldDeclaration` is that copy's. Throws `CannotRun`, naming the remedy, when it does not resolve,
 * predates it, or refuses the module (code beside `build`, or a persona holding what no persona has).
 */
export async function worldDeclarationFor(dir: string, world: string): Promise<unknown> {
  const q = JSON.stringify;
  const host = '@substrat-run/vertical-host';
  const made = await importBundledAsData<{ declaration: unknown; missing: boolean; error: string | null; url: string | null }>(
    dir,
    'entry-world',
    `import { WORLD } from ${q(join(dir, world))};\n` +
      `let declaration = null, missing = false, error = null;\n` +
      `try {\n` +
      `  const host = await import(${q(host)});\n` +
      `  if (typeof host.worldDeclarationOf !== 'function') missing = true;\n` +
      `  else declaration = host.worldDeclarationOf(WORLD);\n` +
      `} catch (e) { error = String(e && e.message || e); }\n` +
      `export { declaration, missing, error };\n` +
      `export const url = (() => { try { return import.meta.resolve(${q(host)}); } catch { return null; } })();\n`,
  );
  const version = made.url ? versionAt(made.url, host) : undefined;
  const at = `${host}${version ? ` ${version}` : ''}`;
  if (made.missing) {
    throw new CannotRun(
      `${at} cannot state the app's world as data, and with every scope and the routes in their facets the entry holds it so.\n` +
        '  Remedy: upgrade it to a release that exports worldDeclarationOf.',
    );
  }
  if (made.error !== null) throw new CannotRun(`${at} cannot state ${world}'s world as data: ${made.error.split('\n')[0]}`);
  return made.declaration;
}

/** The first `@substrat-run/vertical-host` whose `./connectors` the generated entry mounts connectors from (#3525). */
const CONNECTORS_VERTICAL_HOST = '0.164.0';

/**
 * Refuses `substrat.entry.connectors` where the `@substrat-run/vertical-host` the app pins has no
 * `./connectors`: the app's own module imports `defineConnectors` from it and the entry imports
 * `declareConnectorEvents`, so either would fail in the bundler's words, naming no version.
 */
async function assertMountsConnectors(dir: string): Promise<void> {
  const host = '@substrat-run/vertical-host';
  if ((await resolveFromApp(dir, `${host}/connectors`)) !== null) return;
  const entry = await resolveFromApp(dir, host);
  const version = entry !== null ? versionAt(pathToFileURL(entry).href, host) : undefined;
  throw new CannotRun(
    `substrat.entry.connectors: ${host}${version ? ` ${version}` : ''} ${entry === null ? `does not resolve from ${dir}` : 'mounts no connectors'}.\n` +
      `  Remedy: the app needs ${host} ${CONNECTORS_VERTICAL_HOST} or later, the first that does.`,
  );
}

/**
 * What the project's `substrat.entry` declares that nothing will act on ({@link entryWarnings}): what
 * `substrat entry`, `push` and `serve` print before they judge the entry, so a misspelt key is named
 * also when the refusal that follows is about its absence. None for a project that declares no entry.
 */
export function entryDeclarationWarnings(dirArg: string): string[] {
  const dir = resolve(dirArg);
  if (declaredEntry(dir) === undefined) return [];
  return entryWarnings(dir, (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Pkg).substrat!).map((w) => `⚠ ${w}`);
}

/** The `substrat.entry` a project's package.json declares, or undefined when it declares none or cannot be read. */
function declaredEntry(dir: string): EntryDeclaration | undefined {
  const pkgPath = join(dir, 'package.json');
  // No package.json, or one that does not parse: the command's own reading of it refuses, in its
  // own words, so the entry check does not stand in front of that.
  if (!existsSync(pkgPath)) return undefined;
  try {
    return (JSON.parse(readFileSync(pkgPath, 'utf8')) as Pkg).substrat?.entry;
  } catch {
    return undefined;
  }
}

/** Whether the project's `substrat.entry` serves its scopes through the supervisor (#3466). */
export function servesScopesSupervised(dirArg: string): boolean {
  return declaresSupervisedScopes(dirArg);
}

/**
 * Why `substrat.entry.broker` cannot be read, or null when it is absent or well formed (#3466). The
 * broker opt-in rides on the supervised one: its supervisor reaches the app's scopes through the
 * scope supervisor's pins and loads its facet through the same Worker Loader, so it is refused, before
 * anything is rendered or bound, unless `scopes: "supervised"` is declared beside it.
 */
/**
 * Why `substrat.entry.signUp.setting` cannot be the setting each install opens or closes sign-up
 * with (#3378), or null: it must be a key the provision module's `envSpec` declares, and no secret.
 */
export function signUpSettingRefusal(setting: unknown, envSpec: unknown, provision: string): string | null {
  if (typeof setting !== 'string' || !setting) {
    return 'substrat.entry.signUp.setting names the declared setting each install opens or closes sign-up with, or is absent';
  }
  const specs = Array.isArray(envSpec) ? (envSpec as Array<{ key?: unknown; secret?: unknown }>) : [];
  const declared = specs.find((spec) => spec?.key === setting);
  if (!declared) {
    return (
      `substrat.entry.signUp.setting names '${setting}', which no envSpec in ${provision} declares.\n` +
      `  Remedy: declare it, e.g. { key: '${setting}', description: 'Open sign-up', default: 'open' }.`
    );
  }
  if (declared.secret === true) return `substrat.entry.signUp.setting names '${setting}', a secret; whether sign-up is open is no secret`;
  return null;
}

/**
 * Why `substrat.entry.signUp.rateSetting` cannot be the setting each install limits its sign-ups with
 * (#2773), or null: a key the provision module's `envSpec` declares, no secret, of `kind: 'count'` so a
 * malformed value is refused where it is written rather than read as no limit.
 */
export function signUpRateSettingRefusal(setting: unknown, envSpec: unknown, provision: string): string | null {
  if (typeof setting !== 'string' || !setting) {
    return 'substrat.entry.signUp.rateSetting names the declared setting each install limits its sign-ups per minute with, or is absent';
  }
  const specs = Array.isArray(envSpec) ? (envSpec as Array<{ key?: unknown; secret?: unknown; kind?: unknown }>) : [];
  const declared = specs.find((spec) => spec?.key === setting);
  if (!declared) {
    return (
      `substrat.entry.signUp.rateSetting names '${setting}', which no envSpec in ${provision} declares.\n` +
      `  Remedy: declare it, e.g. { key: '${setting}', kind: 'count', description: 'New people admitted per minute', default: '' }.`
    );
  }
  if (declared.secret === true) return `substrat.entry.signUp.rateSetting names '${setting}', a secret; a rate is no secret`;
  if (declared.kind !== 'count') return `substrat.entry.signUp.rateSetting names '${setting}', which is not \`kind: 'count'\`; a malformed number would be accepted there`;
  return null;
}

/**
 * Why `substrat.entry.routesFacet` cannot be read, or null when it is absent or well formed (25d A).
 * The routes facet is loaded through the scope supervisor's loader, and holds the app's routes, so it
 * rides on supervised scopes and declared routes.
 */
export function routesFacetDeclarationRefusal(decl: EntryDeclaration | undefined): string | null {
  if (decl?.routesFacet === undefined) return null;
  if (decl.routesFacet !== true) return 'substrat.entry.routesFacet is true or absent';
  if (decl.scopes === undefined || !SUPERVISED_SCOPES.has(decl.scopes)) {
    return (
      "substrat.entry.routesFacet is true, and substrat.entry.scopes is not supervised: the routes facet is loaded through the scope supervisor's loader.\n" +
      '  Remedy: declare substrat.entry.scopes: "supervised" (or "new-supervised") beside it, or remove substrat.entry.routesFacet.'
    );
  }
  if (decl.routes === undefined) {
    return "substrat.entry.routesFacet is true, and substrat.entry.routes names no routes module to run in it.\n  Remedy: name the app's routes module, or remove substrat.entry.routesFacet.";
  }
  return null;
}

/**
 * Why `substrat.entry.platformHost` cannot be read, or null when it is absent or well formed (RFC §6.4).
 * The platform's host reads an app whose every scope and whose routes run in their facets, as data, so it
 * rides on `scopes: "supervised"` and `routesFacet`; what else the data form refuses (a `host` or `people`
 * module, which are code) the pinned model-emit says.
 */
export function platformHostDeclarationRefusal(decl: EntryDeclaration | undefined): string | null {
  if (decl?.platformHost === undefined) return null;
  if (decl.platformHost !== true) return 'substrat.entry.platformHost is true or absent';
  if (decl.scopes !== 'supervised' || decl.routesFacet !== true) {
    return (
      "substrat.entry.platformHost is true, and the platform's host serves only an app whose every scope and whose routes run in their facets.\n" +
      '  Remedy: declare substrat.entry.scopes: "supervised" and substrat.entry.routesFacet: true beside it, or remove substrat.entry.platformHost.'
    );
  }
  return null;
}

/** Whether the project's `substrat.entry` runs its routes in their facet (25d A), a local run's opt-in. Throws a malformed one's refusal. */
export function servesRoutesFacet(dirArg: string): boolean {
  const decl = declaredEntry(resolve(dirArg));
  const why = routesFacetDeclarationRefusal(decl);
  if (why) throw new Error(`substrat serve refused: ${why}`);
  return decl?.routesFacet === true;
}

/**
 * Why a release whose routes run in their facet is refused where nobody can say the platform ships it
 * (25d A), or null when the declaration does not ask for it. The push carries the routes as a Text
 * module (`substrat-routes-facet.txt`), and only a control plane that puts its routes module in front of
 * the entry serves it, behind a switch of its own, off by default (scope-facets.md §9). Without it the
 * app's routes would answer nothing. `substrat push` asks the plane (`assertPlaneShipsRoutesFacet`);
 * `--check` and a platform build not told so refuse.
 */
export function routesFacetRefusal(decl: EntryDeclaration | undefined): string | null {
  if (decl?.routesFacet === undefined) return null;
  return (
    "substrat.entry.routesFacet is true: the app's routes ship as a facet the platform's routes module loads, which a control plane " +
    'uploads only behind a switch of its own, off by default (scope-facets.md §9). Nothing here can tell that this platform ships ' +
    "it, and without it the app's own routes would answer nothing."
  );
}

export function supervisedBrokerDeclarationRefusal(decl: EntryDeclaration | undefined): string | null {
  if (decl?.broker === undefined) return null;
  if (decl.broker !== 'supervised') return 'substrat.entry.broker is "supervised" or absent';
  if (decl.scopes !== 'supervised' && decl.scopes !== 'new-supervised') {
    return (
      'substrat.entry.broker is "supervised", and substrat.entry.scopes is neither "supervised" nor "new-supervised": the ' +
      'broker\'s supervisor reaches the app\'s scopes through their supervisor and loads its facet through the same loader.\n' +
      '  Remedy: declare substrat.entry.scopes beside it, or remove substrat.entry.broker.'
    );
  }
  return null;
}

/**
 * Whether the project's `substrat.entry` serves its broker through the supervisor (#3466), a local
 * run's opt-in. Throws the declaration's refusal, early, when the opt-in is malformed or alone.
 */
export function servesBrokerSupervised(dirArg: string): boolean {
  const decl = declaredEntry(resolve(dirArg));
  const why = supervisedBrokerDeclarationRefusal(decl);
  if (why) throw new Error(`substrat serve refused: ${why}`);
  return decl?.broker === 'supervised';
}

/**
 * Why a release whose entry serves its broker through the supervisor is refused where nobody can say
 * the platform ships it (#3466), or null when the declaration does not ask for it.
 *
 * The push carries the packaged broker as a Text module (`substrat-broker-facet.txt`), and the entry
 * hands the platform's broker class the supervisor to forward to. Only a control plane that publishes
 * the text serves the release, behind the switch that ships a scope's facet (scope-facets.md §8).
 * `substrat push` asks it (`assertPlaneShipsBrokerFacet`); `--check` and a platform build not told so
 * refuse.
 */
export function supervisedBrokerRefusal(decl: EntryDeclaration | undefined): string | null {
  if (decl?.broker === undefined) return null;
  return (
    'substrat.entry.broker is "supervised": the platform\'s broker ships as a facet its supervisor loads, which a ' +
    'control plane uploads only behind the switch that ships a scope\'s facet, off by default (scope-facets.md §8). ' +
    'Nothing here can tell that this platform ships it, and without it every message after commit would fail to ' +
    'reach its broker.'
  );
}

/**
 * The preflight `substrat push` and `substrat serve` run before they build anything (#3525): a
 * project that declares `substrat.entry` has its emitted entry held to the declaration, as
 * `substrat entry --check` holds it, with the model-emit the project pins.
 *
 * D-76 makes a declared generated file that is missing, or differs from its re-emit, a refusal,
 * and has an app's own `--check` catch it before a push. Without this a push uploads, and a serve
 * runs, whatever the file last held: an operation bag changed since the last `substrat entry` is
 * served by the old wiring, and nothing says so.
 *
 * A project that declares no `substrat.entry` is not judged at all, and returns undefined: its
 * hand-written entry is still a supported shape while apps laid before the template moved keep
 * theirs, so the refusal of a hand-written entry is not made here. One that opts in to both scope forms
 * (`substrat.handWrittenEntry`) is held to what it says ({@link assertHandWrittenScopes}).
 *
 * Resolves to the line to print when the entry is current; throws an `Error` naming the remedy
 * otherwise, including when the check itself cannot run (no model-emit pinned, a declaration the
 * modules do not bear out), since a declared entry nobody can re-emit is not one to ship.
 * `warn` takes each {@link entryDeclarationWarnings} line first, on stderr by default.
 */
export async function assertGeneratedEntryCurrent(
  dirArg: string,
  verb: 'push' | 'serve',
  warn: (message: string) => void = console.error,
): Promise<string | undefined> {
  const dir = resolve(dirArg);
  assertHandWrittenScopes(dir, verb);
  if (declaredEntry(dir) === undefined) return undefined;
  entryDeclarationWarnings(dir).forEach((w) => warn(w));
  const refused = (why: string) =>
    new Error(`substrat ${verb} refused: the worker entry substrat.entry declares is not current.\n  ${why}`);
  let result: EntryResult;
  try {
    result = await emitEntry(dir, { check: true });
  } catch (err) {
    if (err instanceof CannotRun) throw refused(err.message.replace(/\n/g, '\n  '));
    throw err;
  }
  if (result.code !== 0) {
    throw refused(
      `${result.out} differs from what ${MODEL_EMIT}${result.version ? ` ${result.version}` : ''} renders from the declarations: ` +
        `they changed since it was emitted, or it was edited by hand.\n` +
        `  Remedy: run \`substrat entry\`, commit the diff, then \`substrat ${verb}\` again.`,
    );
  }
  return formatEntryResult(result);
}

/**
 * Why a release whose entry serves its scopes through the supervisor is refused where nobody can say
 * the platform ships it (#3466), or null when the declaration does not ask for it.
 *
 * A supervised entry loads the app's scope code as a facet, through the `SCOPE_LOADER` binding. The
 * push carries that code as a Text module (`substrat-scope-facet.txt`), and only a control plane that
 * binds the loader beside it serves the release; one that does not would deploy it, and every call on
 * a scope would fail. A plane says it does behind a switch it is deployed with, off by default
 * (scope-facets.md §7). `substrat push` asks it (`assertPlaneShipsScopeFacets`); `--check` and the
 * platform build, which cannot ask, refuse.
 */
export function supervisedScopesRefusal(decl: EntryDeclaration | undefined, key = 'substrat.entry.scopes'): string | null {
  if (decl?.scopes === undefined || !SUPERVISED_SCOPES.has(decl.scopes)) return null;
  return (
    `${key} is "${decl.scopes}": ` +
    'the app\'s scope code ships as a facet the supervisor loads through ' +
    'the SCOPE_LOADER binding, which a control plane uploads only behind a switch it is deployed with, off by ' +
    'default (scope-facets.md §7). Nothing here can tell that this platform ships it, and without it the release ' +
    'would deploy and every call on a scope would fail.'
  );
}

/**
 * `substrat push --check`'s half (#3466): it asks no control plane, so a project whose `substrat.entry`
 * declares supervised scopes is refused, naming the remedy (see {@link supervisedScopesRefusal}). A
 * real push and `substrat preview create` ask the plane instead (`assertPlaneShipsScopeFacets`).
 * `substrat serve` runs neither: a local run binds the facet and the loader itself (`localConfigFor`).
 */
export function assertScopesDeployable(dirArg: string): void {
  const decl = declaredEntry(resolve(dirArg));
  const routes = routesFacetRefusal(decl);
  if (routes) {
    throw new Error(
      `substrat push --check refused: ${routes}\n` +
        '  `substrat push` asks the control plane and uploads the facet when it ships one. ' +
        'Otherwise remove substrat.entry.routesFacet, run `substrat entry`, commit the result, then push again.',
    );
  }
  const broker = supervisedBrokerRefusal(decl);
  if (broker) {
    throw new Error(
      `substrat push --check refused: ${broker}\n` +
        '  `substrat push` asks the control plane and uploads the facet when it ships one. ' +
        'Otherwise remove substrat.entry.broker, run `substrat entry`, commit the result, then push again.',
    );
  }
  // The same opt-in of an entry written by hand, whose source `assertGeneratedEntryCurrent` has judged by now.
  const byHand = decl === undefined && declaresSupervisedScopes(dirArg);
  const why = byHand ? supervisedScopesRefusal({ scopes: 'new-supervised' }, HAND_WRITTEN_SCOPES) : supervisedScopesRefusal(decl);
  if (!why) return;
  throw new Error(
    `substrat push --check refused: ${why}\n` +
      '  `substrat push` asks the control plane and uploads the facet when it ships one. ' +
      `Otherwise remove ${byHand ? 'substrat.handWrittenEntry' : 'substrat.entry.scopes, run `substrat entry`'}, commit the result, then push again.`,
  );
}

const TRUTHY = /^(1|true|yes)$/i;
const FALSY = /^(0|false|no)?$/i;

/** The opt-in's two spellings, named once for the help text, the refusal and the tests. */
export const REQUIRE_GENERATED_ENTRY_FLAG = '--require-generated-entry';
export const REQUIRE_GENERATED_ENTRY_ENV = 'SUBSTRAT_REQUIRE_GENERATED_ENTRY';

/**
 * Has this push opted in to refusing a hand-written entry (#3525): the flag, or
 * `SUBSTRAT_REQUIRE_GENERATED_ENTRY` set to `1`, `true` or `yes` (any case). Off by default, and
 * that default is the point: an app laid before the template moved keeps its hand-written entry
 * and pushes as it always did. Any other non-empty value is warned about rather than read as no,
 * because a CI job that meant yes would otherwise get the permissive default without a word.
 */
export function generatedEntryRequired(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = console.error,
): boolean {
  if (argv.includes(REQUIRE_GENERATED_ENTRY_FLAG)) return true;
  const value = (env[REQUIRE_GENERATED_ENTRY_ENV] ?? '').trim();
  if (TRUTHY.test(value)) return true;
  if (!FALSY.test(value)) {
    warn(
      `⚠ ${REQUIRE_GENERATED_ENTRY_ENV}=${value} is not one of 1/true/yes or 0/false/no — read as no, so a hand-written entry is still pushed`,
    );
  }
  return false;
}

/**
 * The opt-in half of #3525's last box: with {@link generatedEntryRequired} on, a deployable
 * vertical whose worker entry is not generated is refused, naming the remedy. Nothing changes for
 * a push that does not opt in, and the platform build judges nothing here either.
 *
 * Judged only when there is something to deploy: a deploy config (`substrat.runtimeNeeds`, or an
 * authored `wrangler.jsonc`) naming an entry. A tree with none is the push's own refusal, in its
 * own words. A project that declares `substrat.entry` is generated: whether that entry is current,
 * and whether it is the file the push deploys, is {@link assertGeneratedEntryCurrent}'s, which
 * runs on every push whatever this says.
 *
 * Resolves to the line to print when the entry is generated, undefined when the policy is off or
 * there is nothing to judge; throws an `Error` naming the remedy when the entry is hand-written.
 */
export function assertEntryGeneratedIfRequired(dirArg: string, required: boolean): string | undefined {
  if (!required) return undefined;
  const dir = resolve(dirArg);
  const cfg = deployConfigIfAny(dir);
  const main = cfg?.main;
  if (typeof main !== 'string' || main.length === 0) return undefined;
  if (declaredEntry(dir) !== undefined) return `✓ ${main} is generated (substrat.entry), as ${REQUIRE_GENERATED_ENTRY_FLAG} requires`;
  throw new Error(
    `substrat push refused: ${REQUIRE_GENERATED_ENTRY_FLAG} is set (or ${REQUIRE_GENERATED_ENTRY_ENV}), and this app's worker entry is written by hand.\n` +
      `  ✗ ${main} is the entry it deploys, and package.json declares no substrat.entry to generate it from (D-76).\n` +
      '  Remedy, in this order (`substrat entry` refuses while either of steps 2 and 3 is undone):\n' +
      '    1. declare substrat.entry in package.json (out, the model, the operation bags, the owner role: the block\n' +
      '       a new `npm create substrat` project declares is the shape), and add @substrat-run/model-emit as a devDependency;\n' +
      `    2. move what ${main} does by hand into the modules substrat.entry names (routes, door, host), then delete ${main};\n` +
      "    3. point substrat.runtimeNeeds.entry (or wrangler.jsonc's main) at substrat.entry.out;\n" +
      '    4. run `substrat entry`, commit the result, and push again.\n' +
      `  Without ${REQUIRE_GENERATED_ENTRY_FLAG}, a hand-written entry is still pushed.`,
  );
}

/** What the platform build found of a declared entry: the line for its log, and the refusal, if any. */
export interface EntryVerdict {
  readonly line: string;
  /** The sentence the release is refused with (D-76), or null when the entry is current. */
  readonly refusal: string | null;
}

/**
 * The platform build's half of the check (#3525, D-76): the same re-emit `substrat entry --check`
 * makes, by the model-emit the project pins, held to the file the revision carries (`read`, the
 * committed blob in the build container) rather than whatever a build step wrote beside it. The
 * build runner calls it beside `checkSurface`, so a release from `substrat push` and the studio's
 * **Build release** is refused alike, whichever CLI or none checked it first.
 *
 * Undefined for a project that declares no `substrat.entry`: an app laid before the template moved
 * keeps its hand-written entry, and nothing here refuses one, unless it opts in to both scope forms
 * (`substrat.handWrittenEntry`, {@link handWrittenVerdict}). A declared entry the revision does not
 * carry is refused by name, before anything is imported. A declared entry that cannot be re-emitted
 * (no model-emit pinned, a declaration its modules do not bear out) is refused too, since nobody can
 * say what it should hold. Never throws `CannotRun`.
 */
export async function entryVerdict(
  dirArg: string,
  read: RevisionReader,
  options: { readonly scopeFacets?: boolean; readonly routesFacets?: boolean; readonly platformHost?: boolean; readonly platformSettings?: Readonly<Record<string, string>> } = {},
): Promise<EntryVerdict | undefined> {
  const dir = resolve(dirArg);
  const byHand = handWrittenVerdict(dir, options);
  if (byHand) return byHand;
  const decl = declaredEntry(dir);
  if (decl === undefined) return undefined;
  // A platform whose build service and control plane are not set alike (`platformSettings`, said by the builder, one
  // sentence for each switch that differs) refuses only the app that declares what that switch decides: supervised
  // scopes and a supervised broker (SCOPE_FACETS), the routes facet (ROUTES_FACETS), the platform's host (PLATFORM_HOST).
  // The operator's instruction is in the log line; the author is told it is not theirs to change.
  const declared: ReadonlyArray<readonly [string, boolean]> = [
    ['SCOPE_FACETS', Boolean(supervisedScopesRefusal(decl) || supervisedBrokerRefusal(decl))],
    ['ROUTES_FACETS', Boolean(routesFacetRefusal(decl))],
    ['PLATFORM_HOST', decl.platformHost !== undefined],
  ];
  for (const [name, declares] of declared) {
    const sentence = options.platformSettings?.[name];
    if (declares && sentence) {
      return {
        line: `entry: refused\n  ✗ the platform's own settings differ: ${sentence}`,
        refusal:
          "this platform's build service is not set up to build the form of release this app declares. That is a setting of the " +
          'platform, and nothing in the app changes it: the platform\'s operator has to, and then the push can be made again.',
      };
    }
  }
  // RFC §6.4: the platform's own host as the main module rides a switch of its own (`platformHost`), as a
  // push asks the plane for it apart from the routes facet. First, since such an entry declares the facets too.
  if (!options.platformHost && decl.platformHost !== undefined) {
    return {
      line: 'entry: refused\n  ✗ substrat.entry.platformHost is true, and this build is not told the platform uploads it',
      refusal:
        "the release runs on the platform's own host, and this build is not told the platform uploads one. " +
        "If the platform you push to does ship it, that is a setting of the platform's build service (PLATFORM_HOST), not a fault in the app: tell the platform's operator. " +
        'If it does not ship it yet, remove substrat.entry.platformHost, run `substrat entry`, commit the result and push again.',
    };
  }
  // Before the re-emit: a supervised entry is refused however current it is, unless the build is told
  // the plane it hands the release to uploads the facet with its loader (`scopeFacets`, the builder's
  // switch, off by default). Told so, it is judged like any declared entry (#3466).
  // #3466: the broker's facet rides the same switch, so a build not told the plane ships facets refuses it too.
  // 25d A: the routes facet rides a switch of its own (`routesFacets`, the builder's `ROUTES_FACETS`, set in no environment).
  const routesFacet = options.routesFacets ? null : routesFacetRefusal(decl);
  if (routesFacet) {
    return {
      line: 'entry: refused\n  ✗ substrat.entry.routesFacet is true, and this build is not told the platform ships it',
      refusal: `the release's worker entry runs its routes in their facet: ${routesFacet} If the platform you push to does ship it, that is a setting of the platform's build service (ROUTES_FACETS), not a fault in the app: tell the platform's operator. If it does not ship it yet, remove substrat.entry.routesFacet, run \`substrat entry\`, commit the result and push again.`,
    };
  }
  const brokerSupervised = options.scopeFacets ? null : supervisedBrokerRefusal(decl);
  if (brokerSupervised) {
    return {
      line: 'entry: refused\n  ✗ substrat.entry.broker is "supervised", and this build is not told the platform ships it',
      refusal: `the release's worker entry serves its broker through the supervisor: ${brokerSupervised} Remove substrat.entry.broker, run \`substrat entry\`, commit the result and push again.`,
    };
  }
  const supervised = options.scopeFacets ? null : supervisedScopesRefusal(decl);
  if (supervised) {
    return {
      line: `entry: refused\n  ✗ substrat.entry.scopes is "${decl.scopes}", and this build is not told the platform ships it`,
      refusal: `the release's worker entry serves its scopes through the supervisor: ${supervised} Remove substrat.entry.scopes, run \`substrat entry\`, commit the result and push again.`,
    };
  }
  const fix = (file: string) =>
    `Fix: in the app's directory run \`substrat entry\`, which re-emits ${file} from substrat.entry with the ` +
    `${MODEL_EMIT} the app pins. Commit the result and push again.`;
  if (typeof decl.out === 'string' && read(decl.out) === undefined) {
    const refusal =
      `the release's worker entry is not what its declarations render (D-76). ${decl.out} is not in the revision, and ` +
      `package.json substrat.entry declares it: a missing file is a difference. ${fix(decl.out)}`;
    return { line: `entry (D-76): refused\n  ✗ ${decl.out} is not in the revision`, refusal };
  }
  let result: EntryResult;
  try {
    result = await emitEntry(dir, { check: true, read });
  } catch (err) {
    if (!(err instanceof CannotRun)) throw err;
    const why = err.message.replace(/\n\s*/g, ' ');
    return {
      line: `entry (D-76): refused\n  ✗ ${why}`,
      refusal:
        `the release's worker entry cannot be re-emitted from its declarations (D-76): ${why} ` +
        "Run `substrat entry --check` in the app's directory to see the same.",
    };
  }
  if (result.status === 'clean') return { line: `entry (D-76): held\n  ${formatEntryResult(result)}`, refusal: null };
  const by = `${MODEL_EMIT}${result.version ? ` ${result.version}` : ''}`;
  const d = result.diff!;
  return {
    line: `entry (D-76): refused\n  ✗ ${result.out} differs from what ${by} renders, first at line ${d.line}`,
    refusal:
      `the release's worker entry is not what its declarations render (D-76). ${result.out} is not what ${by} renders ` +
      `from substrat.entry, first at line ${d.line}: the revision has ${d.committed === null ? 'nothing there' : JSON.stringify(d.committed)} ` +
      `where re-emitting gives ${d.emitted === null ? 'nothing' : JSON.stringify(d.emitted)}. ${fix(result.out)}`,
  };
}

/** The one line the command prints for `result`. */
export function formatEntryResult(result: EntryResult): string {
  const by = `${MODEL_EMIT}${result.version ? ` ${result.version}` : ''}`;
  switch (result.status) {
    case 'written':
      return `✓ wrote ${result.out} (rendered by ${by})`;
    case 'unchanged':
      return `✓ ${result.out} is up to date (rendered by ${by})`;
    case 'clean':
      return `✓ ${result.out} matches its declarations (rendered by ${by})`;
    case 'drifted':
      return (
        `✗ ${result.out} has drifted: the declarations no longer match it, or it was edited by hand.\n` +
        '  Run `substrat entry` and commit the diff.'
      );
  }
}
