import type { LoadMarker } from '@substrat-run/kernel';
import type { VerticalClient } from '../../src/vertical-client.js';

/**
 * The markers of a fake platform's stores, for a fake deployment that keeps none of its own: what the last load left in
 * each, and the move it is shut for. An app can only be moved to a deployment that says so.
 */
export function storeMarks(): (ref: string, client: VerticalClient) => VerticalClient {
  const stores = new Map<string, LoadMarker>();
  const at = (ref: string, scopeId: string): LoadMarker => stores.get(`${ref} ${scopeId}`) ?? { loadStamp: null, revision: null, awaits: null };
  return (ref, client) => ({
    ...client,
    loadMarker: async (scopeId) => at(ref, scopeId),
    ...(client.exportScopeStamped ? {
      exportScopeStamped: async (...args) => {
        const read = await client.exportScopeStamped(...args);
        const { loadStamp, revision } = at(ref, args[0]);
        return { ...read, loadStamp, revision };
      },
    } satisfies Partial<VerticalClient> : {}),
    restoreScope: async (...args) => {
      const loaded = await client.restoreScope(...args);
      stores.set(`${ref} ${args[1]}`, { loadStamp: args[3]?.loadStamp ?? null, revision: null, awaits: args[3]?.awaits ?? null });
      return loaded;
    },
  }) as VerticalClient;
}
