/** An app that serves two reads and speaks the exchange. What it did is in `requests`. */
import { vi } from 'vitest';
import type { ReadOf } from '../src/index.js';

export interface Row {
  id: string;
  text: string;
}
interface Asked {
  id: string;
  operation: string;
  input?: { listId?: string };
  pages?: number;
  have?: string;
}

const PAGE = 2;
const refusal = (status: number) => Object.assign(new Error(`refused ${status}`), { status });

export const list = (listId = 'L'): ReadOf<Row[]> => ({ operation: 'list', method: 'list', input: { listId }, paged: true });
export const count: ReadOf<{ n: number }> = { operation: 'count', method: 'count' };

export function fakeApp() {
  let rows: Row[] = [{ id: '1', text: 'Milk' }];
  const app = {
    /** One entry per request the page made: the operations in a batch, or the method called. */
    requests: [] as (string | string[])[],
    /** Answers every batch with this status instead. */
    status: 200,
    /** How many reads it had nothing new for. */
    same: 0,
    /** Answers these, by operation, whatever they ask. */
    instead: new Map<string, object>(),
    refuse: undefined as number | undefined,
    set(next: Row[]) {
      rows = next;
    },
    rows: () => rows,
    /** Resolves when the answer may leave. What it says is decided when the request arrives. */
    reply: async () => {},

    async askReads(body: unknown): Promise<Response> {
      const { reads } = body as { reads: Asked[] };
      app.requests.push(reads.map((r) => r.operation));
      const answers = reads.map(({ id, operation, pages = 1, have }) => {
        const instead = app.instead.get(operation);
        if (instead) return { id, ...instead };
        if (app.refuse) return { id, problem: { status: app.refuse, detail: 'no access' } };
        const body = operation === 'count' ? { result: { n: rows.length } } : { result: rows.slice(0, pages * PAGE), more: rows.length > pages * PAGE };
        const token = JSON.stringify(body);
        if (token === have) app.same++;
        return token === have ? { id, same: true, token } : { id, ...body, token };
      });
      const { status } = app;
      await app.reply();
      return new Response(JSON.stringify({ v: 1, answers }), { status });
    },
    async list({ listId }: { listId: string }) {
      app.requests.push(`list ${listId}`);
      if (app.refuse) throw refusal(app.refuse);
      return app.page(0);
    },
    async count() {
      app.requests.push('count');
      return { n: rows.length };
    },
    page: (from: number) => ({ entries: rows.slice(from, from + PAGE), next: rows.length > from + PAGE ? String(from + PAGE) : null, total: null }),
    async follow(next: string) {
      app.requests.push(`follow ${next}`);
      return app.page(Number(next));
    },
  };
  return app;
}

/** Moves the clock a test has stopped, and lets everything due by then run. */
export const wait = (ms = 10) => vi.advanceTimersByTimeAsync(ms);
