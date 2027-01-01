#!/usr/bin/env tsx
/**
 * The worker-entry checkpoint (#3378, D-76): a vertical's `runtimeNeeds.entry`, emitted from
 * its declarations instead of written beside them.
 *
 * This file is the repo entry point: it finds the verticals that opted in, loads the model and
 * provision modules their `package.json` names, refuses a declaration those modules do not bear
 * out, and writes or diffs the artifact. The rendering lives in `@substrat-run/model-emit` as
 * `renderEntry`, beside `renderClient`, as the last link of the same chain: the entry is mounted
 * from the operations `spec/model.ts` declares and the modules `substrat.permissions` names,
 * which are the declarations the client, the surface and the migrations come from.
 *
 * ## Opting in
 *
 * ```json
 * "substrat": {
 *   "permissions": "src/provision.ts",
 *   "entry": {
 *     "out": "src/worker.generated.ts",
 *     "model": "spec/model.ts",
 *     "operations": "todoOperations",
 *     "ownerRole": "admin",
 *     "join": "todo/join",
 *     "world": "src/world.ts",
 *     "document": "src/api.ts",
 *     "routes": "src/export-routes.ts",
 *     "door": "src/door.ts",
 *     "host": "src/host.ts",
 *     "services": "todo:services"
 *   },
 *   "runtimeNeeds": { "entry": "src/worker.generated.ts", … }
 * }
 * ```
 *
 * `docs/architecture/generated-entry.md` says what each field does and what the entry covers.
 *
 *   pnpm lint:entry            re-emit every opted-in entry
 *   pnpm lint:entry --check    CI: exit 1 if an emitted entry has drifted
 *
 * Exit codes follow boundary-lint's: 0 = fine, 1 = drift, 2 = cannot run.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EntryEmitError, renderEntry, type EntryOperationsImport } from '../packages/model-emit/src/emit-entry.js';
import { deployedEntryOf, entryWarnings } from '../packages/boundary-lint/dist/index.js';
import { foldDependencies } from '../packages/contracts/dist/index.js';
import { packageJson } from '../packages/create-substrat/project-files.js';
import { templates } from './template-sync.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');

/** Exit 2: the tool cannot do its job. Always names the remedy. */
function cannot(message: string): never {
  console.error(`entry-emit: ${message}\n`);
  process.exit(2);
}

interface EntryDeclaration {
  out?: string;
  model?: string | string[];
  operations?: string | string[];
  ownerRole?: string;
  join?: string;
  world?: string;
  document?: string;
  attachments?: boolean;
  routes?: string;
  door?: string;
  host?: string;
  /** A module exporting `mcpAppRoutes(c)`, the register of the person's other apps at /api/mcp (#4532). */
  mcpApps?: string;
  /** `true`: mount the module `substrat.connectors` names, the providers the app defines itself (#3525). */
  connectors?: true;
  services?: string;
  people?: { resolve?: string; profile?: string };
  refreshTokens?: boolean;
  /**
   * Open sign-up (#3378): the role a newcomer is given, the operation saying whom it is open to
   * (#4578), the operation making their record, and the
   * declared setting each install opens or closes it with.
   */
  signUp?: { role?: string; admits?: string; record?: string; setting?: string };
  /**
   * `"supervised"`: the scope class is the platform's supervisor and the vertical's scope code its
   * facet (#3466, Track B), for fresh scopes only. Absent: the scope class as one object.
   */
  scopes?: 'supervised' | 'new-supervised';
  /** `"supervised"`: the broker through the supervisor too (#3466), only beside `scopes`; a local run's only. */
  broker?: 'supervised';
  /** The app's routes in their facet (scope-facets.md §9): rendered by the CLI's `emitEntry` (below). */
  routesFacet?: true;
  /** The platform's own host as the release's main module (RFC §6.4): rendered by the CLI's `emitEntry` too. */
  platformHost?: true;
}

interface Pkg {
  substrat?: {
    name?: string;
    slug?: string;
    permissions?: string;
    connectors?: unknown;
    calls?: string[];
    people?: { master?: string; ttlSeconds?: number };
    /** D-89: one entry per app this one depends on, folded into `calls` and `people` as a push folds it. */
    dependencies?: unknown;
    entry?: EntryDeclaration;
    runtimeNeeds?: { entry?: string; scopeStores?: unknown[] };
    /** #4395: the declared browser client, whose committed file the entry serves. */
    client?: unknown;
  };
}

