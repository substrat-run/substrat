/**
 * An operation declared to wait, on the wire (D-90, K-77 "It answers 200 or 202"): the route waits
 * for the process the call started and answers with its end, or with where to follow it. The scope
 * side (which run a call started, and who may read it) is held on both adapters by
 * `processContractSuite`; here the stub stands in for it.
 */
import { describe, expect, it } from 'vitest';
import { Hono, type Context } from 'hono';
import type { ProcessRunStatus } from '@substrat-run/contracts';
import type { InvokeOptions } from '@substrat-run/kernel';
import { mountOperations } from '../src/operations-routes.js';

const review = { input: {}, http: { method: 'POST', path: '/docs/{docId}/review' }, waits: { job: 'review' } } as const;
const runOf = (status: ProcessRunStatus['status']): ProcessRunStatus => ({
  id: 'r1',
  job: 'review',
  status,
  startedAt: '2026-12-11T22:00:00.000Z',
  endedAt: status === 'running' ? null : '2026-12-11T22:00:01.000Z',
});

/** A stub whose call starts run `r1` (unless `starts` is false) and whose status reads answer `statuses` in turn, the last one for good. */
function harness(
  statuses: (ProcessRunStatus | null)[],
  opts: {
    starts?: boolean;
    maxWaitMs?: number;
    ops?: Record<string, object>;
    readFails?: boolean;
    readHangs?: boolean;
    app?: Hono;
    respond?: (c: Context, result: unknown) => Response;
  } = {},
) {
  const app = opts.app ?? new Hono();
  let reads = 0;
  mountOperations(
    app,
    opts.ops ?? { 'doc/review': review },
    async () =>
      ({
        invoke: async (_name: string, _input: unknown, options?: InvokeOptions) => {
          if (opts.starts !== false) options?.onProcessStarted?.({ job: 'review', runId: 'r1' });
          return { docId: 'd1' };
        },
        runStatus: async (runId: string) => {
          if (opts.readFails) throw new TypeError('The RPC receiver does not implement the method "processRunStatus".');
          if (opts.readHangs) return new Promise(() => {});
          return runId === 'r1' ? (statuses[Math.min(reads++, statuses.length - 1)] ?? null) : null;
        },
      }) as never,
    { maxWaitMs: opts.maxWaitMs ?? 1000, waitPollMs: 1, ...(opts.respond ? { respond: opts.respond } : {}) },
  );
  return { app, reads: () => reads };
}

describe('an operation declared to wait (D-90)', () => {
  it('answers 200 with its own result and the run’s end when the run ends within the wait', async () => {
    const { app } = harness([runOf('running'), runOf('running'), runOf('done')]);
    const res = await app.request('/api/docs/d1/review', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: 'done', result: { docId: 'd1' }, run: runOf('done') });
  });

  it.each([
    ['the wait runs out', undefined, 20],
    ['the caller asks not to wait', 'respond-async', 1000],
  ])('answers 202 with where to follow the run when %s', async (_, prefer, maxWaitMs) => {
    const { app, reads } = harness([runOf('running')], { maxWaitMs });
    const res = await app.request('/api/docs/d1/review', { method: 'POST', headers: prefer ? { prefer } : {} });
    expect(res.status).toBe(202);
    expect(res.headers.get('location')).toBe('/api/runs/r1');
    expect(await res.json()).toEqual({ outcome: 'accepted', handle: 'r1', result: { docId: 'd1' } });
    if (prefer) expect(reads()).toBe(1);

    const followed = await app.request('/api/runs/r1');
    expect(followed.status).toBe(200);
    expect(await followed.json()).toEqual(runOf('running'));
  });

  it.each([
    ['its status read is refused, as by an older scope object during a rollout', { readFails: true }],
    ['its status reads as nobody’s', {}],
    ['its status read outlasts the wait, as one queued behind other work in the scope', { readHangs: true, maxWaitMs: 20 }],
  ])('answers 202, never done, for a run the call started when %s', async (_, opts) => {
    const { app } = harness([null], opts);
    const res = await app.request('/api/docs/d1/review', { method: 'POST' });
    expect(res.status).toBe(202);
    expect(res.headers.get('location')).toBe('/api/runs/r1');
    expect(await res.json()).toEqual({ outcome: 'accepted', handle: 'r1', result: { docId: 'd1' } });
  });

  it('says where to follow the run as a prefixed app serves it, under the envelope the app owns', async () => {
    const { app } = harness([runOf('running')], {
      app: new Hono().basePath('/v1'),
      maxWaitMs: 5,
      respond: (c, result) => c.json({ ok: true, result }, 200),
    });
    const res = await app.request('/v1/api/docs/d1/review', { method: 'POST' });
    expect(res.status).toBe(202);
    expect(res.headers.get('location')).toBe('/v1/api/runs/r1');
    expect(await res.json()).toEqual({ ok: true, result: { outcome: 'accepted', handle: 'r1', result: { docId: 'd1' } } });
    expect((await app.request('/v1/api/runs/r1')).status).toBe(200);
  });

  it('answers 200 with no run when the call started none', async () => {
    const { app } = harness([runOf('running')], { starts: false });
    const res = await app.request('/api/docs/d1/review', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ outcome: 'done', result: { docId: 'd1' }, run: null });
  });

  it('answers 404 at the status address for a run the person may not read, as for one that is not there', async () => {
    const { app } = harness([null]);
    expect((await app.request('/api/runs/r1')).status).toBe(404);
    expect((await app.request('/api/runs/r2')).status).toBe(404);
  });

  it('mounts the status address only when an operation waits, and refuses a mount whose own route answers there', async () => {
    const plain = harness([runOf('done')], { ops: { 'doc/edit': { input: {}, http: { method: 'POST', path: '/docs/{docId}' } } } });
    expect((await plain.app.request('/api/runs/r1')).status).toBe(404);
    for (const path of ['/runs/{id}', '/runs/special']) {
      expect(() => harness([], { ops: { 'doc/review': review, 'doc/run': { input: {}, http: { method: 'GET', path } } } })).toThrow(
        /'doc\/run' is bound to GET \/runs\/(\{id\}|special), which answers at \/api\/runs\/:runId/,
      );
    }
  });
});
