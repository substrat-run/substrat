import type { FolderInfo, MailStore, MessageInfo, MessageRange } from './store.js';

/** A mailbox kept in memory: the store the tests run against, and what a real one is compared with. */
export class MemoryStore implements MailStore {
  private readonly all = new Map<string, FolderInfo>();
  private readonly mail = new Map<string, { uid: number; flags: string[]; internalDate: string; raw: Uint8Array }[]>();

  constructor(folders: (Partial<FolderInfo> & { name: string })[] = [{ name: 'INBOX' }]) {
    for (const f of folders) this.add(f);
  }

  add(f: Partial<FolderInfo> & { name: string }): FolderInfo {
    const folder: FolderInfo = { uidValidity: 1, uidNext: 1, exists: 0, unseen: 0, firstUnseen: null, subscribed: true, ...f };
    this.all.set(folder.name, folder);
    return folder;
  }

  /** Files a message, giving it the folder's next UID; counts follow what the folder holds. */
  deliver(folder: string, raw: Uint8Array, o: { flags?: string[]; internalDate?: string } = {}): number {
    const f = this.all.get(folder);
    if (!f) throw new Error(`no folder ${folder}`);
    const list = this.mail.get(folder) ?? [];
    this.mail.set(folder, list);
    const uid = f.uidNext++;
    list.push({ uid, flags: o.flags ?? [], internalDate: o.internalDate ?? '2026-12-25T10:00:00.000Z', raw });
    f.exists = list.length;
    f.unseen = list.filter((m) => !m.flags.includes('\\Seen')).length;
    const first = list.findIndex((m) => !m.flags.includes('\\Seen'));
    f.firstUnseen = first < 0 ? null : first + 1;
    return uid;
  }

  async messages(folder: string, range: MessageRange, limit: number): Promise<MessageInfo[]> {
    const list = this.mail.get(folder) ?? [];
    const out: MessageInfo[] = [];
    list.forEach((m, i) => {
      const n = range.by === 'seq' ? i + 1 : m.uid;
      if (out.length < limit && range.ranges.some(([a, b]) => n >= a && n <= b)) out.push({ seq: i + 1, uid: m.uid, flags: [...m.flags], internalDate: m.internalDate, size: m.raw.byteLength });
    });
    return out;
  }

  async raw(folder: string, uid: number): Promise<Uint8Array | null> {
    return this.mail.get(folder)?.find((m) => m.uid === uid)?.raw.slice() ?? null;
  }

  async folders(): Promise<FolderInfo[]> {
    return [...this.all.values()].map((f) => ({ ...f }));
  }

  async folder(name: string): Promise<FolderInfo | null> {
    const f = this.all.get(name);
    return f ? { ...f } : null;
  }
}
