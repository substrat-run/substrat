/**
 * Track B (#3466): an app whose worker entry is written by hand may ship both scope forms.
 *
 * `substrat.handWrittenEntry: { scopes: "new-supervised" }` is that app's `substrat.entry.scopes`: the
 * release carries the scope class as one object and the platform's supervisor beside it, with the app's
 * scope code as the supervisor's facet. Everything the app's own entry does besides stays as it is, its
 * own data classes included. It is a bridge: an app leaves it before its routes run in a facet, which
 * reads the generated entry's declaration (docs/architecture/scope-facets.md §7).
 *
 * A generated entry carries both forms because the emitter wrote it. Here a person did, so what the
 * emitter would have written is read back instead, and a release is refused unless each part is there:
 *
 * - **The scope class is the one the facet runs.** The facet is packaged from the provision module's
 *   `MODULES` and `permissions` alone (`renderScopeFacet`). A `ScopeDO` built from anything more, or
 *   from other modules, would answer differently in a facet, and nothing would say so.
 * - **The supervisor class is the platform's**, loading that facet, under this app's name.
 * - **Every host the entry builds knows both classes.** One that does not would address a moved scope's
 *   old object, which refuses every call. The host class is therefore imported by name and only ever
 *   built, in every file the entry reaches: under any other use, a host could be built unseen.
 * - **The built module exports both classes**, whatever the source reads like.
 *
 * Read off the source's syntax and never run, so `substrat push` can refuse before it uploads. One
 * spelling of each part is taken, the one the documentation shows, and anything else is refused with
 * it: a shape this cannot read is not one it can vouch for. Relative imports are followed. Declared
 * packages are not, and an import that is neither is refused.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { deployedEntryOf } from '@substrat-run/boundary-lint';
import { SUPERVISED_SCOPE_CLASS } from '@substrat-run/contracts';
import { build } from 'esbuild';
import { supervisedScopesRefusal, type EntryVerdict } from './entry.js';
import { isTypeOnly, parseSource, scanOutboundHosts } from './outbound-scan.js';
import { resolveRelative, SOURCE_EXTENSIONS } from './schedule-sweeper.js';

/** Where the declaration is written, as every refusal names it. */
export const HAND_WRITTEN_SCOPES = 'substrat.handWrittenEntry.scopes';
const ADAPTER = '@substrat-run/adapter-cloudflare';
const HOST_CLASS = 'CloudflareScopeHost';
const SCOPE_CLASS = 'ScopeDO';
const SCOPE_BINDING = 'SCOPE';

interface Substrat {
  slug?: unknown;
  permissions?: unknown;
  entry?: unknown;
  handWrittenEntry?: unknown;
  runtimeNeeds?: { entry?: unknown };
}

/** The project's `substrat` block, or an empty one when package.json is absent or does not parse: the command's own reading refuses that. */
function substratOf(dir: string): Substrat {
  try {
    return (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { substrat?: Substrat }).substrat ?? {};
  } catch {
    return {};
  }
}

/** Why `substrat.handWrittenEntry` cannot be read, or null when it is absent or well formed. */
export function handWrittenEntryRefusal(s: Substrat): string | null {
  const decl = s.handWrittenEntry;
  if (decl === undefined) return null;
  if (s.entry !== undefined) {
    return (
      'package.json declares both substrat.entry and substrat.handWrittenEntry: the first says the worker entry is generated, the second that it is written by hand.\n' +
      '  Remedy: keep substrat.entry, and declare substrat.entry.scopes: "new-supervised" there for both scope forms.'
    );
  }
  const keys = decl !== null && typeof decl === 'object' && !Array.isArray(decl) ? Object.keys(decl) : [];
  const other = keys.filter((k) => k !== 'scopes');
  if (other.length > 0) {
    return (
      `substrat.handWrittenEntry holds ${other.map((k) => `\`${k}\``).join(', ')}, and \`scopes\` is the only key it takes: everything else a facet release can carry is read from a generated entry.\n` +
      '  Remedy: remove it, or generate the entry (substrat.entry, https://substrat.net/reference/cli#entry).'
    );
  }
  if ((decl as { scopes?: unknown } | null)?.scopes !== 'new-supervised') {
    return (
      `${HAND_WRITTEN_SCOPES} is "new-supervised" and nothing else: the release keeps the scope class its scopes run in, and carries the supervisor beside it.\n` +
      `  Remedy: write "handWrittenEntry": { "scopes": "new-supervised" }, or remove substrat.handWrittenEntry.`
    );
  }
  return null;
}

