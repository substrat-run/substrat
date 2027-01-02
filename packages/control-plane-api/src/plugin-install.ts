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
  type PluginInstalled,
  type Scope,
  type ScopeBackup,
  type ScopeId,
  type ScopePlugin,
} from '@substrat-run/contracts';
import { isPrimaryScope, PERSON_CONTRACT_OFFER, ulid, type HostAdmin } from '@substrat-run/kernel';
import type { PluginPair } from './plugin-in-upload.js';
import { answered } from './sign-in-record.js';
import { AUDITED_CALL_DEADLINE_MS, type PluginAt, type VerticalClient } from './vertical-client.js';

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
type App = Pick<VerticalClient, 'provisionPlugin' | 'pluginState' | 'removePlugin' | 'deletePluginScope' | 'exportPlugin' | 'restorePlugin' | 'redactSubject'>;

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

export interface At {
  readonly admin: Plane;
  readonly actor: PlatformActorId;
  readonly scope: Scope;
  readonly app: App;
  /** The clock a load's own time is read on. */
  readonly now?: () => number;
}
export const entryOf = async ({ admin, actor, scope }: Pick<At, 'admin' | 'actor' | 'scope'>, plugin: string): Promise<ScopePlugin | null> => (await admin.scopePlugins(actor, scope.tenantId, scope.id)).find((p) => p.plugin === plugin) ?? null;
export const addressOf = (scope: Scope, held: Pick<ScopePlugin, 'plugin' | 'scopeId'>): PluginAt => ({ tenantId: scope.tenantId, home: scope.id, plugin: held.plugin, scopeId: held.scopeId });
export const write = ({ admin, actor, scope }: Pick<At, 'admin' | 'actor' | 'scope'>, plugin: string, before: ScopePlugin | null, after: ScopePlugin | null) => admin.recordScopePlugin(actor, scope.tenantId, scope.id, plugin, before, after);
/** What an install of `offer` with its data in `inside` records. */
export const installedOf = (scope: Scope, offer: PluginOnOffer, inside: ScopeId): PluginInstalled =>
  pluginInstalled.parse({ plugin: offer.plugin, scopeId: inside, app: scope.vertical, contracts: offer.contracts, resolve: offer.resolve });
/** What a run needs left when it starts a call: the time that call is given, and as long again for the app to end it. */
export const PLUGIN_LAST_CALL_MS = 2 * AUDITED_CALL_DEADLINE_MS;
/** A run's own mark in the record: until then nothing else changes the plugin here. */
export const runUntil = (until: number): NonNullable<ScopePlugin['run']> => ({ id: ulid(), until: new Date(until).toISOString() });
/** Refuse what may not go on beside an install or a load: one that stopped has given its time back, or its time is over. */
export const refuseWhileRuns = (held: ScopePlugin | null, now: () => number = Date.now) => {
  if (held?.run && Date.parse(held.run.until) > now()) {
    throw substratError('conflict', `${held.state === 'loading' ? `a copy of '${held.plugin}' is being loaded` : `'${held.plugin}' is being installed`} here, or its last call was not answered: try again after ${held.run.until}. Nothing was changed`);
  }
};
/** A load that stopped may have left a person in the data who was erased: only a load opens it (`plugin-copies.ts`). */
const refuseWhileLoading = (held: ScopePlugin | null) => {
  if (held?.state === 'loading') throw substratError('conflict', `the copy of '${held.plugin}' from ${held.copy} is being loaded here: load it again to finish, or delete the data`);
};

/**
 * Put it in, or finish putting it in. One that was taken out comes back with the data it had. The record names the run
 * and until when, as a load's does: a plugin is made by its first provision, so one that landed after a removal and a
 * deletion would leave it open with no record of it. One that is installed already stays so in the record while it is
 * repeated, since a reconcile leaves out what is only being installed.
 */
