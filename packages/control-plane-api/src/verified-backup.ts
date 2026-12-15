import type { Scope, ScopeBackup } from '@substrat-run/contracts';
import type { ScopeBackupStore, ScopeBackupWriter, StoredScopeBackup } from './backups.js';

async function digest(value: unknown): Promise<string> {
  const json = JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : v);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json)))).join('.');
}

// Recompute the same ordered fingerprint on retry. One page in memory at a time.
async function contents(held: StoredScopeBackup): Promise<string> {
  const pages = [];
  for (let i = 0; i < held.entries; i++) pages.push(await digest(await held.entry(i)));
  for (const part of held.storeEntries) {
    for (let i = 0; i < part.entries; i++) {
      pages.push(await digest({ kind: 'store-page', tables: await held.storePage(part, i) }));
    }
  }
  return digest([held.header, held.entries, held.storeEntries, pages]);
}

function fingerprint(scope: Scope, copy: ScopeBackup, data: string) {
  return digest([scope.tenantId, scope.id, scope.createdAt, scope.forkedFrom, scope.status, scope.lifecycleRevision,
    scope.verticalVersionId, scope.servingRef, copy, data]);
}

export async function recordWipe(store: ScopeBackupStore, scope: Scope, copy: ScopeBackup, data: string) {
  if (!store.reapReceipt) throw new Error('Backup store cannot record a recoverable wipe');
  await store.reapReceipt.record(copy, await fingerprint(scope, copy, data));
}

export async function resumeWipe(store: ScopeBackupStore, scope: Scope): Promise<ScopeBackup | null> {
  const receipt = await store.reapReceipt?.read({ tenantId: scope.tenantId, scopeId: scope.id });
  if (!receipt) return null;
  const { copy } = receipt;
  if (copy.scopeId !== scope.id || copy.tenantId !== scope.tenantId || copy.vertical !== scope.vertical) return null;
  const held = await store.get({ tenantId: scope.tenantId, scopeId: scope.id, capturedAt: copy.capturedAt });
  if (!held || await fingerprint(scope, copy, await contents(held)) !== receipt.fingerprint) return null;
  return copy;
}

// Keep only digests of the sealed pages written by this request. A successful commit or
// a readable older manifest alone cannot establish that the copy contains this capture.
export function verifiedWriter(store: ScopeBackupStore, input: Parameters<ScopeBackupStore['begin']>[0], verified: Map<ScopeBackup, string>): ScopeBackupWriter {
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
      const ordered = [at, ...at.storeEntries].flatMap((part) =>
        Array.from({ length: part.entries }, (_, i) => pages.get(`${part.stageId}/${i}`)));
      if (ordered.includes(undefined)) throw mismatch();
      const expected = await digest([header, at.entries, at.storeEntries, ordered]);
      const copy = await writer.commit(at);
      if (copy.tenantId !== header.tenantId || copy.scopeId !== header.scopeId ||
          copy.capturedAt !== header.capturedAt || copy.vertical !== vertical ||
          copy.tables !== at.tables || !at.tables || !at.entries) throw mismatch();
      const held = await store.get({ tenantId: header.tenantId, scopeId: header.scopeId, capturedAt: header.capturedAt });
      if (!held || await contents(held) !== expected) throw mismatch();
      verified.set(copy, expected);
      return copy;
    },
  };
}
