/**
 * A plugin that can run inside its host app (D-84, docs/rfc/plugin-inside-the-host.md): what its release
 * carries beside its own script, and the one judge of it that `substrat push` and the control plane share.
 *
 * Two Text modules. The **facet** is the plugin's provision module packaged as a scope facet (scope-facets.md
 * §10). The **facts** say what a host's upload needs to know of it without running it. Both are the release's
 * own modules, so its bundle digest covers them. They stay in the version's own script, which is its archive,
 * and nothing there imports them; a script that serves the plugin as an app of its own is uploaded without them.
 */
import { z } from 'zod';
import { canonicalContractName, contractSchema } from './app-contracts.js';
import { permissionKey, scopeId, verticalSlug } from './ids.js';
import { semverVersion } from './manifest.js';
import { roleDefinition, roleKey } from './permission.js';

/**
 * What a packaged facet says it speaks. Raised when the object in front starts to need more of a facet than one
 * admitted before can answer, which refuses those: they are packaged again. The oldest release whose facet
 * answers this protocol is `FLOOR` in demos/todo/vitest.plugin-releases.config.ts, beside the test that proves it.
 */
export const PLUGIN_FACET_PROTOCOL = 1;

/** The plugin's packaged facet, in its release. */
export const PLATFORM_PLUGIN_FACET_MODULE = 'substrat-plugin-facet.txt';
/** Its facts ({@link pluginFacts}), JSON, beside it. */
export const PLATFORM_PLUGIN_FACTS_MODULE = 'substrat-plugin-facts.txt';
/** Both, as an upload names them: a release carries both or neither. */
export const PLUGIN_INSIDE_MODULES: readonly string[] = [PLATFORM_PLUGIN_FACET_MODULE, PLATFORM_PLUGIN_FACTS_MODULE];

/** Where a host's script publishes the plugins it holds ({@link CarriedPlugin}), by `<app>@<major>`: set before any handler runs, never replaced. */
export const PLATFORM_PLUGINS_KEY = 'substrat.plugins';
/** The binding a host's script has to the class its plugins' scopes run in. The uploader binds it, and no app declares it. */
export const PLUGIN_SCOPE_BINDING = 'SUBSTRAT_PLUGIN_SCOPE';
/** That class, as the platform's entry exports it in a host's script. Every later upload of the script keeps it. */
export const PLATFORM_PLUGIN_SCOPE_CLASS = 'SubstratPluginScopeDO';
/**
 * Where the host's own adapter-cloudflare registers the maker of that class, which the platform's entry calls: a
 * plugin's scope runs under the kernel its host runs. A script without it predates plugins and can hold none.
 */
export const PLATFORM_PLUGIN_SCOPE_KEY = 'substrat.plugin-scope';
/** The plugin's packaged facet in a host's script, as the uploader names it there. */
export const PLATFORM_PLUGIN_TEXT_MODULE = 'substrat-platform-plugin.txt';

/** The plane judges and keeps the two modules. One that does not list it would store them unread, so a push asks first. */
export const PLATFORM_FEATURE_PLUGIN_INSIDE = 'plugin-inside';

/** The largest facet a plugin's release may carry, bytes: a host's script holds it beside its own code. */
export const PLUGIN_FACET_MAX_BYTES = 4 * 1024 * 1024;

/** The host's role keys, each with the plugin's own roles it is worth here. A role it does not name gives nothing. */
const hostRoles = z.record(roleKey, z.array(roleKey).min(1)).refine((r) => Object.keys(r).length > 0, 'names no role of the host');

/** `substrat.plugin` in package.json. Strict, so a misspelt key is refused and never read as absent. */
export const pluginInsideDeclaration = z.strictObject({ inside: z.literal(true), roles: hostRoles });
export type PluginInsideDeclaration = z.infer<typeof pluginInsideDeclaration>;

export const pluginFacts = z.strictObject({
  protocol: z.number().int().positive(),
  /** The app's bare slug: the workspace in front of it is the registry's to say. */
  plugin: verticalSlug.refine((s) => !s.includes('/'), 'is the app\'s slug without its workspace'),
  version: semverVersion,
  roles: z.array(roleDefinition),
  /**
   * The contracts it offers, sorted: each member with the operation that serves it and what that answers (one row,
   * where it answers a page of them), and the keys those check, which is all a call through the contract may use. The
   * host's door reads them here, where the plugin's own door would read its model.
   */
  offers: z.array(
    z.strictObject({
      contract: canonicalContractName,
      operations: z.record(z.string().min(1), z.strictObject({ operation: z.string().min(1), output: contractSchema })),
      permissions: z.array(permissionKey),
    }),
  ),
  hostRoles,
});
export type PluginFacts = z.infer<typeof pluginFacts>;

/** What the release itself says, which the facts must repeat. */
export interface PluginRelease {
  /** Its slug, with its workspace or without. */
  readonly slug: string;
  readonly version: string;
  readonly model?:
    | {
        readonly plugin?: true | undefined;
        readonly offers?: Readonly<Record<string, { readonly operations?: Readonly<Record<string, { readonly operation: string; readonly output: Readonly<Record<string, unknown>> }>> | undefined }>> | undefined;
      }
    | undefined;
  readonly registry?:
    | {
        readonly roles: readonly unknown[];
        readonly offers?: readonly { readonly contract: string; readonly permissions: readonly string[] }[] | undefined;
      }
    | undefined;
}

const byName = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) => (a < b ? -1 : a > b ? 1 : 0);

