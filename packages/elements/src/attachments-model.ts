/**
 * What an attachments panel knows, with no DOM in it: the files hung on one record, the uploads
 * under way, what each way an upload can end means, and when a file may be previewed.
 *
 * The panel is built over four functions the app supplies (`AttachmentSource`): a list read, a mint
 * of a single-use upload link, a remove, and the address a file opens at. The platform ships no
 * list route and no upload route of its own: the app's list route and its mint operation are its
 * own code, and each checks its own permission. The model decides nothing about who may do what:
 * the server does, and an answer of 403 is told as that.
 *
 * Upload is the platform's upload link: mint a link right before each file, send the whole file to
 * it with one request, and read the answer. 410 (the link was used, expired or revoked) mints once
 * more and sends again; a second 410 is a failure. The answers are told apart, one set of words each
 * (`too-large` 413, `type` 415, `expired` 410, `forbidden` 403, `network`, `failed` for the rest). A
 * file that fails does not stop the others, and can be tried again. The link holds a secret: it
 * lives in a local variable and in one private map for a network retry, and is never in the
 * state, an error, an event or a log line.
 *
 * A list read is generation-guarded: after an upload or a remove the list is read again, and an
 * older answer never overwrites a newer one.
 */
import { safeHref } from './internal/safe-href.js';

/** One file on the record, as the app's list read gives it. */
export interface AttachmentItem {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  /** The stored file's SHA-256 (lower-case hex), when the app's list carries it: what a retry after a lost reply is judged by. */
  sha256?: string;
  createdAt?: string;
}

/** What the app is told about a file to upload; the body goes to the link whole. */
export interface UploadFile {
  name: string;
  size: number;
  type: string;
}

/** The four things the app supplies. A thrown error carries the answer's `status` when it has one. */
export interface AttachmentSource {
  /** The files on this record. 403 is "may not see", anything else a failed read. */
  list(): Promise<AttachmentItem[]>;
  /** Mint a single-use upload link for this file: the URL to send it to. Called right before each upload. */
  mintUpload(file: UploadFile): Promise<{ url: string }>;
  /** Remove a file. Absent, the element sends `DELETE` to the door's route. */
  remove?(id: string): Promise<unknown>;
  /** Where a file is read from. Absent, the door's route. */
  openUrl?(id: string): string;
}

export type AttachmentsPhase = 'loading' | 'ready' | 'forbidden' | 'error';

export type UploadFailure = 'too-large' | 'type' | 'expired' | 'forbidden' | 'network' | 'failed';

export type UploadState = 'queued' | 'uploading' | 'done' | 'failed';

export interface UploadEntry {
  key: string;
  name: string;
  size: number;
  state: UploadState;
  reason: UploadFailure | undefined;
}

export interface AttachmentsProblem {
  kind: 'refused' | 'stale' | 'failed';
}

export interface AttachmentsState {
  phase: AttachmentsPhase;
  items: AttachmentItem[];
  uploads: UploadEntry[];
  /** A re-read is under way over the list on screen. */
  refreshing: boolean;
  /** The id of the file being removed. */
  removing: string | null;
  /** Something to say over the list that does not replace it. */
  problem: AttachmentsProblem | null;
}

/** What the one request to a link came to. */
export interface PutResult {
  status: number;
}

/** How one file's upload ended, told to the owner even when nothing is drawn any more. Never carries a link. */
export type UploadOutcome = { kind: 'uploaded'; name: string } | { kind: 'failed'; name: string; reason: UploadFailure };

export interface AttachmentsDeps {
  /** Send the whole file to the link. Resolves with the answer's status, rejects when there was none (no network). */
  put(url: string, file: UploadFile & Blob, idempotencyKey: string): Promise<PutResult>;
  /** A fresh key for one link's request, so a repeat of a lost reply is not stored twice. */
  newKey(): string;
  /** The file's SHA-256 as lower-case hex. Absent, a retry after a lost reply cannot tell whether it was stored, and sends again. */
  sha256?(file: UploadFile & Blob): Promise<string>;
}

/** The platform's upload limit is under 25 MiB, so a larger file was never stored and is not hashed. */
const MAX_HASHED = 25 * 1024 * 1024;

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

/**
 * The content types a file is previewed as, and how. Fixed: an unknown, empty, parameterised or
 * differently-cased type is not previewed, and SVG, HTML and PDF never are. Each preview tag runs
 * nothing: an image decodes, audio and video play.
 */
