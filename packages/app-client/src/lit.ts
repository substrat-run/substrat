/** `live` for a Lit element: `items = live(this, () => reads.listItems({ listId: this.listId }))`. */
import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { keyOf } from './core.js';
import { startedStore, type LiveState, type ReadOf, type Watch } from './types.js';

export { act } from './types.js';
export type { LiveState, ReadOf } from './types.js';

export type Live<T> = LiveState<T> & {
  /** Show one page of rows more. */
  more(): void;
};

const IDLE: LiveState<never> = { status: 'idle', data: undefined, error: undefined };

class LiveController<T> implements ReactiveController {
  #watch: Watch<T> | undefined;
  #key: string | undefined;
  #end: (() => void) | undefined;

  constructor(readonly host: ReactiveControllerHost, readonly read: () => ReadOf<T> | undefined) {
    host.addController(this);
  }

  get #state(): LiveState<T> {
    return this.#watch?.state() ?? IDLE;
  }
  get status() {
    return this.#state.status;
  }
  get data() {
    return this.#state.data;
  }
  get error() {
    return this.#state.error;
  }
  get hasMore() {
    return this.#state.status === 'ready' && this.#state.hasMore;
  }
  get total() {
    return this.#state.status === 'ready' ? this.#state.total : undefined;
  }
  get refreshing() {
    return this.#state.status === 'ready' && this.#state.refreshing;
  }
  more(): void {
    this.#watch?.more();
  }

  /** Before each render, so a changed property is a changed read in the same frame. */
  hostUpdate(): void {
    const read = this.read();
    const key = read && keyOf(read);
    if (key === this.#key) return;
    this.hostDisconnected();
    this.#key = key;
    this.#watch = read && startedStore().watch(read);
    this.hostConnected();
  }
  hostConnected(): void {
    this.#end ??= this.#watch?.subscribe(() => this.host.requestUpdate());
  }
  hostDisconnected(): void {
    this.#end?.();
    this.#end = undefined;
  }
}

export function live<T>(host: ReactiveControllerHost, read: () => ReadOf<T> | undefined): Live<T> {
  return new LiveController(host, read) as unknown as Live<T>;
}
