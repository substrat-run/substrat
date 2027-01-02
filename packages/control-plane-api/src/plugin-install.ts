/**
 * D-84, scope-facets.md §10: a plugin put into an app's home scope, taken out of it, and its data deleted. Staff only.
 *
 * Nothing of an install is the caller's to choose but the plugin and the version they reviewed. Which plugin the app's
 * script carries is the setting's (`PLUGINS_INSIDE`); what the two speak with is their own releases': the contracts the
 * app uses and the plugin offers, held to each other, and the app's operation that says who a login is.
 *
 * The directory's record is written before the app is asked, both ways: `installing` on the way in, and `removed` on the way
 * out, since the next reconcile would open again what the record still calls installed. It is cleared only once the
 * plugin's own object says that it holds nothing. So a step that fails leaves a record of what the app may hold, and the
 * same call again finishes it.
 */
import {
  appContractsOfManifestJson,
  contractUseMisfits,
  pluginInstalled,
  scopeId as scopeIdSchema,
  substratError,
  type PlatformActorId,
  type PluginFacts,
  type Scope,
  type ScopePlugin,
} from '@substrat-run/contracts';
import { isPrimaryScope, PERSON_CONTRACT_OFFER, ulid, type HostAdmin } from '@substrat-run/kernel';
import type { PluginPair } from './plugin-in-upload.js';
import type { PluginAt, VerticalClient } from './vertical-client.js';

/** The plugin an app's script is to carry, and what an install of it would be. */
export interface PluginOnOffer {
  /** `<app>@<major>`. */
  readonly plugin: string;
  readonly app: string;
  readonly version: string;
  readonly roles: PluginFacts['roles'];
  /** The app's roles, each with the plugin's own it is worth. */
  readonly hostRoles: PluginFacts['hostRoles'];
  readonly contracts: readonly string[];
  readonly resolve: string | null;
  /** Why it cannot be installed here, empty when it can. */
  readonly problems: readonly string[];
}

type Plane = Pick<HostAdmin, 'scopePlugins' | 'recordScopePlugin'>;
type App = Pick<VerticalClient, 'provisionPlugin' | 'pluginState' | 'removePlugin' | 'deletePluginScope'>;

/** What an install of `pair` into `scope` would be, from the releases the two run. */
export function pluginOnOffer(
  input: {
    readonly scope: Scope;
    readonly pair: PluginPair;
    readonly facts: PluginFacts;
    readonly name: string;
    /** The stored manifests of the version the app runs here, and of the plugin's. */
    readonly hostManifest: string | null | undefined;
    readonly pluginManifest: string | null | undefined;
    readonly held: readonly ScopePlugin[];
    /** The contracts another install answers for this app today. */
    readonly boundElsewhere: readonly string[];
  },
): PluginOnOffer {
  const { scope, pair, facts, name, held } = input;
  const problems: string[] = [];
  const host = appContractsOfManifestJson(input.hostManifest);
  const offers = appContractsOfManifestJson(input.pluginManifest)?.offers ?? {};
  const contracts = Object.keys(host?.uses ?? {}).filter((c) => Object.hasOwn(offers, c)).sort();
  const resolve = host?.offers?.[PERSON_CONTRACT_OFFER]?.operations?.['resolve']?.operation ?? null;
  if (!isPrimaryScope(scope) || scope.parentScopeId) problems.push('only an app\'s own home scope takes a plugin');
  if (scope.status !== 'active') problems.push(`the scope is ${scope.status}`);
  if (contracts.length === 0) problems.push('the version of the app that runs here uses no contract the plugin offers');
  for (const contract of contracts) {
    const misfits = contractUseMisfits(host!.uses![contract]!, offers[contract]!);
    if (misfits.length > 0) problems.push(`what the app uses of ${contract} is not what the plugin offers: ${misfits.slice(0, 3).map((m) => `${m.path} ${m.reason}`).join('; ')}`);
    if (input.boundElsewhere.includes(contract)) problems.push(`${contract} is answered by another install for this app today: unbind that first, since its data would be out of sight`);
  }
  if (resolve === null) problems.push('the version of the app that runs here does not say who a login is (`identity.person`)');
  const other = held.find((p) => p.plugin !== name && p.state !== 'removed');
  if (other) problems.push(`'${other.plugin}' is ${other.state} here: remove it first, and its data stays`);
  return { plugin: name, app: pair.app, version: pair.version, roles: facts.roles, hostRoles: facts.hostRoles, contracts, resolve, problems };
}

