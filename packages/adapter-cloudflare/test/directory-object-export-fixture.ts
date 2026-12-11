import { runInDurableObject } from 'cloudflare:test';
import { ensureDirectoryObjectExport, runDirectoryObjectExport, type ExportStore } from '../src/directory-object-export.js';
import type { ExportReader } from '../src/directory-object-restore.js';
import type { TenantDirectoryDO } from '../src/directory-objects.js';

/** The account's bucket in memory: what an export writes, and a restore reads back (D-78). */
export function memoryBucket(): ExportStore & ExportReader & { bodies: Map<string, ArrayBuffer> } {
  const bodies = new Map<string, ArrayBuffer>();
  return {
    bodies,
    put: async (key, body) => void bodies.set(key, body),
    list: async (prefix) => [...bodies.keys()].filter((k) => k.startsWith(prefix)),
    delete: async (keys) => keys.forEach((k) => bodies.delete(k)),
    get: async (key) => (bodies.has(key) ? new Blob([bodies.get(key)!]).stream() : null),
  };
}

/** Export an object as its alarm would, and answer the key. */
export async function exported(stub: DurableObjectStub<TenantDirectoryDO>, tenantId: string, bucket: ExportStore): Promise<string> {
  return runInDurableObject(stub, async (_i, state) => {
    ensureDirectoryObjectExport(state.storage.sql);
    const out = await runDirectoryObjectExport(
      state.storage, { kind: 'tenant', tenantId, jurisdiction: 'global' }, { intervalMs: 1, retryMs: 1, inAccount: bucket, outside: null }, Date.now(),
    );
    if (!('exported' in out)) throw new Error(JSON.stringify(out));
    return out.exported.key;
  });
}