const list = (v: string | string[] | undefined): string[] => (v === undefined ? [] : typeof v === 'string' ? [v] : v);
const toPosix = (p: string) => p.split('\\').join('/');

/** The import specifier the emitted file uses for `file`, both relative to the vertical. */
function specifierFor(out: string, file: string): string {
  const rel = toPosix(relative(dirname(out), file)).replace(/\.ts$/, '.js');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/**
 * The contracts a vertical's `model.json` uses as the person (D-89 part C), or the reason it cannot be
 * read, so a refusal names that and not a missing dependency.
 */
function personContracts(dir: string): string[] | { problem: string } {
  const file = join(dir, 'model.json');
  if (!existsSync(file)) return [];
  try {
    const model = JSON.parse(readFileSync(file, 'utf8')) as { uses?: Record<string, { as?: string }> };
    return Object.entries(model.uses ?? {}).filter(([, use]) => use?.as === 'person').map(([contract]) => contract);
  } catch (e) {
    return { problem: `${file} is not valid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
}

async function load(rel: string, dir: string, field: string, file: string): Promise<Record<string, unknown>> {
  if (!/\.ts$/.test(file) || file.startsWith('/') || file.includes('..')) {
    cannot(`${rel}: ${field} names ${file}; name a .ts file inside the vertical`);
  }
  const path = join(dir, file);
  if (!existsSync(path)) cannot(`${rel}: ${field} names ${file}, which does not exist`);
  try {
    return (await import(pathToFileURL(path).href)) as Record<string, unknown>;
  } catch (err) {
    cannot(`${rel}: ${file} would not import.\n  ${(err as Error).message}\n  Remedy: build the workspace first (pnpm build).`);
  }
}

/**
 * One opted-in vertical. `dir` is where its modules are loaded from and `outDir` where the entry
 * is written and compared; they differ only for the scaffold template.
 */
const opted: { rel: string; dir: string; outDir: string; name: string; pkg: Pkg; decl: EntryDeclaration }[] = [];
for (const group of ['demos', 'apps']) {
  const groupDir = join(ROOT, group);
  if (!existsSync(groupDir)) continue;
  for (const n of readdirSync(groupDir).sort()) {
    const dir = join(groupDir, n);
    if (!statSync(dir).isDirectory()) continue;
    const pkgPath = join(dir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as Pkg;
    const decl = pkg.substrat?.entry;
    if (decl) opted.push({ rel: `${group}/${n}`, dir, outDir: dir, name: pkg.substrat?.name ?? `${group}/${n}`, pkg, decl });
  }
}

// The scaffold template (#3524). It has no package.json of its own: `create-substrat` writes one
// from `packageJson(name)`, so the declaration is read there. It is not a workspace member either,
// so its modules are loaded from the copy `template-sync` materializes into packages/template-check,
// where `@substrat-run/*` resolves, and the entry is written back into the template. The header
// names `bikeshop`, which `create-substrat` replaces with the project's name, as `substrat entry`
// in the scaffold would write it.
// Every template `npm create substrat` writes (`templates()`): the sample, and the blank one (#4590).
for (const t of templates()) {
  const pkg = JSON.parse(packageJson(t.name, t.kind)) as Pkg;
  const decl = pkg.substrat?.entry;
  // A template that declares no entry is not skipped: its generated entry is the file this tool exists to hold.
  if (!decl) cannot(`${t.rel}: the package.json create-substrat writes for it declares no \`substrat.entry\``);
  opted.push({ rel: t.rel, dir: t.dir, outDir: join(ROOT, t.rel), name: t.name, pkg, decl });
}

if (opted.length === 0) {
  cannot(
    'no vertical declares `substrat.entry` in its package.json.\n' +
      '  demos/todo is expected to — a checkpoint that checks nothing must never print a green light.',
  );
}

const drifted: string[] = [];
for (const { rel, dir, outDir, name, pkg, decl } of opted) {
  const s = pkg.substrat!;
  // Declared and acted on by nothing: a misspelt key, or connectors the entry does not mount. The CLI warns from the same list.
  for (const w of entryWarnings(dir, s)) console.error(`entry-emit: ⚠ ${rel}: ${w}`);
  for (const field of ['out', 'model', 'operations', 'ownerRole'] as const) {
    if (!decl[field] || (Array.isArray(decl[field]) && decl[field].length === 0)) {
      cannot(`${rel}: substrat.entry is missing \`${field}\``);
    }
  }
  const out = decl.out!;
  if (!/^src\/[A-Za-z0-9_/-]+\.generated\.ts$/.test(out)) {
    cannot(`${rel}: substrat.entry.out is ${out}; an emitted entry is a src/*.generated.ts file (the generated-file marks)`);
  }
  // The emitted file is only the entry if the push deploys it: a second, hand-written entry
  // beside it would be what runs, and the generated one a reviewed file nobody executes.
  // What `substrat push` deploys: `runtimeNeeds.entry`, else an authored wrangler.jsonc's `main`.
  const deployed = deployedEntryOf(outDir, s);
  if (deployed !== out) {
    cannot(
      `${rel}: the entry substrat push deploys is ${deployed}, not ${out}.\n` +
        '  Remedy: point substrat.runtimeNeeds.entry (or, with no runtimeNeeds, wrangler.jsonc\'s main) at the emitted file.',
    );
  }
  if (existsSync(join(outDir, 'src', 'worker.ts'))) {
    cannot(`${rel}: has both src/worker.ts and an emitted entry.\n  Remedy: delete src/worker.ts; one entry is the vertical's, and it is the generated one.`);
  }
  if (!s.permissions) cannot(`${rel}: substrat.entry needs substrat.permissions, the provision module the host is built from`);

  // ── The provision module: what the host registers and seats.
  const provision = await load(rel, dir, 'substrat.permissions', s.permissions);
  if (!Array.isArray(provision.MODULES) || provision.MODULES.length === 0) {
    cannot(`${rel}: ${s.permissions} exports no non-empty MODULES`);
  }
  if (!Array.isArray(provision.ROLES)) cannot(`${rel}: ${s.permissions} exports no ROLES`);
  if (!provision.permissions || typeof provision.permissions !== 'object') {
    cannot(`${rel}: ${s.permissions} exports no permissions (definePermissions(...))`);
  }
  if ('envSpec' in provision && !Array.isArray(provision.envSpec)) {
    cannot(`${rel}: ${s.permissions} exports an envSpec that is not a list`);
  }
  const roles = (provision.ROLES as { key: string }[]).map((r) => r.key);
  if (!roles.includes(decl.ownerRole!)) {
    cannot(`${rel}: substrat.entry.ownerRole is '${decl.ownerRole}', which no role in ${s.permissions} defines (${roles.join(', ')})`);
  }

  // ── The operations, resolved to the model module that exports each bag.
  const models = list(decl.model);
  const loaded: { file: string; exports: Record<string, unknown> }[] = [];
  for (const m of models) loaded.push({ file: m, exports: await load(rel, dir, 'substrat.entry.model', m) });
  const imports = new Map<string, string[]>();
  const operations: Record<string, { input?: { shape?: Record<string, unknown> } }> = {};
  for (const bag of list(decl.operations)) {
    const hits = loaded.filter((m) => bag in m.exports);
    if (hits.length === 0) cannot(`${rel}: ${models.join(' + ')} exports no \`${bag}\``);
    if (hits.length > 1) cannot(`${rel}: \`${bag}\` is exported by ${hits.map((h) => h.file).join(' and ')}; name it in one`);
    const value = hits[0]!.exports[bag];
    if (!value || typeof value !== 'object') cannot(`${rel}: \`${bag}\` is not a bag of declared operations`);
    for (const [name, op] of Object.entries(value as Record<string, unknown>)) {
      if (name in operations) cannot(`${rel}: '${name}' appears in two operation bags; bind it in one`);
      operations[name] = op as (typeof operations)[string];
    }
    const spec = specifierFor(out, hits[0]!.file);
    imports.set(spec, [...(imports.get(spec) ?? []), bag]);
  }

  if (decl.join !== undefined) {
    const op = operations[decl.join];
    if (!op) cannot(`${rel}: substrat.entry.join names '${decl.join}', which ${list(decl.operations).join(' + ')} does not declare`);
    const keys = Object.keys(op.input?.shape ?? {});
    if (keys.length !== 1 || keys[0] !== 'displayName') {
      cannot(`${rel}: '${decl.join}' takes { ${keys.join(', ')} }; the door joins a person with { displayName } only`);
    }
  }
  for (const [field, name] of [['world', 'WORLD'], ['document', 'API_DOCUMENT']] as const) {
    const file = decl[field];
    if (file === undefined) continue;
    const mod = await load(rel, dir, `substrat.entry.${field}`, file);
    if (!(name in mod)) cannot(`${rel}: substrat.entry.${field} names ${file}, which exports no ${name}`);
  }
  // The vertical's own routes (#3523): a module the entry imports, so it must hold the export the
  // entry calls. Its signature is the compiler's to judge, against the `Env` and `EntryRoutes` the
  // entry exports; this only refuses a name that would fail at import.
  if (decl.routes !== undefined) {
    if (decl.routes === out) cannot(`${rel}: substrat.entry.routes names the emitted entry itself; name the module of the vertical's own routes`);
    const mod = await load(rel, dir, 'substrat.entry.routes', decl.routes);
    if (typeof mod.mountRoutes !== 'function') {
      cannot(`${rel}: substrat.entry.routes names ${decl.routes}, which exports no mountRoutes function`);
    }
  }

  // The vertical's own door options (#3524): spread into `workerDoor`, so the module must export
  // them. What they are is the compiler's to judge, against the `EntryDoor` the entry exports.
  if (decl.door !== undefined) {
    if (decl.door === out) cannot(`${rel}: substrat.entry.door names the emitted entry itself; name the module of the vertical's door options`);
    const mod = await load(rel, dir, 'substrat.entry.door', decl.door);
    if (!mod.DOOR || typeof mod.DOOR !== 'object') {
      cannot(`${rel}: substrat.entry.door names ${decl.door}, which exports no DOOR object`);
    }
  }

  // A declaration the host itself carries (#3524), on every host the entry builds.
  if (decl.host !== undefined) {
    if (decl.host === out) cannot(`${rel}: substrat.entry.host names the emitted entry itself; name the module that configures the host`);
    const mod = await load(rel, dir, 'substrat.entry.host', decl.host);
    if (typeof mod.configureHost !== 'function') {
      cannot(`${rel}: substrat.entry.host names ${decl.host}, which exports no configureHost function`);
    }
  }

  // The master half of the MCP chain (#4532, D-96 step 6): the register of the person's other apps.
  if (decl.mcpApps !== undefined) {
    if (decl.mcpApps === out) cannot(`${rel}: substrat.entry.mcpApps names the emitted entry itself; name the module that exports mcpAppRoutes`);
    const mod = await load(rel, dir, 'substrat.entry.mcpApps', decl.mcpApps);
    if (typeof mod.mcpAppRoutes !== 'function') {
      cannot(`${rel}: substrat.entry.mcpApps names ${decl.mcpApps}, which exports no mcpAppRoutes function`);
    }
  }

  // The app's own connectors (#3525), from the module a push reads their declarations from.
  let connectors: string | undefined;
  if (decl.connectors !== undefined) {
    if (decl.connectors !== true) cannot(`${rel}: substrat.entry.connectors is true or absent; the module is the one substrat.connectors names`);
    if (typeof s.connectors !== 'string' || !s.connectors) cannot(`${rel}: substrat.entry.connectors mounts the module substrat.connectors names, and it names none`);
    const mod = await load(rel, dir, 'substrat.connectors', s.connectors);
    if (typeof (mod.connectors as { declarations?: unknown } | undefined)?.declarations !== 'function') {
      cannot(`${rel}: substrat.connectors names ${s.connectors}, which exports no connectors (defineConnectors(...))`);
    }
    connectors = specifierFor(out, s.connectors);
  }

  // The vertical's service accounts (#3524): one per role the provision module exports as
  // SERVICE_ROLES, each a role it defines, recorded under the declared key.
  if (decl.services !== undefined) {
    if (typeof decl.services !== 'string' || !decl.services.trim()) {
      cannot(`${rel}: substrat.entry.services is the key the service accounts are recorded under; name one`);
    }
    const services = provision.SERVICE_ROLES;
    if (!Array.isArray(services) || services.length === 0 || !services.every((r) => typeof r === 'string')) {
      cannot(`${rel}: substrat.entry.services needs ${s.permissions} to export SERVICE_ROLES, a non-empty list of role keys`);
    }
    const unknown = (services as string[]).filter((r) => !roles.includes(r));
    if (unknown.length) cannot(`${rel}: SERVICE_ROLES names ${unknown.join(', ')}, which no role in ${s.permissions} defines`);
    if ((services as string[]).includes(decl.ownerRole!)) cannot(`${rel}: SERVICE_ROLES names the owner's role '${decl.ownerRole}'; a service account is never a person`);
  }

  // The person contract (#3161, K-63). A dependent's master and ttl are the push's own
  // `substrat.people`, so the entry and the deploy manifest read one declaration; the entry adds the
  // master's resolve operation and the provision module's role map. A master keeps refresh tokens so
  // its routes can call another app as the person, which only means something if it calls one.
  // Target §3: `substrat.dependencies` folds into `calls` and `people` here as at push and in the CLI's
  // own entry (`packages/cli/src/entry.ts`), so the entry reads the same master whichever spelling the app wrote.
  const folded = foldDependencies({ dependencies: s.dependencies, calls: s.calls, people: s.people });
  if (folded.problems.length > 0) cannot(`${rel}: substrat.dependencies cannot be read: ${folded.problems.join('; ')}`);
  const calls = (folded.calls ?? []) as string[];
  const declaredPeople = folded.people as { master?: string; ttlSeconds?: number } | undefined;
  let people: { master: string; resolve: string; profile?: string; ttlSeconds?: number } | undefined;
  if (decl.people !== undefined) {
    if (!decl.people || typeof decl.people.resolve !== 'string' || !decl.people.resolve) {
      cannot(`${rel}: substrat.entry.people names the master's resolve operation: { "resolve": "<master>/resolve-person" }`);
    }
    const master = declaredPeople?.master;
    if (typeof master !== 'string') {
      cannot(
        `${rel}: substrat.entry.people takes its master from the people of a substrat.dependencies entry, which none declares.\n` +
          '  Remedy: add "people": {} to the substrat.dependencies entry naming the app this one takes its people from: [{ "app": "<slug>", "people": {} }].',
      );
    }
    if (!calls.includes(master)) cannot(`${rel}: substrat.dependencies takes its people from '${master}', which no entry names; asking it is a peer call`);
    if (typeof provision.rolesFromMaster !== 'function') {
      cannot(`${rel}: substrat.entry.people needs ${s.permissions} to export rolesFromMaster, the master's role keys mapped onto this vertical's own`);
    }
    // K-63: the master's profile operation, when the platform is to keep each person's name.
    const profile = decl.people.profile;
    if (profile !== undefined && (typeof profile !== 'string' || !profile)) {
      cannot(`${rel}: substrat.entry.people.profile names the master's profile operation: { "profile": "<master>/person-profile" }, or is absent`);
    }
    const ttlSeconds = declaredPeople!.ttlSeconds;
    people = {
      master,
      resolve: decl.people.resolve,
      ...(profile !== undefined ? { profile } : {}),
      ...(ttlSeconds !== undefined ? { ttlSeconds } : {}),
    };
  } else if (declaredPeople !== undefined) {
    cannot(
      `${rel}: a substrat.dependencies entry takes this app's people from another app, but substrat.entry does not.\n` +
        '  Remedy: declare substrat.entry.people: { "resolve": "<master>/resolve-person" }, so the entry lets people in as the master answers.',
    );
  }
  // D-96, as the CLI reads it (`packages/cli/src/entry.ts`): an app that owns its people takes a call
  // made for one of them from an app its modules delegate to on the `peer` channel. The door asks that
  // app which client it is, which is a peer call.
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
    cannot(`${rel}: ${s.permissions} delegates to '${unasked}' on the peer channel, and substrat.dependencies does not name it: asking which client it is is a peer call`);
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
    cannot(`${rel}: ${s.permissions} delegates to '${mcpUnasked}' on the mcp channel, and substrat.dependencies does not name it: asking which client it is is a peer call`);
  }
  if (decl.refreshTokens !== undefined) {
    if (decl.refreshTokens !== true) cannot(`${rel}: substrat.entry.refreshTokens is true or absent`);
    // D-89 part C: a contract the model uses as the person is called as them, through the install it is bound to.
    const person = calls.length === 0 ? personContracts(dir) : [];
    if (!Array.isArray(person)) cannot(`${rel}: substrat.entry.refreshTokens: ${person.problem}`);
    else if (calls.length === 0 && person.length === 0) {
      cannot(`${rel}: substrat.entry.refreshTokens keeps a session's token so a route can call another app as the person, and neither substrat.dependencies names an app nor model.json uses a contract as the person`);
    }
  }

  // Open sign-up (#3378): a role the provision module defines, never the owner's or a service
  // account's, for a vertical that owns its people; and a record operation it declares, taking no input.
  let signUp: { role: string; admits?: string; record?: string; setting?: string } | undefined;
  if (decl.signUp !== undefined) {
    const { role, admits, record, setting } = decl.signUp ?? {};
    if (typeof role !== 'string' || !role) cannot(`${rel}: substrat.entry.signUp names the role a newcomer is given: { "role": "<role>" }`);
    if (!roles.includes(role)) cannot(`${rel}: substrat.entry.signUp gives '${role}', which no role in ${s.permissions} defines (${roles.join(', ')})`);
    if (role === decl.ownerRole) cannot(`${rel}: substrat.entry.signUp gives the owner's role '${role}'; a newcomer never takes the owner seat`);
    if (Array.isArray(provision.SERVICE_ROLES) && (provision.SERVICE_ROLES as unknown[]).includes(role)) {
      cannot(`${rel}: substrat.entry.signUp gives '${role}', a service account's role; a person signing up never holds one`);
    }
    if (decl.people !== undefined) cannot(`${rel}: substrat.entry.signUp: a vertical that takes its people from another app owns none, so it opens no sign-up`);
    // #4578: whom it is open to, the vertical's own operation, run as the newcomer with no input.
    if (admits !== undefined) {
      const op = operations[admits];
      if (!op) cannot(`${rel}: substrat.entry.signUp.admits names '${admits}', which ${list(decl.operations).join(' + ')} does not declare`);
      const keys = Object.keys(op.input?.shape ?? {});
      if (keys.length > 0) cannot(`${rel}: '${admits}' takes { ${keys.join(', ')} }; the door runs a sign-up's admits operation with no input`);
    }
    if (record !== undefined) {
      const op = operations[record];
      if (!op) cannot(`${rel}: substrat.entry.signUp.record names '${record}', which ${list(decl.operations).join(' + ')} does not declare`);
      const keys = Object.keys(op.input?.shape ?? {});
      if (keys.length > 0) cannot(`${rel}: '${record}' takes { ${keys.join(', ')} }; the door runs a sign-up's record operation with no input`);
    }
    // The setting each install opens or closes it with: a key its envSpec declares, and no secret.
    if (setting !== undefined) {
      const declared = Array.isArray(provision.envSpec)
        ? (provision.envSpec as Array<{ key?: unknown; secret?: unknown }>).find((spec) => spec?.key === setting)
        : undefined;
      if (!declared) cannot(`${rel}: substrat.entry.signUp.setting names '${setting}', which no envSpec in ${s.permissions} declares`);
      if (declared.secret === true) cannot(`${rel}: substrat.entry.signUp.setting names '${setting}', a secret; whether sign-up is open is no secret`);
    }
    signUp = { role, ...(admits !== undefined ? { admits } : {}), ...(record !== undefined ? { record } : {}), ...(setting !== undefined ? { setting } : {}) };
  }

  // Track B (#3466): the supervisor serves fresh scopes only, and names its facet's isolate by the
  // app's slug, so a supervised entry needs the slug the push deploys under.
  let supervisor: { app: string; broker?: boolean; newScopesOnly?: boolean } | undefined;
  if (decl.scopes !== undefined) {
    if (decl.scopes !== 'supervised' && decl.scopes !== 'new-supervised') cannot(`${rel}: substrat.entry.scopes is "supervised", "new-supervised" or absent`);
    if (typeof s.slug !== 'string' || !s.slug) cannot(`${rel}: substrat.entry.scopes: "${decl.scopes}" names the facet's isolate by the app, and substrat.slug declares none`);
    supervisor = { app: s.slug, ...(decl.scopes === 'new-supervised' ? { newScopesOnly: true } : {}) };
  }
  // As the CLI reads it (`supervisedBrokerDeclarationRefusal`): only beside supervised scopes, of either spelling.
  if (decl.broker !== undefined) {
    if (decl.broker !== 'supervised') cannot(`${rel}: substrat.entry.broker is "supervised" or absent`);
    if (decl.scopes !== 'supervised' && decl.scopes !== 'new-supervised') {
      cannot(`${rel}: substrat.entry.broker is "supervised", and substrat.entry.scopes is neither "supervised" nor "new-supervised"`);
    }
    supervisor = { ...supervisor, broker: true };
  }

  // K-67 (#3567): an app that declares scope stores calls them from its own routes (`door.storeCall`),
  // and who such a call is for is the platform's switch to say.
  const declaredStores = s.runtimeNeeds?.scopeStores;
  const storeCalls = Array.isArray(declaredStores) && declaredStores.length > 0 && decl.routes !== undefined;

  // #4395: the typed client the release holds, as `substrat entry` reads it (`committedClientSource`).
  const clientConfigs = Array.isArray(s.client) ? s.client : s.client ? [s.client] : [];
  const clientOut = clientConfigs.length === 1 ? (clientConfigs[0] as { out?: unknown }).out : undefined;
  const clientPath = typeof clientOut === 'string' ? join(dir, clientOut) : undefined;
  const client = clientPath !== undefined && existsSync(clientPath) ? readFileSync(clientPath, 'utf8').replace(/\r\n/g, '\n') : undefined;

  // scope-facets.md §9: an entry whose routes run in their facet holds the app's declarations, operations,
  // door and world as data, made by the kernel and vertical-host the app pins. The CLI's `emitEntry` makes
  // them, and it is what `substrat push` and the platform build hold the committed entry to (D-76), so this
  // gate hands such an entry to it rather than render a second way that could part from it.
  if (decl.routesFacet !== undefined || decl.platformHost !== undefined) {
    if (dir !== outDir) cannot(`${rel}: substrat.entry.routesFacet and platformHost are read only for a vertical in the workspace`);
    const { emitEntry, formatEntryResult } = await import('../packages/cli/dist/entry.js');
    let result: Awaited<ReturnType<typeof emitEntry>>;
    try {
      result = await emitEntry(dir, { check });
    } catch (err) {
      cannot(`${rel}: ${(err as Error).message}\n  Remedy: build the workspace first (pnpm build).`);
    }
    if (result.status === 'drifted') drifted.push(`${rel}/${out}`);
    else console.log(`entry-emit: ${rel}: ${formatEntryResult(result)}`);
    continue;
  }

  let content: string;
  try {
    content = renderEntry({
      name,
      sources: ['package.json', ...models, s.permissions],
      provision: specifierFor(out, s.permissions),
      envSpec: 'envSpec' in provision,
      operations: [...imports].map(([from, names]): EntryOperationsImport => ({ from, names })),
      ownerRole: decl.ownerRole!,
      ...(decl.join !== undefined ? { join: decl.join } : {}),
      ...(decl.world !== undefined ? { world: specifierFor(out, decl.world) } : {}),
      ...(decl.document !== undefined ? { document: specifierFor(out, decl.document) } : {}),
      ...(client !== undefined ? { client } : {}),
      ...(decl.attachments ? { attachments: true } : {}),
      ...(decl.routes !== undefined ? { routes: specifierFor(out, decl.routes) } : {}),
      ...(decl.door !== undefined ? { door: specifierFor(out, decl.door) } : {}),
      ...(decl.host !== undefined ? { host: specifierFor(out, decl.host) } : {}),
      ...(decl.mcpApps !== undefined ? { mcpApps: specifierFor(out, decl.mcpApps) } : {}),
      ...(connectors !== undefined ? { connectors } : {}),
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
    });
  } catch (err) {
    if (err instanceof EntryEmitError) cannot(`${rel}: ${err.message}`);
    throw err;
  }

  const artifact = join(outDir, out);
  if (!check) {
    writeFileSync(artifact, content);
    // The materialized copy too, so a typecheck right after this run compiles what was written.
    if (dir !== outDir) writeFileSync(join(dir, out), content);
    console.log(`entry-emit: wrote ${rel}/${out}`);
    continue;
  }
  if (!existsSync(artifact)) {
    cannot(`${rel}/${out} does not exist.\n  A missing artifact is a broken setup, not drift.\n  Remedy: run \`pnpm lint:entry\` and commit the result.`);
  }
  if (readFileSync(artifact, 'utf8') !== content) drifted.push(`${rel}/${out}`);
}

if (check) {
  if (drifted.length) {
    console.error(
      `entry-emit: entry drift in ${drifted.join(', ')}.\n` +
        '  The declarations no longer match the checked-in entry, or the entry was edited by hand.\n' +
        '  Run `pnpm lint:entry` and commit the diff.',
    );
    process.exit(1);
  }
  console.log(`entry-emit: ${opted.length} entr${opted.length === 1 ? 'y' : 'ies'} clean`);
}