interface At {
  readonly admin: Plane;
  readonly actor: PlatformActorId;
  readonly scope: Scope;
  readonly app: App;
}
const entryOf = async ({ admin, actor, scope }: At, plugin: string) => (await admin.scopePlugins(actor, scope.tenantId, scope.id)).find((p) => p.plugin === plugin) ?? null;
const addressOf = (scope: Scope, held: ScopePlugin): PluginAt => ({ tenantId: scope.tenantId, home: scope.id, plugin: held.plugin, scopeId: held.scopeId });
const write = ({ admin, actor, scope }: At, plugin: string, before: ScopePlugin | null, after: ScopePlugin | null) => admin.recordScopePlugin(actor, scope.tenantId, scope.id, plugin, before, after);

/** Put it in, or finish putting it in. One that was taken out comes back with the data it had. */
export async function installPlugin(at: At, offer: PluginOnOffer): Promise<ScopePlugin> {
  if (offer.problems.length > 0) throw substratError('conflict', `'${offer.plugin}' is not installed: ${offer.problems.join('; ')}`);
  const before = await entryOf(at, offer.plugin);
  const installed = pluginInstalled.parse({
    plugin: offer.plugin, scopeId: before?.scopeId ?? scopeIdSchema.parse(ulid()), app: at.scope.vertical, contracts: offer.contracts, resolve: offer.resolve,
  });
  const after: ScopePlugin = { ...installed, state: 'installed' };
  const first: ScopePlugin = { ...installed, state: 'installing' };
  const again = JSON.stringify(before) === JSON.stringify(after);
  if (!again && JSON.stringify(before) !== JSON.stringify(first)) await write(at, offer.plugin, before, first);
  const address = addressOf(at.scope, after);
  const born = (await at.app.pluginState(address)).plugin !== null;
  await at.app.provisionPlugin(address, installed, { version: offer.version, ...(born ? { existing: true as const } : {}) });
  if (!again) await write(at, offer.plugin, first, after);
  return after;
}

/** Shut it. Its data stays, and so does the record of it. */
export async function removePlugin(at: At, plugin: string): Promise<ScopePlugin> {
  const held = await entryOf(at, plugin);
  if (!held) throw substratError('not_found', `this scope has no plugin '${plugin}'`);
  const after: ScopePlugin = { ...held, state: 'removed' };
  if (held.state !== 'removed') await write(at, plugin, held, after);
  const address = addressOf(at.scope, held);
  // One whose install never reached the app has nothing to shut there.
  if ((await at.app.pluginState(address)).plugin !== null) await at.app.removePlugin(address);
  return after;
}

/** What a caller writes out to delete a plugin's data with no copy of it: which plugin, and which scope of its. */
export const withoutCopyOf = (plugin: string, scopeId: string) => `${plugin} ${scopeId}`;

/** Its data, gone for good, and then the record of it. */
export async function deletePlugin(at: At, plugin: string, scopeId: string): Promise<void> {
  const held = await entryOf(at, plugin);
  if (!held || held.scopeId !== scopeId) throw substratError('not_found', `this scope has no plugin '${plugin}' with its data in ${scopeId}`);
  if (held.state !== 'removed') throw substratError('conflict', `'${plugin}' is ${held.state} in this scope: remove it first`);
  const address = addressOf(at.scope, held);
  const there = await at.app.pluginState(address);
  if (there.plugin !== null && !there.deleted) {
    await at.app.deletePluginScope(address);
    if (!(await at.app.pluginState(address)).deleted) throw substratError('unavailable', `the app did not say that the data of '${plugin}' is gone, so the record of it stays: retry`);
  }
  await write(at, plugin, held, null);
}

/**
 * The plugins of a scope whose own object holds data, each with its address: what a person's erasure and a subject
 * access request ask beside the scope itself. One taken out is among them, since its data stays. One that was
 * never made, or whose data is deleted already, holds nothing.
 */
export async function pluginsHolding(
  deps: { readonly admin: Pick<HostAdmin, 'scopePlugins'>; readonly actor: PlatformActorId },
  scope: Scope,
  app: Pick<VerticalClient, 'pluginState'>,
): Promise<PluginAt[]> {
  const holding: PluginAt[] = [];
  for (const held of await deps.admin.scopePlugins(deps.actor, scope.tenantId, scope.id)) {
    const at = addressOf(scope, held);
    const there = await app.pluginState(at);
    if (there.plugin !== null && !there.deleted) holding.push(at);
  }
  return holding;
}
