/** The names an app sees. None of them is a name from the library an adapter is built on. */

/**
 * A read that is named and not made: `reads.listItems({ listId })` in the generated client. Declared
 * here in the same shape, because the generated file imports nothing.
 */
export interface ReadOf<T> {
  readonly operation: string;
  readonly method: string;
  readonly input?: Record<string, unknown>;
  readonly paged?: true;
  readonly alone?: true;
  readonly answers?: T;
}

/** Why a read has no answer, or no fresh one. `status` is absent when no reply came at all. */
export type ReadError = Error & { readonly status?: number; readonly body?: unknown };

/** What a page shows for one read. `data` is there exactly when `status` is `ready`. */
export type LiveState<T> =
  /** Nothing was asked for: the page has no list selected yet, say. */
  | { readonly status: 'idle'; readonly data: undefined; readonly error: undefined }
  | { readonly status: 'loading'; readonly data: undefined; readonly error: undefined }
  | {
      readonly status: 'ready';
      readonly data: T;
      /** There are more rows; `more()` asks for them. */
      readonly hasMore: boolean;
      /** How many rows there are in all, from a read that declares it. */
      readonly total: number | undefined;
      /** A request for this read is on its way. */
      readonly refreshing: boolean;
      /** The latest refresh failed, and `data` is what the page had before it. */
      readonly error: ReadError | undefined;
    }
  /** The app said no: signed out, no access, gone. What the page had is dropped, and an access given back shows it again. */
  | { readonly status: 'refused'; readonly data: undefined; readonly error: ReadError }
  /** No answer has ever come. It is asked for again by itself. */
  | { readonly status: 'failed'; readonly data: undefined; readonly error: ReadError };

/** What a page holds for one read it shows. Asking starts at the first `subscribe`. */
export interface Watch<T> {
  /** The same object until something changed. */
  state(): LiveState<T>;
  subscribe(changed: () => void): () => void;
  /** Show one page of rows more. */
  more(): void;
}

/** A read and what it looks like while a write is on its way: `[reads.listItems({ listId }), (rows) => [...rows, draft]]`. */
export type Shown<T> = readonly [read: ReadOf<T>, as: (data: T) => T];

export interface ActOptions<S extends readonly unknown[]> {
  readonly show?: { readonly [K in keyof S]: Shown<S[K]> };
}

/** What an adapter gives the framework parts. An app makes one at its start and hands it to `start`. */
export interface Store {
  watch<T>(read: ReadOf<T>): Watch<T>;
  act<R, S extends readonly unknown[] = []>(write: () => Promise<R>, options?: ActOptions<S>): Promise<R>;
}

let started: Store | undefined;

/** The one line in an app's start: `start(queryStore(connect(api)))`. */
export function start(store: Store): void {
  started = store;
}

export function startedStore(): Store {
  if (!started) throw new Error('@substrat-run/app-client: call start(queryStore(connect(api))) before the first page is drawn');
  return started;
}

/**
 * A write, and what the page shows while it is on its way. Everything the page shows is asked for
 * again when the write has ended, whichever way.
 */
export const act: Store['act'] = (write, options) => startedStore().act(write, options);
