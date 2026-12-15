import type { ScopeBackupStore, ScopeBackupWriter } from './backups.js';

async function digest(value: unknown): Promise<string> {
  const json = JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : v);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json)))).join('.');
}

// Keep only digests of the sealed pages written by this request. A successful commit or
// a readable older manifest alone cannot establish that the copy contains this capture.
export function verifiedWriter(store: ScopeBackupStore, input: Parameters<ScopeBackupStore['begin']>[0]): ScopeBackupWriter {
  const writer = store.begin(input);
  const pages = new Map<string, string>();
  const { header, vertical } = input;
  const mismatch = () => new Error('Recovery copy did not match the capture');
  return {
    written: () => writer.written(),
    discard: (stage) => writer.discard(stage),
    async put(stage, seq, entry) {
      pages.set(`${stage}/${seq}`, await digest(entry));
      await writer.put(stage, seq, entry);
    },
    async commit(at) {
      const expected = await digest([header, at.storeEntries]);
      const copy = await writer.commit(at);
      if (copy.tenantId !== header.tenantId || copy.scopeId !== header.scopeId ||
          copy.capturedAt !== header.capturedAt || copy.vertical !== vertical ||
          copy.tables !== at.tables || !at.tables || !at.entries) throw mismatch();
      const held = await store.get({ tenantId: header.tenantId, scopeId: header.scopeId, capturedAt: header.capturedAt });
      if (!held || held.entries !== at.entries || await digest([held.header, held.storeEntries]) !== expected) throw mismatch();
      for (let i = 0; i < at.entries; i++) {
        if (await digest(await held.entry(i)) !== pages.get(`${at.stageId}/${i}`)) throw mismatch();
      }
      for (const part of at.storeEntries) {
        for (let i = 0; i < part.entries; i++) {
          const tables = await held.storePage(part, i);
          if (await digest({ kind: 'store-page', tables }) !== pages.get(`${part.stageId}/${i}`)) throw mismatch();
        }
      }
      return copy;
    },
  };
}
