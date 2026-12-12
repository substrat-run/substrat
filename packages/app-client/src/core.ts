/**
 * The part without dependencies: it sends what is asked for in one tick as one request, and says when
 * a read should be asked for again. It keeps no data, no retry rule and no state a page would show;
 * those are an adapter's.
 *
 * A read is asked for again when the tab is looked at again, after the person's own write, when the
 * scope says on the signal socket that its answer changed, and every minute while the tab is visible
 * unless the socket vouches for it. An answer that did not change comes back as `same`, so most of
 * those requests are small.
 */
import { signalsFor, type SignalOptions } from './signals.js';
import type { ReadError, ReadOf } from './types.js';

/** The exchange this library speaks. `@substrat-run/vertical-host` calls it `READS_VERSION`. */
const VERSION = 1;
/** Most reads one request may carry. The app's own limit can be lower; it then refuses, and each goes alone. */
const READS_PER_REQUEST = 32;
export const POLL_EVERY_MS = 60_000;

/** What this needs of the generated client: `askReads`, `follow` for a paged read, and a method per read. */
export interface ReadsClient {
  askReads(body: unknown): Promise<Response>;
}

export type Answer =
  | { readonly same: true; readonly token: string }
  | {
      readonly same?: undefined;
      readonly data: unknown;
      readonly hasMore: boolean;
      readonly total: number | undefined;
      /** Absent when the read was made by its own route. */
      readonly token: string | undefined;
    };

export interface AskOptions {
  /** How many pages of a paged read, counted from the start. */
  readonly pages?: number;
  /** The token of the answer the caller holds. */
  readonly have?: string | undefined;
}

export interface LiveRead {
  readonly key: string;
  /** Rejects with a `ReadError`. */
  read(options?: AskOptions): Promise<Answer>;
  /** Calls back when the read should be asked for again, until the returned function is called. */
  onStale(fn: () => void): () => void;
}

export interface Connection {
  live(read: ReadOf<unknown>): LiveRead;
  /** Everything watched may have changed. An adapter calls it after a write. */
  stale(): void;
  /** Stops the clock and the listeners. A page never needs it; a test does. */
  close(): void;
}

export interface ConnectOptions extends SignalOptions {
  readonly pollEveryMs?: number;
}

/** The same input gives the same key, in whatever order its fields were written. */
function stable(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      v !== null && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
        : v,
    ) ?? ''
  );
}

export const keyOf = (read: ReadOf<unknown>): string => `${read.operation} ${stable(read.input ?? {})}`;

export const readError = (status: number | undefined, message: string, body?: unknown): ReadError =>
  Object.assign(new Error(message), { name: 'ReadError', ...(status === undefined ? {} : { status }), body });

interface Page {
  readonly entries: readonly unknown[];
  readonly next: string | null;
  readonly total: number | null;
}

interface Asked {
  readonly read: ReadOf<unknown>;
  readonly pages: number;
  readonly have: string | undefined;
  readonly resolve: (answer: Answer) => void;
  readonly reject: (error: unknown) => void;
}

type WireAnswer = { readonly id: string } & (
  | { readonly result: unknown; readonly more?: boolean; readonly total?: number; readonly token: string }
  | { readonly same: true; readonly token: string }
  | { readonly problem: { readonly status?: number; readonly title?: string; readonly detail?: string }; readonly token?: string }
  | { readonly later: true }
  | { readonly alone: true }
);