/** The packages the app at `dir` declares, by name. */
function declaredPackages(dir: string): Set<string> {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, Record<string, unknown> | undefined>;
  return new Set(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((k) => Object.keys(pkg[k] ?? {})));
}

type Node = Record<string, unknown> & { type: string };

/** Where a name is declared: a source file and the name there, or a package and the name it exports. */
interface Origin {
  readonly file: string;
  readonly name: string;
}
const same = (a: Origin | null, b: Origin | null) => a !== null && b !== null && a.file === b.file && a.name === b.name;
const fromAdapter = (at: Origin | null, name: string) => at !== null && at.file === ADAPTER && at.name === name;

/** An expression without what only the type checker reads: `x as T`, `x satisfies T`, `x!`. */
function bare(node: Node | null | undefined): Node | null {
  let at = node ?? null;
  while (at && ['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion'].includes(at.type)) at = at.expression as Node;
  return at;
}
const nameOf = (node: Node): string => (node.name ?? node.value) as string;

/** An app's source files, parsed once each, and where the names in them come from. */
class Sources {
  readonly #programs = new Map<string, Node[]>();

  body(file: string): Node[] {
    let body = this.#programs.get(file);
    if (!body) {
      try {
        body = parseSource(readFileSync(file, 'utf8'), file).program.body as unknown as Node[];
      } catch {
        body = [];
      }
      this.#programs.set(file, body);
    }
    return body;
  }

