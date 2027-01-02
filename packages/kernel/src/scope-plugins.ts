/**
 * D-84 (scope-facets.md §10): the plugins that run inside an app, as the directory keeps them on the app's own
 * home scope row (`scopes.plugins`). A plugin's scope has no row of its own: nothing that walks scopes sees it,
 * and it lives in its host's script, so the host's scope is neither reaped nor moved to another script while it
 * holds one. Both directories judge that here, in the write itself.
 */
import { scopePlugins, substratError, type PlatformActorId, type Scope, type ScopePlugin } from '@substrat-run/contracts';
import type { HostAdmin } from './scope-host.js';

/**
 * What the column holds. Null on every scope that never had a plugin. Text that does not read refuses whatever
 * asked: it is the only thing that names the plugin's data, so it never counts as no plugin.
 */
export function scopePluginsOf(column: string | null | undefined): ScopePlugin[] {
  if (column === null || column === undefined) return [];
  try {
    return scopePlugins.parse(JSON.parse(column));
  } catch {
    throw substratError('conflict', 'what the directory records of the plugins in this scope does not read, so nothing is done with the scope until staff look at it', { reason: PLUGIN_INSIDE_REASON });
  }
}

/** What ends a refusal to take the scope away. */
export const PLUGIN_DATA_FIRST = 'remove the plugin and delete its data first; nothing was done';

/** On every refusal that says a scope holds a plugin's data. */
export const PLUGIN_INSIDE_REASON = 'plugin_inside';

/**
 * Refuses before the first of `scopes` is touched, where one of them holds a plugin's data: an act over several, or
 * over one and its copies, would otherwise stop half way, or go through and say nothing of the plugin.
 */
export async function assertNoPluginInside(
  admin: Pick<HostAdmin, 'scopePlugins'>, actor: PlatformActorId, scopes: readonly Pick<Scope, 'id' | 'tenantId' | 'status'>[], instead: string,
): Promise<void> {
  for (const scope of scopes) {
    if (scope.status === 'reaped') continue;
    const held = await admin.scopePlugins(actor, scope.tenantId, scope.id);
    if (held.length > 0) throw substratError('conflict', `scope ${scope.id} holds the data of the plugin ${named(held)}: ${instead}`, { reason: PLUGIN_INSIDE_REASON });
  }
}

/** What a scope's row says of whether it may take a plugin, beside the ones it has. */
export interface PluginHolderRow {
  plugins: string | null;
  parent_scope_id: string | null;
  forked_from: string | null;
  reap_claimed_at: string | null;
}

/**
 * The column with one plugin's entry changed from `before` to `after` (null for none). Refused where the entry is
 * no longer `before`: two staff acting at once would otherwise each write over what the other recorded. An entry is
 * written only on an app's own home scope, and never once its reap is claimed, whose wipe would not know of it.
 */
export function scopePluginsWith(scopeId: string, row: PluginHolderRow, plugin: string, before: ScopePlugin | null, after: ScopePlugin | null): string | null {
  if (after && (row.parent_scope_id !== null || row.forked_from !== null)) {
    throw substratError('conflict', `scope ${scopeId} is no app's home scope, and only one of those holds a plugin`);
  }
  if (after && row.reap_claimed_at !== null) throw substratError('conflict', `scope ${scopeId} is being reaped`);
  const held = scopePluginsOf(row.plugins);
  const now = held.find((p) => p.plugin === plugin) ?? null;
  const text = (p: ScopePlugin | null) => JSON.stringify(p && scopePlugins.parse([p])[0]);
  if (text(now) !== text(before)) throw substratError('conflict', `what this scope records of '${plugin}' changed meanwhile: read it again and retry`);
  if (after && after.plugin !== plugin) throw substratError('validation_failed', `the record names '${after.plugin}', not '${plugin}'`);
  const next = [...held.filter((p) => p.plugin !== plugin), ...(after ? [after] : [])];
  return next.length > 0 ? JSON.stringify(scopePlugins.parse(next)) : null;
}

const named = (held: readonly ScopePlugin[]) => held.map((p) => `'${p.plugin}'`).join(', ');

/** Why a scope is not reaped: its plugins' data lives in the same script, and nothing would know of it afterwards. */
export function pluginReapRefusal(scopeId: string, column: string | null | undefined): string | undefined {
  const held = scopePluginsOf(column);
  return held.length === 0 ? undefined : `scope ${scopeId} holds the data of the plugin ${named(held)}: ${PLUGIN_DATA_FIRST}`;
}

/** A scope's route: its version, and the serving script in front of it where it has one. */
export interface ScopeRoute {
  readonly versionId: string | null;
  readonly servingRef: string | null;
}

/**
 * Why a scope that holds a plugin is not moved: the write would take it to another script, and the plugin's objects
 * stay behind in this one. A new version in the same serving script is no such move. `copied`: the move confirms a
 * copy of the scope, which only another script needs.
 */
export function pluginMoveRefusal(
  scopeId: string, column: string | null | undefined, from: ScopeRoute, to: Partial<ScopeRoute>, copied: boolean,
): string | undefined {
  const held = scopePluginsOf(column);
  if (held.length === 0) return undefined;
  const servingRef = to.servingRef === undefined ? from.servingRef : to.servingRef;
  const ownScript = servingRef === null && to.versionId !== undefined && to.versionId !== from.versionId;
  if (!copied && servingRef === from.servingRef && !ownScript) return undefined;
  return `scope ${scopeId} holds the plugin ${named(held)}, whose data lives in the script it runs in, so it is not moved to another one`;
}