export async function installPlugin(at: At, offer: PluginOnOffer): Promise<ScopePlugin> {
  if (offer.problems.length > 0) throw substratError('conflict', `'${offer.plugin}' is not installed: ${offer.problems.join('; ')}`);
  const before = await entryOf(at, offer.plugin);
  refuseWhileRuns(before, at.now);
  refuseWhileLoading(before);
  const installed = installedOf(at.scope, offer, before?.scopeId ?? scopeIdSchema.parse(ulid()));
  const after: ScopePlugin = { ...installed, state: 'installed', version: offer.version };
  // Until the app opened the data at this version, it is at the one before.
  const { run: _, ...was } = before ?? {};
  const again = JSON.stringify(was) === JSON.stringify(after);
  const stopped: ScopePlugin = again ? after : { ...installed, state: 'installing', ...(before?.version ? { version: before.version } : {}) };
  const address = addressOf(at.scope, after);
  const born = (await at.app.pluginState(address)).plugin !== null;
  const first: ScopePlugin = { ...stopped, run: runUntil((at.now ?? Date.now)() + PLUGIN_LAST_CALL_MS) };
  await write(at, offer.plugin, before, first);
  try {
    await at.app.provisionPlugin(address, installed, { version: offer.version, ...(born ? { existing: true as const } : {}) });
  } catch (e) {
    if (answered(e)) await write(at, offer.plugin, first, stopped).catch(() => undefined);
    throw e;
  }
  await write(at, offer.plugin, first, after);
  return after;
}

/** Shut it. Its data stays, and so does the record of it. */
export async function removePlugin(at: At, plugin: string): Promise<ScopePlugin> {
  const held = await entryOf(at, plugin);
  if (!held) throw substratError('not_found', `this scope has no plugin '${plugin}'`);
  refuseWhileRuns(held, at.now);
  refuseWhileLoading(held);
  const { run: _, ...rest } = held;
  const after: ScopePlugin = { ...rest, state: 'removed' };
  if (held.state !== 'removed') await write(at, plugin, held, after);
  const address = addressOf(at.scope, held);
  // One whose install never reached the app has nothing to shut there.
  if ((await at.app.pluginState(address)).plugin !== null) await at.app.removePlugin(address);
  return after;
}

/** What a caller writes out to delete a plugin's data though no copy of it can be taken: which plugin, and which scope of its. */
export const withoutCopyOf = (plugin: string, scopeId: string) => `${plugin} ${scopeId}`;

/**
 * Its data, gone for good, and then the record of it. `copy` takes one first, and what it refuses, this does; where it
 * answers why there is none, the record says so before anything is deleted, and so does the admin log with it. Data a
 * load put there is a copy's already, and is not copied again. Not while that load may still be running: it would make
 * the data again with no record of it.
 */
export async function deletePlugin(at: At, plugin: string, scopeId: string, copy: (address: PluginAt) => Promise<ScopeBackup | { noCopy: string }>): Promise<{ copy?: ScopeBackup; noCopy?: string }> {
  let held = await entryOf(at, plugin);
  if (!held || held.scopeId !== scopeId) throw substratError('not_found', `this scope has no plugin '${plugin}' with its data in ${scopeId}`);
  refuseWhileRuns(held, at.now);
  if (held.state !== 'removed' && held.state !== 'loading') throw substratError('conflict', `'${plugin}' is ${held.state} in this scope: remove it first`);
  const address = addressOf(at.scope, held);
  const there = await at.app.pluginState(address);
  let taken: { copy?: ScopeBackup; noCopy?: string } = {};
  if (there.plugin !== null && !there.deleted) {
    if (held.state === 'loading') await at.app.removePlugin(address);
    else {
      const made = await copy(address);
      taken = 'noCopy' in made ? made : { copy: made };
      const { noCopy: _, ...rest } = held;
      const said: ScopePlugin = { ...rest, ...('noCopy' in made ? made : {}) };
      if (said.noCopy !== held.noCopy) await write(at, plugin, held, said);
      held = said;
    }
    await at.app.deletePluginScope(address);
    if (!(await at.app.pluginState(address)).deleted) throw substratError('unavailable', `the app did not say that the data of '${plugin}' is gone, so the record of it stays: retry`);
  }
  await write(at, plugin, held, null);
  return taken;
}

/** Once the app's script carries `version` of the plugin, the data it holds here is that version's. One being loaded is not open yet. */
export async function recordPluginVersion(at: Pick<At, 'admin' | 'actor' | 'scope'>, plugin: string, version: string): Promise<void> {
  const held = await entryOf(at, plugin);
  if (held && held.state !== 'loading' && held.version !== version) await write(at, plugin, held, { ...held, version });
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