  /** Where `spec`, imported from `file`, leads: a file of the app's, or the package by its name. */
  #follow(file: string, spec: string, name: string, seen: Set<string>): Origin | null {
    if (!spec.startsWith('.')) return { file: spec, name };
    const target = resolveRelative(file, spec);
    return target && SOURCE_EXTENSIONS.some((ext) => target.endsWith(ext)) ? this.exported(target, name, seen) : null;
  }

  /** Where the name `file` exports as `name` is declared, or null when it exports none. */
  exported(file: string, name: string, seen = new Set<string>()): Origin | null {
    const key = `${file}#${name}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const stars: string[] = [];
    for (const node of this.body(file)) {
      if (node.type === 'ExportAllDeclaration') stars.push((node.source as Node).value as string);
      if (node.type !== 'ExportNamedDeclaration') continue;
      const declaration = node.declaration as Node | null | undefined;
      if (declaration) {
        const ids = declaration.type === 'VariableDeclaration' ? (declaration.declarations as Node[]).map((d) => d.id as Node) : [declaration.id as Node];
        if (ids.some((id) => id?.type === 'Identifier' && id.name === name)) return { file, name };
      }
      for (const spec of (node.specifiers as Node[] | undefined) ?? []) {
        if (spec.type !== 'ExportSpecifier' || nameOf(spec.exported as Node) !== name) continue;
        const source = (node.source as Node | null | undefined)?.value as string | undefined;
        const local = nameOf(spec.local as Node);
        return source === undefined ? this.local(file, local, seen) : this.#follow(file, source, local, seen);
      }
    }
    for (const spec of stars) {
      // A package's own exports are not read, so a name only a package could supply is not found here.
      const at = spec.startsWith('.') ? this.#follow(file, spec, name, seen) : null;
      if (at) return at;
    }
    return null;
  }

  /** Where the top-level name `name` used in `file` is declared: in it, or where an import leads. */
  local(file: string, name: string, seen = new Set<string>()): Origin {
    for (const node of this.body(file)) {
      if (node.type !== 'ImportDeclaration') continue;
      for (const spec of node.specifiers as Node[]) {
        if (spec.type !== 'ImportSpecifier' || (spec.local as Node).name !== name) continue;
        const at = this.#follow(file, (node.source as Node).value as string, nameOf(spec.imported as Node), seen);
        if (at) return at;
      }
    }
    return { file, name };
  }

  /** The names `file` imports the adapter's `name` under, as a value. */
  importedAs(file: string, name: string): Set<string> {
    const specs = this.body(file).flatMap((node) =>
      node.type === 'ImportDeclaration' && node.importKind !== 'type' && ((node.source as Node).value as string) === ADAPTER ? (node.specifiers as Node[]) : [],
    );
    return new Set(specs.filter((at) => at.type === 'ImportSpecifier' && at.importKind !== 'type' && nameOf(at.imported as Node) === name).map((at) => (at.local as Node).name as string));
  }

  /** Where an expression that is one name comes from; null for any other expression. */
  of(file: string, node: Node | null | undefined): Origin | null {
    const at = bare(node);
    return at?.type === 'Identifier' ? this.local(file, at.name as string) : null;
  }

  /** What a `const` is set to, at its declaration. */
  value(at: Origin | null): Node | null {
    if (!at) return null;
    for (const node of this.body(at.file)) {
      const declaration = (node.type === 'ExportNamedDeclaration' ? node.declaration : node) as Node | null;
      if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue;
      const found = (declaration.declarations as Node[]).find((d) => (d.id as Node).name === at.name);
      if (found) return bare(found.init as Node | null);
    }
    return null;
  }
}

/** An object literal's plain `key: value` properties, or null when it is not one or holds anything else. */
function plainObject(node: Node | null | undefined): Map<string, Node> | null {
  const at = bare(node);
  if (at?.type !== 'ObjectExpression') return null;
  const out = new Map<string, Node>();
  for (const prop of at.properties as Node[]) {
    if (prop.type !== 'ObjectProperty' || prop.computed === true) return null;
    out.set(nameOf(prop.key as Node), prop.value as Node);
  }
  return out;
}
const onlyKeys = (object: Map<string, Node> | null, keys: readonly string[]) =>
  object !== null && object.size === keys.length && keys.every((k) => object.has(k));

/** `env`, `c.env`, `this.env` as written, so two of them can be compared; null for anything else. */
function pathOf(node: Node | null | undefined): string | null {
  const at = bare(node);
  if (at?.type === 'Identifier') return at.name as string;
  if (at?.type === 'ThisExpression') return 'this';
  if (at?.type !== 'MemberExpression' || at.computed === true) return null;
  const object = pathOf(at.object as Node);
  const property = at.property as Node;
  return object === null ? null : `${object}.${property.type === 'PrivateName' ? `#${nameOf(property.id as Node)}` : nameOf(property)}`;
}

/**
 * Whether a host built with `options` knows both classes: `scope: X.SCOPE` and `...supervisedScopesFrom(X)`
 * over one and the same X, and nothing after either that could put something else in their place.
 */
function knowsBothClasses(options: Node | null, isSupervisedScopesFrom: (callee: Node) => boolean): boolean {
  if (options?.type !== 'ObjectExpression') return false;
  let scopeOf: string | null = null;
  let supervisedOf: string | null = null;
  for (const prop of options.properties as Node[]) {
    if (prop.type === 'SpreadElement') {
      const call = bare(prop.argument as Node);
      const args = call?.type === 'CallExpression' && isSupervisedScopesFrom(call.callee as Node) ? (call.arguments as Node[]) : null;
      if (args && supervisedOf === null) supervisedOf = args.length === 1 ? pathOf(args[0]) : null;
      else if (args || scopeOf !== null || supervisedOf !== null) return false;
      if (args && supervisedOf === null) return false;
      continue;
    }
    const key = prop.computed === true ? null : nameOf(prop.key as Node);
    if (key === null || key === 'supervisedScope' || key === 'newScopes') return false;
    if (key !== 'scope') continue;
    const given = prop.type === 'ObjectProperty' ? pathOf(prop.value as Node) : null;
    if (scopeOf !== null || !given?.endsWith(`.${SCOPE_BINDING}`)) return false;
    scopeOf = given.slice(0, -(SCOPE_BINDING.length + 1));
  }
  return scopeOf !== null && scopeOf === supervisedOf;
}

/** The identifiers directly under `node` that name a type, a key or a member, and not the value of that name. */
function notValues(node: Node): unknown[] {
  switch (node.type) {
    case 'TSTypeReference': return [node.typeName];
    case 'TSQualifiedName': return [node.left, node.right];
    case 'TSTypeQuery': return [node.exprName];
    case 'TSExpressionWithTypeArguments': return [node.expression];
    case 'ImportSpecifier': return [node.imported, node.local];
    case 'ExportNamedDeclaration': return node.exportKind === 'type' ? ((node.specifiers as Node[] | undefined) ?? []).map((at) => at.local) : [];
    case 'ExportSpecifier': return node.exportKind === 'type' ? [node.local, node.exported] : [node.exported];
    case 'MemberExpression':
    case 'OptionalMemberExpression': return node.computed === true ? [] : [node.property];
    default: return node.key !== undefined && node.computed !== true ? [node.key] : [];
  }
}

/** A module a statement or a call loads: how, and what from. `spec` is null when it is not a string written there. */
interface Load {
  readonly how: 'static' | 'import()' | 'require()';
  readonly spec: string | null;
}
function loadOf(node: Node): Load | null {
  const text = (at: unknown) => ((at as Node | undefined)?.type === 'StringLiteral' ? ((at as Node).value as string) : null);
  if (node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
    return node.source && !isTypeOnly(node) ? { how: 'static', spec: text(node.source) } : null;
  }
  if (node.type === 'TSExternalModuleReference') return { how: 'require()', spec: text(node.expression) };
  if (node.type !== 'CallExpression') return null;
  const callee = node.callee as Node;
  const how = callee.type === 'Import' ? 'import()' : callee.type === 'Identifier' && callee.name === 'require' ? 'require()' : null;
  return how && { how, spec: text((node.arguments as Node[])[0]) };
}

/** A file of the app's that a bundler takes for `spec` and the walk does not: CommonJS and plain JSX. */
function unfollowed(file: string, spec: string): boolean {
  if (resolveRelative(file, spec)) return /\.(?:c[jt]s|jsx)$/.test(resolveRelative(file, spec)!);
  const base = resolve(dirname(file), spec);
  const stem = base.replace(/\.(?:[cm]?js|jsx)$/, '');
  return ['.jsx', '.cts', '.cjs'].some((ext) => existsSync(stem + ext) || existsSync(join(base, `index${ext}`)));
}

/** Why what `node` loads in `file` could hold a host nobody reads, with the remedy; null when it could not. */
function unreadLoad(node: Node, file: string, packages: ReadonlySet<string>): string | null {
  const load = loadOf(node);
  if (!load) return null;
  const { how, spec } = load;
  if (spec === null) return `loads a module by ${how} whose name is not a string written there, so what it loads is not known. Remedy: write the name there, or import it by name.`;
  if (spec === ADAPTER) {
    const specifiers = (node.specifiers as Node[] | undefined) ?? [];
    const named = how === 'static' && node.type !== 'ExportAllDeclaration' && specifiers.every((at) => at.type === 'ImportSpecifier' || at.type === 'ExportSpecifier');
    const host = node.type === 'ExportNamedDeclaration' && specifiers.some((at) => at.exportKind !== 'type' && nameOf(at.local as Node) === HOST_CLASS);
    if (named && !host) return null;
    return `takes ${host ? HOST_CLASS : `all of ${ADAPTER}`} ${node.type.startsWith('Export') ? 'to hand it on' : 'under another name'}, so a host built from it would not be seen. Remedy: import what each file needs by name, \`import { ${HOST_CLASS} } from '${ADAPTER}'\`, where the host is built.`;
  }
  if (spec.startsWith('.')) {
    return how === 'require()' || unfollowed(file, spec)
      ? `loads '${spec}' in a form this does not follow, so what it builds is not known. Remedy: keep it a TypeScript or ES module, and import it with \`import\`.`
      : null;
  }
  const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/');
  if (spec.startsWith('cloudflare:') || isBuiltin(spec) || packages.has(name)) return null;
  return `imports '${spec}', which is neither a relative path nor a package package.json declares, so it is not followed and what it builds is not known. Remedy: import a file of the app's by its relative path, or declare the package.`;
}

