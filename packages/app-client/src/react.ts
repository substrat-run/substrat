/** `useLive` for a React component: `const items = useLive(reads.listItems({ listId }))`. */
import { useMemo, useSyncExternalStore } from 'react';
import { keyOf } from './core.js';
import { startedStore, type LiveState, type ReadOf, type Watch } from './types.js';

export { act } from './types.js';
export type { LiveState, ReadOf } from './types.js';

export type Live<T> = LiveState<T> & {
  /** Show one page of rows more. */
  more(): void;
};

const IDLE: LiveState<never> = { status: 'idle', data: undefined, error: undefined };
const nothing: Watch<never> = { state: () => IDLE, subscribe: () => () => {}, more: () => {} };

/** The read may be made anew in every render; what counts is which read it is. */
export function useLive<T>(read: ReadOf<T> | undefined): Live<T> {
  const key = read && keyOf(read);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const watch = useMemo((): Watch<T> => (read ? startedStore().watch(read) : nothing), [key]);
  const state = useSyncExternalStore(watch.subscribe, watch.state, watch.state);
  return useMemo(() => ({ ...state, more: watch.more }), [state, watch]);
}
