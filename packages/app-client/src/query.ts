/**
 * The store most apps use: TanStack Query holds the answers, shares them between the parts of a page
 * and tries a lost request again. What is written here is the two things Query does not decide for us.
 *
 * **A refusal is an answer.** Query keeps the last data when a request fails, which is right for a
 * lost connection and wrong for "you no longer have access". So a refusal replaces what was held.
 *
 * **A pending write is a layer, not an edit.** The server's answer is kept as it came, and each write
 * on its way adds a function over it. The layer goes when the write fails, or in the same step as the
 * first answer that was ASKED FOR after the write was saved. So no frame shows the row twice or not at
 * all, and two writes on their way never undo each other.
 */
import { QueryClient, QueryObserver } from '@tanstack/query-core';
import { keyOf, type Connection } from './core.js';
import type { LiveState, ReadError, ReadOf, Store, Watch } from './types.js';

/** One read's answer, with the moment it was asked for. Moments are counted, since clocks repeat and jump. */
interface Held {
  readonly askedAt: number;
  readonly pages: number;
  readonly refused?: ReadError;
  readonly data?: unknown;
  readonly hasMore?: boolean;
  readonly total?: number | undefined;
  readonly token?: string | undefined;
}

interface Layer {
  readonly as: (data: never) => unknown;
  /** Unset while the write is on its way. */
  savedAt?: number;
}

/** What the store knows of one read, however many parts of the page show it and however many pages they want. */
interface Known {
  staleAt: number;
  layers: Layer[];
  readonly redraw: Set<() => void>;
}

export interface QueryStoreOptions {
  /** The first pause before a request that got no reply, or a 5xx, is sent again. Doubled the second time, the last. */
  readonly retryAfterMs?: number;
}

const RETRIES = 2;

/** The app answered no, and will again until something changes. A limit or a timeout is not that. */
const isRefusal = (err: unknown): err is ReadError => {
  const status = (err as ReadError | undefined)?.status;
  return status !== undefined && status >= 400 && status < 500 && ![408, 425, 429].includes(status);
};

const same = (a: LiveState<unknown>, b: LiveState<unknown>): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof LiveState<unknown>>;
  return [...keys].every((k) => Object.is(a[k], b[k]));
};

export function queryStore(connection: Connection, options: QueryStoreOptions = {}): Store {
  const retryAfterMs = options.retryAfterMs ?? 1_000;
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        // Query's own listeners for focus and network start with `client.mount()`, which is never called:
        // the connection says when to ask again. Query asks when something new starts showing a read.
        retry: RETRIES,
        retryDelay: (attempt) => retryAfterMs * 2 ** attempt,
      },
    },
  });
  let moment = 0;
  const known = new Map<string, Known>();
  const knownOf = (key: string): Known => {
    let found = known.get(key);
    if (!found) known.set(key, (found = { staleAt: 0, layers: [], redraw: new Set() }));
    return found;
  };
  const heldOf = (key: string): Held[] =>
    client.getQueryCache().findAll({ queryKey: [key] }).flatMap((q) => (q.state.data ? [q.state.data as Held] : []));

  /** Drops each saved layer that every held answer already includes, and forgets a read nobody shows. */
  const tidy = (): void => {
    for (const [key, read] of known) {
      if (read.layers.some((l) => l.savedAt !== undefined)) {
        const held = heldOf(key);
        read.layers = read.layers.filter((l) => l.savedAt === undefined || held.some((h) => h.askedAt < l.savedAt!));
      }
      if (read.layers.length === 0 && read.redraw.size === 0) known.delete(key);
    }
  };

  const watch = <T>(read: ReadOf<T>): Watch<T> => {
    const key = keyOf(read);
    const live = connection.live(read);
    let pages = 1;
    /** The latest answer, kept while one more page is fetched. */
    let held: Held | undefined;

    const query = () => {
      // Fixed here: parts of the page that show as many pages share this query, and run whichever made it last.
      const asked = pages;
      return {
        queryKey: [key, asked],
        queryFn: async ({ signal }: { signal: AbortSignal }): Promise<Held> => {
          const before = client.getQueryData<Held>([key, asked]);
          for (;;) {
            const askedAt = ++moment;
            let answer: Held;
            try {
              const got = await live.read({ pages: asked, have: before?.token });
              answer = got.same ? { ...before!, askedAt } : { ...got, askedAt, pages: asked };
            } catch (err) {
              if (!isRefusal(err)) throw err;
              answer = { refused: err, askedAt, pages: asked };
            }
            // Something was written after this was asked for: the answer may be from before it.
            if (!signal.aborted && (known.get(key)?.staleAt ?? 0) >= askedAt) continue;
            // Each number of pages is held apart. Those on the screen are asked for again; the rest would keep
            // rows the app has just refused, and show them when the page is opened again.
            if (answer.refused && !signal.aborted) client.removeQueries({ queryKey: [key], type: 'inactive' });
            return answer;
          }
        },
      };
    };
    const observer = new QueryObserver<Held, ReadError>(client, query());

    const draw = (): LiveState<T> => {
      const now = observer.getCurrentResult();
      held = now.data ?? held;
      if (held?.refused) return { status: 'refused', data: undefined, error: held.refused };
      const error = now.error ?? undefined;
      if (!held) return error ? { status: 'failed', data: undefined, error } : { status: 'loading', data: undefined, error: undefined };
      const { askedAt } = held;
      const layers = (known.get(key)?.layers ?? []).filter((l) => l.savedAt === undefined || askedAt < l.savedAt);
      const data = layers.reduce((under, l) => l.as(under as never), held.data);
      return {
        status: 'ready',
        data: data as T,
        hasMore: held.hasMore ?? false,
        // A row that is added or taken away before the server has counted it is in the number too.
        total: held.total === undefined ? undefined : held.total + (data as unknown[]).length - (held.data as unknown[]).length,
        refreshing: now.isFetching,
        error,
      };
    };
    let state = draw();

    return {
      state: () => state,
      subscribe(changed) {
        const redraw = () => {
          const next = draw();
          if (same(state, next)) return;
          state = next;
          changed();
        };
        const mine = knownOf(key);
        mine.redraw.add(redraw);
        const ended = [
          observer.subscribe(() => {
            redraw();
            tidy();
          }),
          live.onStale(() => {
            mine.staleAt = ++moment;
            void client.invalidateQueries({ queryKey: [key] });
          }),
        ];
        redraw();
        return () => {
          for (const end of ended) end();
          mine.redraw.delete(redraw);
          tidy();
        };
      },
      more() {
        if (state.status !== 'ready' || !state.hasMore || held!.pages < pages) return;
        pages++;
        observer.setOptions(query());
      },
    };
  };

  return {
    watch,
    async act(write, { show = [] as never } = {}) {
      const added = (show as readonly (readonly [ReadOf<unknown>, Layer['as']])[]).map(([read, as]) => {
        const layer: Layer = { as };
        const read_ = knownOf(keyOf(read));
        read_.layers.push(layer);
        return { read: read_, layer };
      });
      const redraw = () => {
        for (const { read } of added) for (const fn of [...read.redraw]) fn();
      };
      redraw();
      try {
        const result = await write();
        for (const { layer } of added) layer.savedAt = ++moment;
        return result;
      } catch (err) {
        for (const { read, layer } of added) read.layers = read.layers.filter((l) => l !== layer);
        redraw();
        throw err;
      } finally {
        // After a refusal too: a reply that was lost on the way may belong to a write that was saved.
        connection.stale();
        tidy();
      }
    },
  };
}