/**
 * Why the entry of the app at `dir` does not carry both scope forms, one sentence for each part that is
 * missing and its remedy; empty when it does. `cfg` is the deploy config, when the caller has one.
 */
export function handWrittenScopesProblems(dirArg: string, cfg?: Record<string, unknown>): string[] {
  const dir = resolve(dirArg);
  const s = substratOf(dir);
  const entry = typeof cfg?.main === 'string' ? cfg.main : deployedEntryOf(dir, s);
  const entryFile = resolve(dir, entry);
  const shown = (file: string) => relative(dir, file).split(sep).join('/');
  if (!existsSync(entryFile)) return [`${entry}, the entry the app deploys, does not exist.`];
  if (typeof s.slug !== 'string' || !s.slug) {
    return ["package.json declares no substrat.slug, which names the facet's isolate. Remedy: declare it."];
  }
  if (typeof s.permissions !== 'string' || !existsSync(join(dir, s.permissions))) {
    return ['package.json names no substrat.permissions module, which the scope facet is packaged from. Remedy: name the provision module, exporting MODULES and permissions.'];
  }
  const provision = resolve(dir, s.permissions);
  const sources = new Sources();
  const problems: string[] = [];

  const modules = sources.exported(provision, 'MODULES');
  const permissions = sources.exported(provision, 'permissions');
  for (const [name, at] of [['MODULES', modules], ['permissions', permissions]] as const) {
    if (!at) problems.push(`${s.permissions} exports no ${name}, and the scope facet is packaged from it. Remedy: export ${name} there, and build ${SCOPE_CLASS} from it.`);
  }

  // The scope class: what the facet is packaged from, and nothing more.
  const scope = sources.exported(entryFile, SCOPE_CLASS);
  const scopeCall = sources.value(scope);
  const scopeShape = `Remedy: write \`export const ${SCOPE_CLASS} = defineScopeDO(MODULES, {}, { permissions });\`, with both names imported from ${s.permissions}.`;
  if (!scope) {
    problems.push(`${entry} exports no ${SCOPE_CLASS}, the class the app's scopes run in today. ${scopeShape}`);
  } else if (scopeCall?.type !== 'CallExpression' || !fromAdapter(sources.of(scope.file, scopeCall.callee as Node), 'defineScopeDO')) {
    problems.push(
      `${SCOPE_CLASS} in ${shown(scope.file)} is not \`defineScopeDO(…)\` from ${ADAPTER} itself. The facet runs that class alone, so anything added to it would be missing in a facet. ${scopeShape}`,
    );
  } else if (modules && permissions) {
    const [given, operations, options] = scopeCall.arguments as Node[];
    if (!same(sources.of(scope.file, given), modules)) {
      problems.push(`${SCOPE_CLASS} in ${shown(scope.file)} is not built from the MODULES ${s.permissions} exports, which the facet runs, so a scope would run other modules once it is in a facet. ${scopeShape}`);
    }
    if (!onlyKeys(plainObject(operations), [])) {
      problems.push(`${SCOPE_CLASS} in ${shown(scope.file)} is given operations of its own (defineScopeDO's second argument), which a facet does not have. Remedy: move them into a module in MODULES, and pass {}.`);
    }
    const passed = plainObject(options);
    if (!onlyKeys(passed, ['permissions']) || !same(sources.of(scope.file, passed!.get('permissions')), permissions)) {
      problems.push(
        `${SCOPE_CLASS} in ${shown(scope.file)} is not given \`{ permissions }\`, the ones ${s.permissions} exports, and nothing else. ` +
          `The facet is given exactly those, so any other option (personProfiles, say) would stop holding in a facet, and a missing permissions would start to. ${scopeShape}`,
      );
    }
  }

  // The supervisor class: the platform's, loading that facet.
  const supervisor = sources.exported(entryFile, SUPERVISED_SCOPE_CLASS);
  const supervisorCall = sources.value(supervisor);
  const given = supervisorCall?.type === 'CallExpression' ? plainObject((supervisorCall.arguments as Node[])[0]) : null;
  const app = given ? (bare(given.get('app'))?.type === 'Identifier' ? sources.value(sources.of(supervisor!.file, given.get('app'))) : bare(given.get('app'))) : null;
  if (
    !supervisor || supervisorCall?.type !== 'CallExpression' ||
    !fromAdapter(sources.of(supervisor.file, supervisorCall.callee as Node), 'defineScopeSupervisorDO') ||
    !onlyKeys(given, ['code', 'app']) ||
    !fromAdapter(sources.of(supervisor.file, given!.get('code')), 'scopeFacetCodeFrom') ||
    app?.type !== 'StringLiteral' || app.value !== s.slug
  ) {
    problems.push(
      `${entry} ${supervisor ? `exports a ${SUPERVISED_SCOPE_CLASS} that is not the platform's supervisor over this app's facet` : `exports no ${SUPERVISED_SCOPE_CLASS}, the class a scope in a facet is reached through`}. ` +
        `Remedy: write \`export const ${SUPERVISED_SCOPE_CLASS} = defineScopeSupervisorDO({ code: scopeFacetCodeFrom, app: '${s.slug}' });\`, both imported from ${ADAPTER}.`,
    );
  }

  // Every host: one that knows a single class would address a moved scope's old object.
  const hosts: { at: string; routed: boolean }[] = [];
  const unseen: string[] = [];
  const packages = declaredPackages(dir);
  const hostNames = new Map<string, Set<string>>();
  const settled = new WeakSet<object>();
  // A node is handed over before what is under it, so a parent settles which of its names are not values.
  const { unread } = scanOutboundHosts(dir, entry, (raw, file) => {
    const node = raw as Node;
    const path = resolve(dir, file);
    const at = () => `${file}:${(node.loc as { start: { line: number } }).start.line}`;
    let names = hostNames.get(path);
    if (!names) hostNames.set(path, (names = sources.importedAs(path, HOST_CLASS)));
    for (const name of notValues(node)) if (name) settled.add(name as object);

    const load = unreadLoad(node, path, packages);
    if (load) unseen.push(`${at()} ${load}`);
    if (node.type === 'NewExpression') {
      const callee = bare(node.callee as Node);
      if (callee?.type !== 'Identifier' || !names.has(callee.name as string)) return;
      settled.add(callee);
      const routed = knowsBothClasses(bare((node.arguments as Node[])[0]), (from) => fromAdapter(sources.of(path, from), 'supervisedScopesFrom'));
      hosts.push({ at: at(), routed });
    } else if (node.type === 'Identifier' && names.has(node.name as string) && !settled.has(node)) {
      unseen.push(
        `${at()} uses ${HOST_CLASS} for something other than \`new ${HOST_CLASS}({ … })\`, so a host built from that would not be seen. ` +
          'Remedy: build the host where the class is imported, and hand on the host.',
      );
    }
  });
  problems.push(...unseen);
  const hostShape = `Remedy: write \`new CloudflareScopeHost({ scope: env.${SCOPE_BINDING}, permissions, ...supervisedScopesFrom(env) })\`, with supervisedScopesFrom imported from ${ADAPTER}, the same env in both places, and any other spread before them.`;
  for (const file of unread) problems.push(`${file} could not be read, so what it builds is not known. Remedy: make it parse.`);
  if (hosts.length === 0 && unseen.length === 0 && unread.length === 0) {
    problems.push(`${entry}, and the files it imports by a relative path, build no CloudflareScopeHost, so nothing here says the app would find a scope in its facet. ${hostShape}`);
  }
  for (const host of hosts.filter((h) => !h.routed)) {
    problems.push(`the CloudflareScopeHost at ${host.at} is not told where the app's facets are, so it would not find a scope that lives in one. ${hostShape}`);
  }

  // The platform reaches the app's scopes by these two names, whichever form each is in.
  if (cfg) {
    const bindings = ((cfg.durable_objects as { bindings?: { name?: unknown; class_name?: unknown }[] } | undefined)?.bindings ?? []);
    if (!bindings.some((b) => b.name === SCOPE_BINDING && b.class_name === SCOPE_CLASS)) {
      problems.push(`the deploy config does not bind ${SCOPE_CLASS} as ${SCOPE_BINDING}, the names the platform moves a scope by. Remedy: declare the store { "binding": "${SCOPE_BINDING}", "class": "${SCOPE_CLASS}" }.`);
    }
  }
  return problems;
}