export const PREVIEW_TYPES: Readonly<Record<string, 'image' | 'audio' | 'video'>> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/gif': 'image',
  'image/webp': 'image',
  'image/avif': 'image',
  'audio/mpeg': 'audio',
  'audio/mp4': 'audio',
  'audio/ogg': 'audio',
  'audio/wav': 'audio',
  'audio/webm': 'audio',
  'audio/aac': 'audio',
  'audio/flac': 'audio',
  'video/mp4': 'video',
  'video/webm': 'video',
  'video/ogg': 'video',
};

/** How a file is previewed, or `null` for a name, a size and a download link. Read off the stored record's type, exactly as stored. */
export const previewOf = (contentType: string): 'image' | 'audio' | 'video' | null =>
  Object.prototype.hasOwnProperty.call(PREVIEW_TYPES, contentType) ? PREVIEW_TYPES[contentType]! : null;

const UNITS: Array<[Intl.NumberFormatOptions['unit'], number]> = [
  ['gigabyte', 1024 ** 3],
  ['megabyte', 1024 ** 2],
  ['kilobyte', 1024],
];

/** A size as a person reads it: `482 byte`, `1.2 MB`, in the locale. */
export function formatBytes(bytes: number, locale?: string): string {
  const [unit, size] = UNITS.find(([, s]) => bytes >= s) ?? ['byte', 1];
  const value = bytes / size;
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: value < 10 && size > 1 ? 1 : 0 }).format(value);
}

/** The address a file opens at, through the one rule for a link, or `undefined` when it is not one to draw. */
export const openAddress = (source: AttachmentSource, base: string, id: string): string | undefined =>
  safeHref(source.openUrl ? source.openUrl(id) : `${base.replace(/\/+$/, '')}/${encodeURIComponent(id)}`);

export class AttachmentsModel {
  state: AttachmentsState = { phase: 'loading', items: [], uploads: [], refreshing: false, removing: null, problem: null };

  /** Bumped by every list read, so an answer that lands after a newer one is dropped, not shown. */
  #generation = 0;
  #next = 0;
  /** The files waiting or being sent, by entry key. Never in the state. */
  readonly #files = new Map<string, UploadFile & Blob>();
  /** A link kept for one retry after a lost reply, with its key; held here and nowhere else. */
  readonly #links = new Map<string, { url: string; key: string; before: ReadonlySet<string> }>();
  #draining = false;

  constructor(
    private readonly source: AttachmentSource,
    private readonly deps: AttachmentsDeps,
    private readonly onChange: (state: AttachmentsState) => void,
    private readonly options: { remove?: (id: string) => Promise<unknown>; outcome?: (outcome: UploadOutcome) => void } = {},
  ) {}

