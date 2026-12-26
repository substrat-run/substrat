import type { FolderInfo, MailStore } from './store.js';

/** A mailbox kept in memory: the store the tests run against, and what a real one is compared with. */
export class MemoryStore implements MailStore {
  private readonly all = new Map<string, FolderInfo>();

  constructor(folders: (Partial<FolderInfo> & { name: string })[] = [{ name: 'INBOX' }]) {
    for (const f of folders) this.add(f);
  }

  add(f: Partial<FolderInfo> & { name: string }): FolderInfo {
    const folder: FolderInfo = { uidValidity: 1, uidNext: 1, exists: 0, unseen: 0, firstUnseen: null, subscribed: true, ...f };
    this.all.set(folder.name, folder);
    return folder;
  }

  async folders(): Promise<FolderInfo[]> {
    return [...this.all.values()].map((f) => ({ ...f }));
  }

  async folder(name: string): Promise<FolderInfo | null> {
    const f = this.all.get(name);
    return f ? { ...f } : null;
  }
}