/** What is wrong with the opt-in of the app at `dir`, as one text, or null: it is well formed and its source carries both forms, or it is not made. */
function optInRefusal(dir: string, cfg?: Record<string, unknown>): string | null {
  const s = substratOf(dir);
  if (s.handWrittenEntry === undefined) return null;
  const malformed = handWrittenEntryRefusal(s);
  if (malformed) return malformed;
  const problems = handWrittenScopesProblems(dir, cfg);
  if (problems.length === 0) return null;
  return (
    `${HAND_WRITTEN_SCOPES} says the release carries both scope forms, and the app's own entry does not bear it out (scope-facets.md §7):\n` +
    problems.map((p) => `  ✗ ${p}`).join('\n')
  );
}

/** Refuse an app that opts in and whose source does not carry both scope forms. An app that does not opt in is not read. */
export function assertHandWrittenScopes(dirArg: string, verb: string, cfg?: Record<string, unknown>): void {
  const why = optInRefusal(resolve(dirArg), cfg);
  if (why) throw new Error(`substrat ${verb} refused: ${why}`);
}

/**
 * The release's half: the source judged with the config it is built from, and then the built module, which
 * must export both classes. What an app's bundler did is what ships, so its exports are read off the
 * module itself, minified or not.
 */
export async function assertReleaseCarriesBothForms(dirArg: string, cfg: Record<string, unknown>, module: string): Promise<void> {
  const dir = resolve(dirArg);
  if (substratOf(dir).handWrittenEntry === undefined) return;
  assertHandWrittenScopes(dir, 'push', cfg);
  const { metafile } = await build({ entryPoints: [module], format: 'esm', write: false, metafile: true, logLevel: 'silent' });
  const exported = new Set(Object.values(metafile.outputs).flatMap((o) => o.exports));
  const missing = [SCOPE_CLASS, SUPERVISED_SCOPE_CLASS].filter((c) => !exported.has(c));
  if (missing.length > 0) {
    throw new Error(
      `substrat push refused: ${HAND_WRITTEN_SCOPES} says the release carries both scope forms, and the built worker does not export ${missing.join(' or ')}.\n` +
        '  Remedy: export both classes from the entry the app deploys, and keep its build from dropping them.',
    );
  }
}

