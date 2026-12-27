/**
 * The shared rows-written counter sees a write through `storage.kv` (the synchronous key-value API), which bills
 * the same `_cf_KV` rows as `storage.put`: a budget that counted only the async API would miss it.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { countRowsWritten, useStorage } from './rows-written.js';

it('counts a kv put and a kv delete, one row each', async () => {
  const stub = env.PURGE_DUE_SCOPE.get(env.PURGE_DUE_SCOPE.idFromName('rows-written-kv'));
  await runInDurableObject(stub, async (_instance, state) => {
    useStorage(state.storage);
    const rows = countRowsWritten();
    rows.take();
    state.storage.kv.put('k', 1);
    state.storage.kv.delete('k');
    // Per table, not per kind: the kv API names no owner.
    expect(rows.take()).toEqual({ 'other _cf_KV': 2 });
  });
});
