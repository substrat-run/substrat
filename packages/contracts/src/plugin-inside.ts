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
import { verticalSlug } from './ids.js';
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
  /** The contracts it offers, sorted. */
  offers: z.array(z.string().min(1)),
  hostRoles,
});
export type PluginFacts = z.infer<typeof pluginFacts>;

/** What the release itself says, which the facts must repeat. */
export interface PluginRelease {
  /** Its slug, with its workspace or without. */
  readonly slug: string;
  readonly version: string;
  readonly model?: { readonly plugin?: true | undefined } | undefined;
  readonly registry?:
    | { readonly roles: readonly unknown[]; readonly offers?: readonly { readonly contract: string }[] | undefined }
    | undefined;
}

/** The facts of a release, from what it declares and how it maps the host's roles. */
export const pluginFactsOf = (release: PluginRelease, roles: PluginInsideDeclaration['roles'], protocol: number): PluginFacts => ({
  protocol,
  plugin: release.slug.slice(release.slug.lastIndexOf('/') + 1),
  version: release.version,
  roles: z.array(roleDefinition).parse(release.registry?.roles ?? []),
  offers: [...new Set((release.registry?.offers ?? []).map((o) => o.contract))].sort(),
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