/** The platform build's verdict on the opt-in, as `entryVerdict` gives one on a generated entry; undefined when it is not made. */
export function handWrittenVerdict(
  dirArg: string,
  options: { readonly scopeFacets?: boolean; readonly platformSettings?: Readonly<Record<string, string>> },
): EntryVerdict | undefined {
  const dir = resolve(dirArg);
  const s = substratOf(dir);
  if (s.handWrittenEntry === undefined) return undefined;
  const refuse = (line: string, refusal: string): EntryVerdict => ({ line: `entry: refused\n  ✗ ${line}`, refusal });
  const why = handWrittenEntryRefusal(s);
  if (why) return refuse(why.split('\n')[0]!, why.replace(/\n\s*/g, ' '));
  if (options.platformSettings?.SCOPE_FACETS) {
    return refuse(
      `the platform's own settings differ: ${options.platformSettings.SCOPE_FACETS}`,
      "this platform's build service is not set up to build the form of release this app declares. That is a setting of the " +
        'platform, and nothing in the app changes it: the platform\'s operator has to, and then the push can be made again.',
    );
  }
  if (!options.scopeFacets) {
    return refuse(
      `${HAND_WRITTEN_SCOPES} is "new-supervised", and this build is not told the platform ships it`,
      `the release carries the app's scope code as a facet: ${supervisedScopesRefusal({ scopes: 'new-supervised' }, HAND_WRITTEN_SCOPES)} Remove substrat.handWrittenEntry, commit the result and push again.`,
    );
  }
  const missing = optInRefusal(dir);
  if (missing) return refuse(missing.replace(/\n {2}✗/g, '\n   '), missing.replace(/\n\s*✗?\s*/g, ' '));
  return { line: `entry: written by hand, and carries both scope forms (${HAND_WRITTEN_SCOPES})`, refusal: null };
}
