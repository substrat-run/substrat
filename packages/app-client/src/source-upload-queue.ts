import { SOURCE_UPLOAD_CLIENT_LIMITS, SourceUploadError, abortSourceUpload, uploadSourceFile, type SourceUploadSteps, type UploadOptions, type UploadResult } from './source-upload-file.js';

/**
 * Many files, a few at a time. The platform lets one person hold {@link SOURCE_UPLOAD_CLIENT_LIMITS.openPerPerson}
 * uploads open in a scope and 100 GiB declared across them; a sixth start is refused. The queue keeps
 * under both on its own, and starts the next file when one ends, however it ends.
 *
 * A session the platform keeps open after a `refused` upload (a name that is taken, say) counts toward
 * the five until it ends, so the queue aborts it: only a refusal that cannot be resumed, and the session's
 * own record is of no use. A `failed` upload keeps its session, for the app to resume or abort.
 *
 * It counts only what it started. Another tab, or a failed upload whose session is still open (it
 * resumes, so it is kept), takes a share the queue cannot see: a start the platform refuses for the
 * caps (`rate_limited`) while the queue has uploads of its own open waits for one of them to end and is
 * tried again; with none of its own open, it is given to the person.
 */
export type QueuedState = 'queued' | 'uploading' | 'done' | 'failed' | 'cancelled';

export interface QueueOptions {
  /** Uploads open at once. 5 by default, the platform's `SOURCE_UPLOADS_OPEN_PER_PERSON`; a lower number is the app's choice. */
  maxOpen?: number;
  /** Declared bytes open at once. 100 GiB by default, the platform's. */
  maxOpenBytes?: number;
  /** Options every upload starts from; an `add` may override them. */
  defaults?: UploadOptions;
  /** The upload to run. `uploadSourceFile`; replaced only by a test. */
  upload?: typeof uploadSourceFile;
}

export interface QueuedUpload {
  readonly file: Blob & { name?: string };
  readonly state: QueuedState;
  /** Bytes the storage has taken, while uploading. */
  readonly loaded: number;
  readonly total: number;
  readonly result: UploadResult | undefined;
  readonly error: SourceUploadError | undefined;
  /** Settles when this file's upload does. Rejects with the {@link SourceUploadError} it ended with. */
  readonly done: Promise<UploadResult>;
  /** Leaves the queue if it has not started, and cancels (and aborts the session) if it has. */
  cancel(): void;
}

class Item implements QueuedUpload {
  state: QueuedState = 'queued';
  loaded = 0;
  result: UploadResult | undefined;
  error: SourceUploadError | undefined;
  readonly total: number;
  readonly done: Promise<UploadResult>;
  readonly stop = new AbortController();
  /** Held back until some other upload ends, after the platform refused a start for its caps. */
  waitForEnd = false;
  resolve!: (r: UploadResult) => void;
  reject!: (e: SourceUploadError) => void;
  constructor(
    readonly file: Blob & { name?: string },
    readonly steps: SourceUploadSteps,
    readonly options: UploadOptions,
    private readonly changed: () => void,
  ) {
    this.total = file.size;
    this.done = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    // A failure is on `error` and `state`; an app that never reads `done` is not left with an unhandled rejection.
    this.done.catch(() => undefined);
  }
  cancel(): void {
    if (this.state === 'queued') {
      this.state = 'cancelled';
      this.error = new SourceUploadError('cancelled', 'cancelled before it started');
      this.reject(this.error);
      this.changed();
    } else if (this.state === 'uploading') {
      this.stop.abort();
    }
  }
}