/** What the body says, if it is JSON. Rejects when the connection went before all of it had come: that request is lost. */
const bodyOf = async (res: Response): Promise<unknown> => {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export function connect(client: ReadsClient, options: ConnectOptions = {}): Connection {
  const signals = signalsFor(options);
  let queue: { readonly asked: Map<string, { entry: Asked; promise: Promise<Answer> }> } | undefined;
  /** Off once the app turned out not to serve the batch: every read is then made by its own route. */
  let together = true;

  const byItself = async ({ read, pages, resolve, reject }: Asked): Promise<void> => {
    try {
      const methods = client as unknown as Record<string, (input?: unknown) => Promise<unknown>>;
      const first = await methods[read.method]!(read.input);
      if (!read.paged) return resolve({ data: first, hasMore: false, total: undefined, token: undefined });
      let page = first as Page;
      const rows = [...page.entries];
      for (let n = 1; n < pages && page.next !== null; n++) {
        page = (await methods['follow']!(page.next)) as Page;
        rows.push(...page.entries);
      }
      resolve({ data: rows, hasMore: page.next !== null, total: (first as Page).total ?? undefined, token: undefined });
    } catch (err) {
      reject(err);
    }
  };

  const send = async (asked: readonly Asked[]): Promise<void> => {
    if (!together) return void asked.map(byItself);
    let answers: readonly WireAnswer[];
    try {
      const res = await client.askReads({
        v: VERSION,
        reads: asked.map(({ read, pages, have }, i) => ({
          id: String(i),
          operation: read.operation,
          ...(read.input === undefined ? {} : { input: read.input }),
          ...(read.paged ? { pages } : {}),
          ...(have === undefined ? {} : { have }),
        })),
      });
      const body = await bodyOf(res);
      const found = (body as { answers?: unknown } | undefined)?.answers;
      if (res.ok && Array.isArray(found)) {
        answers = found as WireAnswer[];
        signals.served(true);
      } else if (res.ok || res.status === 404 || res.status === 405) {
        // Not served here, or a page of the app's own answered. The routes are, so nothing is lost but the
        // batching, and no socket is asked for where no batch is.
        together = false;
        signals.served(false);
        return void asked.map(byItself);
      } else if (res.status === 400 || res.status === 413) {
        // One read the request could not carry refuses all of them; alone, only that one is.
        return void asked.map(byItself);
      } else {
        const problem = body as { detail?: string; title?: string; error?: string } | undefined;
        throw readError(res.status, problem?.detail ?? problem?.title ?? problem?.error ?? `the app answered ${res.status}`, body);
      }
    } catch (err) {
      for (const { reject } of asked) reject(err);
      return;
    }
    const byId = new Map(answers.map((a) => [a.id, a]));
    const later = asked.filter((_, i) => 'later' in (byId.get(String(i)) ?? {}));
    asked.forEach((entry, i) => {
      const answer = byId.get(String(i));
      if (!answer || 'alone' in answer) void byItself(entry);
      else if ('same' in answer) entry.resolve({ same: true, token: answer.token });
      else if ('problem' in answer) {
        const { problem } = answer;
        const refused = readError(problem.status, problem.detail ?? problem.title ?? 'the read was refused', problem);
        // A refusal is an answer too: its token is what the page holds for the socket.
        entry.reject(answer.token === undefined ? refused : Object.assign(refused, { token: answer.token }));
      } else if ('result' in answer) {
        entry.resolve({ data: answer.result, hasMore: answer.more ?? false, total: answer.total, token: answer.token });
      }
    });
    // A request that answered nothing would be sent again for ever.
    if (later.length === asked.length) later.map(byItself);
    else if (later.length > 0) await send(later);
  };

  const flush = (): void => {
    const all = [...queue!.asked.values()].map(({ entry }) => entry);
    queue = undefined;
    const batch = all.filter(({ read }) => !read.alone);
    all.filter(({ read }) => read.alone).map(byItself);
    for (let i = 0; i < batch.length; i += READS_PER_REQUEST) void send(batch.slice(i, i + READS_PER_REQUEST));
  };

  const ask = (read: ReadOf<unknown>, { pages = 1, have }: AskOptions = {}): Promise<Answer> => {
    // A task and not a microtask: the parts of a page that draw one after another still share a request.
    if (!queue) {
      queue = { asked: new Map() };
      setTimeout(flush, 0);
    }
    const id = `${keyOf(read)} ${pages} ${have ?? ''}`;
    const already = queue.asked.get(id);
    if (already) return already.promise;
    let entry!: Asked;
    const promise = new Promise<Answer>((resolve, reject) => (entry = { read, pages, have, resolve, reject }));
    queue.asked.set(id, { entry, promise });
    return promise;
  };

  const call = (fns: readonly (() => void)[]) => {
    for (const fn of fns) fn();
  };
  const stale = (): void => {
    signals.owe();
    call(signals.due(true));
  };
  const page = typeof document === 'undefined' ? undefined : document;
  const visible = () => page?.visibilityState !== 'hidden';
  const lookedAt = () => {
    if (!visible()) return;
    signals.lookedAt();
    call(signals.due(true));
  };
  const clock = setInterval(() => {
    if (visible()) call(signals.due(false));
  }, options.pollEveryMs ?? POLL_EVERY_MS);
  page?.addEventListener('visibilitychange', lookedAt);
  if (page) addEventListener('online', lookedAt);

  return {
    live: (read) => {
      const key = keyOf(read);
      return {
        key,
        read: (asked) => {
          const n = signals.asking(key, asked?.pages ?? 1);
          return ask(read, asked).then(
            (answer) => {
              signals.answered(key, n, answer.token, false);
              return answer;
            },
            (err: unknown) => {
              const token = (err as { token?: unknown } | null)?.token;
              signals.answered(key, n, typeof token === 'string' ? token : undefined, typeof token !== 'string');
              throw err;
            },
          );
        },
        // Its own function there, so two watchers that pass the same one do not end each other.
        onStale: (fn) => signals.watch(read, key, fn),
      };
    },
    stale,
    close() {
      clearInterval(clock);
      signals.close();
      page?.removeEventListener('visibilitychange', lookedAt);
      if (page) removeEventListener('online', lookedAt);
    },
  };
}