/** The facts of a release, from what it declares and how it maps the host's roles. */
export const pluginFactsOf = (release: PluginRelease, roles: PluginInsideDeclaration['roles'], protocol: number): PluginFacts => ({
  protocol,
  plugin: release.slug.slice(release.slug.lastIndexOf('/') + 1),
  version: release.version,
  roles: z.array(roleDefinition).parse(release.registry?.roles ?? []),
  offers: [...(release.registry?.offers ?? [])]
    .map((o) => [o.contract, o] as const)
    .sort(byName)
    .map(([contract, o]) => ({
      contract,
      operations: Object.fromEntries(
        Object.entries(release.model?.offers?.[contract]?.operations ?? {}).map(([member, serves]) => [member, { operation: serves.operation, output: serves.output }] as const).sort(byName),
      ),
      permissions: [...o.permissions].sort() as PluginFacts['offers'][number]['permissions'],
    })),
  hostRoles: roles,
});

/** Everything wrong with a release that carries a plugin for inside its host, empty when it may be taken. */
export function pluginInsideProblems(release: PluginRelease, facts: PluginFacts, facetBytes: number): string[] {
  const problems: string[] = [];
  if (release.model?.plugin !== true) problems.push('its model.json does not say it is a plugin (`plugin: true` in spec/model.ts)');
  const own = pluginFactsOf(release, facts.hostRoles, facts.protocol);
  for (const fact of ['plugin', 'version', 'roles', 'offers'] as const) {
    if (JSON.stringify(facts[fact]) !== JSON.stringify(own[fact])) problems.push(`its facts give another ${fact} than the release`);
  }
  if (facts.protocol !== PLUGIN_FACET_PROTOCOL) {
    problems.push(`it was packaged for plugin protocol ${facts.protocol}, and this platform knows ${PLUGIN_FACET_PROTOCOL}: update its @substrat-run packages and package it again`);
  }
  const people = new Map(own.roles.map((r) => [r.key as string, r.holder !== 'system']));
  for (const [host, roles] of Object.entries(facts.hostRoles)) {
    for (const role of roles) {
      if (!people.has(role)) problems.push(`it maps the host's role '${host}' to '${role}', which is no role of its own`);
      else if (!people.get(role)) problems.push(`it maps the host's role '${host}' to '${role}', which no person may hold`);
    }
  }
  if (facetBytes === 0) problems.push('its packaged module is empty');
  if (facetBytes > PLUGIN_FACET_MAX_BYTES) problems.push(`its packaged module is ${facetBytes} bytes, over the ${PLUGIN_FACET_MAX_BYTES} a host's script may hold`);
  return problems;
}

/** One plugin version as a host's script carries it: its facts, and the facet's text with the sha256 the control plane took of it. */
export type CarriedPlugin = PluginFacts & { readonly digest: string; readonly text: string };

/** The plugin this script carries under `<app>@<major>`, or undefined. */
export function carriedPlugin(plugin: string): CarriedPlugin | undefined {
  const plugins = (globalThis as Record<symbol, unknown>)[Symbol.for(PLATFORM_PLUGINS_KEY)] as Readonly<Record<string, CarriedPlugin>> | undefined;
  return plugins && Object.hasOwn(plugins, plugin) ? plugins[plugin] : undefined;
}

/**
 * A plugin in one home scope of its host, as that home's settings hold it: what the host's door reads to know
 * that a contract is answered in this script, and where. The control plane's directory is the record, and a
 * provision of the plugin writes it here again.
 */
export const pluginInstalled = z.strictObject({
  plugin: z.string().min(1),
  /** The plugin's own scope. */
  scopeId,
  /** The host app, as the plugin's scope knows its caller. */
  app: verticalSlug,
  /** The contracts of the plugin's that the host uses as the person. */
  contracts: z.array(canonicalContractName).min(1),
  /** The host's operation that says who a login is (`identity.person`'s `resolve`). */
  resolve: z.string().min(1),
});
export type PluginInstalled = z.infer<typeof pluginInstalled>;

/**
 * A plugin, as the directory records it on the scope it is installed into: what was installed, and how far it came.
 * `installing` is written before the app is asked, so an install that stops between is known, and is finished by the same
 * install or by a removal. `removed` stays for as long as the plugin's data is there to delete or to install again.
 * `loading`: a copy of its data (`copy`, when it was taken) is being loaded back. It may hold a person erased since, so
 * only the load opens it again, once it erased them: no install and no removal does, and its data may be deleted.
 * `version`: the plugin's version the data was last opened at. Another one may migrate it, so an upload that brings one
 * asks for a copy first. Absent is not known, which counts as another.
 * `run`: the one call that may be installing it or loading the copy now, and until when. Until then no other call changes it.
 * `noCopy`: why no copy could be taken of data that staff delete all the same.
 */
export const scopePlugin = pluginInstalled.extend({
  state: z.enum(['installing', 'installed', 'removed', 'loading']),
  copy: z.string().min(1).optional(),
  version: z.string().min(1).optional(),
  run: z.object({ id: z.string().min(1), until: z.string().min(1) }).optional(),
  noCopy: z.string().min(1).optional(),
});
export type ScopePlugin = z.infer<typeof scopePlugin>;
/** All of them: one entry a plugin. */
export const scopePlugins = z.array(scopePlugin);

const PLUGIN_SETTING = 'substrat:plugin:';
/** The setting of the home scope that holds one plugin's {@link pluginInstalled}, JSON. Empty once it was removed. */
export const pluginSetting = (plugin: string): string => `${PLUGIN_SETTING}${plugin}`;
/** Every plugin a home scope's settings hold. */
export const pluginsInstalledIn = (settings: Readonly<Record<string, string>>): PluginInstalled[] =>
  Object.entries(settings).flatMap(([key, value]) => (key.startsWith(PLUGIN_SETTING) && value !== '' ? [pluginInstalled.parse(JSON.parse(value))] : []));