  #set(patch: Partial<AttachmentsState>): void {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  #entry(key: string, patch: Partial<UploadEntry>): void {
    this.#set({ uploads: this.state.uploads.map((u) => (u.key === key ? { ...u, ...patch } : u)) });
  }

  /** Read the list. Over a list already shown it is a refresh, and a failure leaves the list. */
  async load(keep: AttachmentsProblem | null = null): Promise<void> {
    const generation = ++this.#generation;
    const shown = this.state.phase === 'ready';
    this.#set(shown ? { refreshing: true } : { phase: 'loading', problem: null });
    try {
      const items = await this.source.list();
      if (generation !== this.#generation) return;
      this.#set({ phase: 'ready', items, refreshing: false, problem: keep });
    } catch (error) {
      if (generation !== this.#generation) return;
      if (statusOf(error) === 403) this.#set({ phase: 'forbidden', items: [], refreshing: false, problem: null });
      else if (shown) this.#set({ refreshing: false, problem: { kind: 'failed' } });
      else this.#set({ phase: 'error', items: [], refreshing: false, problem: { kind: 'failed' } });
    }
  }

  /**
   * Queue files for upload, one at a time in the order given. `maxBytes` is a courtesy: a file over it
   * is refused here without minting, and the server's own limit still decides.
   */
  add(files: ReadonlyArray<UploadFile & Blob>, options: { maxBytes?: number } = {}): void {
    const entries: UploadEntry[] = [];
    for (const file of files) {
      const key = `u${++this.#next}`;
      const tooBig = options.maxBytes !== undefined && file.size > options.maxBytes;
      entries.push({ key, name: file.name, size: file.size, state: tooBig ? 'failed' : 'queued', reason: tooBig ? 'too-large' : undefined });
      if (!tooBig) this.#files.set(key, file);
    }
    this.#set({ uploads: [...this.state.uploads, ...entries] });
    for (const e of entries) if (e.state === 'failed') this.options.outcome?.({ kind: 'failed', name: e.name, reason: 'too-large' });
    void this.#drain();
  }

  /** Try a failed file again. After a lost reply it sends to the same link with the same key first. */
  retry(key: string): void {
    const entry = this.state.uploads.find((u) => u.key === key);
    if (!entry || entry.state !== 'failed' || !this.#files.has(key)) return;
    this.#entry(key, { state: 'queued', reason: undefined });
    void this.#drain();
  }

  /** Forget a finished or failed entry, or take a queued one out of the line. */
  dismiss(key: string): void {
    const entry = this.state.uploads.find((u) => u.key === key);
    if (!entry || entry.state === 'uploading') return;
    this.#files.delete(key);
    this.#links.delete(key);
    this.#set({ uploads: this.state.uploads.filter((u) => u.key !== key) });
  }

  async #drain(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      for (let next = this.#queued(); next; next = this.#queued()) await this.#send(next);
    } finally {
      this.#draining = false;
    }
  }

  #queued(): UploadEntry | undefined {
    return this.state.uploads.find((u) => u.state === 'queued');
  }

  async #send(entry: UploadEntry): Promise<void> {
    const file = this.#files.get(entry.key)!;
    this.#entry(entry.key, { state: 'uploading', reason: undefined });
    let reminted = false;
    for (;;) {
      let link = this.#links.get(entry.key);
      if (link && (await this.#stored(link.before, file))) {
        // The lost reply had been stored: the file is in the list, and sending it again would store it twice.
        this.#links.delete(entry.key);
        return this.#finish(entry);
      }
      if (!link) {
        try {
          const before = new Set(this.state.items.map((i) => i.id));
          link = { url: (await this.source.mintUpload({ name: file.name, size: file.size, type: file.type })).url, key: this.deps.newKey(), before };
        } catch (error) {
          return this.#fail(entry.key, statusOf(error) === 403 ? 'forbidden' : error instanceof TypeError ? 'network' : 'failed');
        }
      }
      let status: number;
      try {
        status = (await this.deps.put(link.url, file, link.key)).status;
      } catch {
        // No answer: the link may or may not have been spent. Keep it for one retry with the same key.
        this.#links.set(entry.key, link);
        return this.#fail(entry.key, 'network');
      }
      this.#links.delete(entry.key);
      if (status === 201 || status === 200) return this.#finish(entry);
      if (status === 410 && !reminted) {
        reminted = true;
        continue;
      }
      return this.#fail(entry.key, status === 413 ? 'too-large' : status === 415 ? 'type' : status === 410 ? 'expired' : status === 403 ? 'forbidden' : 'failed');
    }
  }

  async #finish(entry: UploadEntry): Promise<void> {
    this.#files.delete(entry.key);
    this.#entry(entry.key, { state: 'done' });
    this.options.outcome?.({ kind: 'uploaded', name: entry.name });
    await this.load();
    // Shown in the list now; the line saying it was uploaded has done its work.
    this.#set({ uploads: this.state.uploads.filter((u) => u.key !== entry.key) });
  }

  /**
   * Before a retry of a request that got no answer: does the list now hold THIS file — a record not
   * there when the link was minted whose `sha256` is the file's? Name and size are not enough: they
   * would let another person's file stand for this one, which would then never be stored. No hash in
   * the list, no way to hash, a file over the platform's upload limit or a list that cannot be read
   * all say no, so the retry goes ahead (and can at worst store the file twice).
   */
  async #stored(before: ReadonlySet<string>, file: UploadFile & Blob): Promise<boolean> {
    const digest = this.deps.sha256;
    if (!digest || file.size >= MAX_HASHED) return false;
    try {
      const fresh = (await this.source.list()).filter((i) => !before.has(i.id) && typeof i.sha256 === 'string');
      if (fresh.length === 0) return false;
      const hash = (await digest(file)).toLowerCase();
      return fresh.some((i) => i.sha256!.toLowerCase() === hash);
    } catch {
      return false;
    }
  }

  #fail(key: string, reason: UploadFailure): void {
    this.#entry(key, { state: 'failed', reason });
    const entry = this.state.uploads.find((u) => u.key === key);
    if (entry) this.options.outcome?.({ kind: 'failed', name: entry.name, reason });
  }

  /** Remove a file, then read the list again. 403 is about this file; 404 or 409 means the list was stale. */
  async remove(id: string): Promise<boolean> {
    if (this.state.removing) return false;
    const remove = this.source.remove ?? this.options.remove;
    if (!remove) return false;
    this.#set({ removing: id, problem: null });
    try {
      await remove(id);
      this.#set({ removing: null });
      await this.load();
      return this.state.problem === null;
    } catch (error) {
      const status = statusOf(error);
      this.#set({ removing: null });
      if (status === 404 || status === 409) await this.load({ kind: 'stale' });
      else this.#set({ problem: { kind: status === 403 ? 'refused' : 'failed' } });
      return false;
    }
  }
}
