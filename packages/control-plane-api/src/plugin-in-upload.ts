/**
 * D-84, scope-facets.md §10: which plugin an app's script is uploaded with, and the release it is read from.
 *
 * `PLUGINS_INSIDE` names the pairs: `<app>=<plugin app>@<version>`, comma-separated, both as exact registry app IDs.
 * Unset, no script holds a plugin. The version is exact, so every upload of the app carries the one staff named, an
 * upload that only repairs the script included, whatever the plugin's own app has released since; and the clean-up of
 * stored releases keeps it. Another version reaches the app's script at its next upload after the setting names it.
 *
 * In this version the app and its plugin belong to one team, and an app holds one plugin.
 */
import {
  PLATFORM_PLUGIN_FACET_MODULE,
  PLATFORM_PLUGIN_FACTS_MODULE,
  PLATFORM_PLUGIN_SCOPE_KEY,
  PLUGIN_FACET_MAX_BYTES,
  PLUGIN_FACET_PROTOCOL,
  pluginFacts,
  substratError,
  type PlatformActorId,
  type PluginFacts,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { REGISTRY_APP } from './broker-delivery-lake.js';
import type { VerticalBundle } from './deploy.js';
import { ownScripts, platformEntrySkipReason } from './platform-entry.js';

export const PLUGINS_INSIDE_SETTING = 'PLUGINS_INSIDE';

/** The plugin one app holds: its own registry app ID, and the exact version. */
export interface PluginPair {
  readonly app: string;
  readonly version: string;
}
export type PluginPairs = ReadonlyMap<string, PluginPair>;
export type PluginPairSelection = { state: 'none' } | { state: 'selected'; pairs: PluginPairs } | { state: 'refused'; reason: string };

/** Unset, blank and `off` name no pair. Anything that is not a list of pairs is refused, which also names none. */
export function pluginPairs(setting: unknown): PluginPairSelection {
  if (setting === undefined || setting === 'off' || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  const refused = (reason: string): PluginPairSelection => ({ state: 'refused', reason });
  if (typeof setting !== 'string') return refused('expected pairs such as acme/todo=acme/notes@1.2.0');
  const pairs = new Map<string, PluginPair>();
  for (const entry of setting.split(',').map((e) => e.trim())) {
    const [, host, app, version] = /^([^=@]+)=([^=@]+)@((?:0|[1-9]\d{0,5})\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)$/.exec(entry) ?? [];
    if (!host || !app || !version || !REGISTRY_APP.test(host) || !REGISTRY_APP.test(app)) return refused(`expected pairs such as acme/todo=acme/notes@1.2.0, and read '${entry}'`);
    if (host === app) return refused(`'${host}' is named as its own plugin`);
    if (pairs.has(host)) return refused(`'${host}' is named with two plugins, and an app holds one`);
    pairs.set(host, { app, version });
  }
  return { state: 'selected', pairs };
}

const sha256Hex = async (bytes: Uint8Array): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** One plugin version as an upload carries it. */
export interface PluginInUpload {
  /** `<app>@<major>`: what its scopes are addressed by. */
  readonly name: string;
  readonly facts: PluginFacts;
  /** The sha256 of `text`. */
  readonly digest: string;
  readonly text: Uint8Array;
}

/** Whether a bundle's own kernel can make the class a plugin's scopes run in, and the platform's entry can ask it to. */
export function holdsPlugins(bundle: Pick<VerticalBundle, 'entry' | 'modules'>): boolean {
  if (platformEntrySkipReason(bundle) !== undefined) return false;
  for (const text of ownScripts(bundle)) if (text.includes(PLATFORM_PLUGIN_SCOPE_KEY)) return true;
  return false;
}

export const PLUGIN_NOT_CARRIED_REASON = 'plugin_not_carried';

/** Why an app's script is not uploaded with its plugin, and the two ways on. */
export const pluginNotCarried = (host: string, pair: PluginPair, why: string) =>
  substratError(
    'conflict',
    `'${host}' holds the plugin '${pair.app}@${pair.version}' (${PLUGINS_INSIDE_SETTING}), and ${why}: nothing was uploaded. Fix that, or take the pair ` +
      `out of ${PLUGINS_INSIDE_SETTING} to serve '${host}' without it, which shuts the plugin and keeps its data`,
    { reason: PLUGIN_NOT_CARRIED_REASON },
  );

export interface PluginReleaseDeps {
  readonly admin: Pick<HostAdmin, 'listVerticals' | 'listVersions' | 'versionManifest'>;
  readonly actor: PlatformActorId;
  readonly fetchModules: (deploymentRef: string) => Promise<VerticalBundle['modules']>;
  /** Throws where the bytes are not the ones stored at the plugin's push. */
  readonly judge: (slug: string, version: { readonly id: string; readonly bundleDigest?: string | null }, manifestJson: string, modules: VerticalBundle['modules']) => Promise<void>;
}

/**
 * What one script may hold: Cloudflare's 64 MiB, uncompressed, less room for the platform's own modules. Judged here so
 * an app and a plugin that do not fit together are refused before the channel moves.
 */
export const SCRIPT_WITH_PLUGIN_MAX_BYTES = 60 * 1024 * 1024;

/** The plugin `host` is to be uploaded with, read from its own release and judged again. Throws {@link pluginNotCarried}. */
export async function pluginForUpload(deps: PluginReleaseDeps, host: string, pair: PluginPair, own: Pick<VerticalBundle, 'modules'>): Promise<PluginInUpload> {
  const { admin, actor } = deps;
  const no = (why: string) => pluginNotCarried(host, pair, why);
  const apps = await admin.listVerticals(actor);
  const [holder, plugin] = [host, pair.app].map((slug) => apps.find((a) => a.slug === slug));
  if (!holder || !plugin) throw no(`no app '${holder ? pair.app : host}' is registered`);
  if (!holder.ownerTenant || holder.ownerTenant !== plugin.ownerTenant) throw no('the two do not belong to one team, which this version requires');
  const version = (await admin.listVersions(actor, pair.app)).find((v) => v.version === pair.version);
  if (!version?.deploymentRef) throw no('the plugin has no such version');
  if (version.admission !== 'admitted') throw no(`its version ${version.version} is not admitted`);
  if (!version.bundleDigest) throw no(`its version ${version.version} was pushed before the platform took a digest of its bytes`);
  const manifestJson = await admin.versionManifest(actor, pair.app, version.id);
  if (!manifestJson) throw no(`its version ${version.version} kept no manifest`);
  let modules: VerticalBundle['modules'];
  try {
    modules = await deps.fetchModules(version.deploymentRef);
  } catch (e) {
    throw no(`the stored release of its version ${version.version} could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
  await deps.judge(pair.app, version, manifestJson, modules);
  const [facet, packed] = [PLATFORM_PLUGIN_FACET_MODULE, PLATFORM_PLUGIN_FACTS_MODULE].map((name) => modules.find((m) => m.name === name));
  if (!facet || !packed) throw no(`its version ${version.version} carries no plugin for inside an app (substrat.plugin)`);
  const facts = pluginFacts.parse(JSON.parse(new TextDecoder().decode(packed.content)));
  // Judged at its push by the platform of that day; these two are this one's to say.
  if (facts.protocol !== PLUGIN_FACET_PROTOCOL) throw no(`its version ${version.version} speaks plugin protocol ${facts.protocol}, and this platform ${PLUGIN_FACET_PROTOCOL}`);
  if (facet.content.byteLength > PLUGIN_FACET_MAX_BYTES) throw no(`its version ${version.version} is ${facet.content.byteLength} bytes, over the ${PLUGIN_FACET_MAX_BYTES} a script may hold`);
  const together = own.modules.reduce((sum, m) => sum + m.content.byteLength, facet.content.byteLength);
  if (together > SCRIPT_WITH_PLUGIN_MAX_BYTES) throw no(`the two are ${together} bytes together, over the ${SCRIPT_WITH_PLUGIN_MAX_BYTES} one script may hold`);
  return { name: `${facts.plugin}@${pair.version.split('.')[0]}`, facts, digest: await sha256Hex(facet.content), text: facet.content };
}