export class SourceUploadQueue {
  private readonly items: Item[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly maxOpen: number;
  private readonly maxOpenBytes: number;
  private readonly defaults: UploadOptions;
  private readonly upload: typeof uploadSourceFile;

  constructor(options: QueueOptions = {}) {
    this.maxOpen = Math.max(1, Math.min(options.maxOpen ?? SOURCE_UPLOAD_CLIENT_LIMITS.openPerPerson, SOURCE_UPLOAD_CLIENT_LIMITS.openPerPerson));
    this.maxOpenBytes = Math.min(options.maxOpenBytes ?? SOURCE_UPLOAD_CLIENT_LIMITS.openBytesPerPerson, SOURCE_UPLOAD_CLIENT_LIMITS.openBytesPerPerson);
    this.defaults = options.defaults ?? {};
    this.upload = options.upload ?? uploadSourceFile;
  }

  /** Every file added, in order, finished ones included. */
  get uploads(): readonly QueuedUpload[] {
    return this.items;
  }
  /** Uploads started and not yet ended. */
  get open(): number {
    return this.items.filter((i) => i.state === 'uploading').length;
  }
  /** Declared bytes of those. */
  get openBytes(): number {
    return this.items.filter((i) => i.state === 'uploading').reduce((n, i) => n + i.total, 0);
  }

  /** Called whenever any file's state or progress changes. Returns what stops it. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Put a file in the queue. `steps` are this file's own: each may name the folder it goes to. */
  add(file: Blob & { name?: string; lastModified?: number }, steps: SourceUploadSteps, options: UploadOptions = {}): QueuedUpload {
    const item = new Item(file, steps, { ...this.defaults, ...options }, () => this.changed());
    this.items.push(item);
    // The file's own signal cancels it while it waits, not only when its turn comes.
    const own = options.signal;
    if (own) {
      if (own.aborted) item.cancel();
      else {
        const onAbort = () => item.cancel();
        own.addEventListener('abort', onAbort, { once: true });
        void item.done.then(
          () => own.removeEventListener('abort', onAbort),
          () => own.removeEventListener('abort', onAbort),
        );
      }
    }
    this.pump();
    return item;
  }

  /** Forget the files that have ended. */
  clearEnded(): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const s = this.items[i]?.state;
      if (s === 'done' || s === 'failed' || s === 'cancelled') this.items.splice(i, 1);
    }
    this.changed();
  }

  private changed(): void {
    for (const l of [...this.listeners]) l();
  }

  private pump(): void {
    // First in, first out: a file is not passed over, so a large one is not starved by the small ones behind it.
    for (;;) {
      const next = this.items.find((i) => i.state === 'queued');
      if (!next) break;
      if (this.open >= this.maxOpen) break;
      if (this.open > 0 && (next.waitForEnd || this.openBytes + next.total > this.maxOpenBytes)) break;
      if (next.waitForEnd) next.waitForEnd = false;
      void this.run(next);
    }
    this.changed();
  }

  private async run(item: Item): Promise<void> {
    item.state = 'uploading';
    item.loaded = 0;
    let requeued = false;
    const outside = item.options.signal;
    const onOutside = () => item.stop.abort(outside?.reason);
    if (outside?.aborted) item.stop.abort();
    outside?.addEventListener('abort', onOutside, { once: true });
    this.changed();
    try {
      const result = await this.upload(item.file, item.steps, {
        ...item.options,
        signal: item.stop.signal,
        onProgress: (p) => {
          item.loaded = p.loaded;
          item.options.onProgress?.(p);
          this.changed();
        },
      });
      item.result = result;
      item.loaded = item.total;
      item.state = 'done';
      item.resolve(result);
    } catch (raw) {
      const error = raw instanceof SourceUploadError ? raw : new SourceUploadError('failed', 'the upload failed', { cause: raw });
      // The platform's caps held a start back while this queue has uploads of its own open: wait for one.
      if (error.code === 'rate_limited' && error.sessionId === undefined && this.open > 1) {
        item.state = 'queued';
        item.waitForEnd = true;
        requeued = true;
      } else {
        item.error = error;
        item.state = error.kind === 'cancelled' ? 'cancelled' : 'failed';
        item.reject(error);
        if (error.kind === 'refused' && error.sessionId !== undefined && !error.resumable) {
          void abortSourceUpload(item.steps, error.sessionId).catch(() => undefined);
        }
      }
    } finally {
      outside?.removeEventListener('abort', onOutside);
      // Something ended, which is what a held-back start was waiting for (unless it is that start, going back in).
      if (!requeued) for (const i of this.items) i.waitForEnd = false;
      this.pump();
    }
  }
}

/** A queue for many files. See {@link SourceUploadQueue}. */
export const createSourceUploadQueue = (options?: QueueOptions): SourceUploadQueue => new SourceUploadQueue(options);
