/**
 * `POST /api/reads` (#4361) against a REAL `SqliteScopeHost`. What a batch means is held by
 * `readTogetherContractSuite`; here it is the wire: that a read answers what its own route answers, and
 * that a read the app answers in its own way is sent back to that route.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { platformActorId, principalId, scopeId, tenantId, z } from '@substrat-run/contracts';
import { ulid, type ScopeStub } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { readTogetherMod } from '@substrat-run/contract-tests';
import { mountOperations, type MountOperationsOptions } from '../src/operations-routes.js';
import { problemResponse } from '../src/errors.js';
import { invocationLog } from '../src/invocation-log.js';

const operations = {
  'together/add': { input: z.object({}), http: { method: 'POST', path: '/notes' } },
  'together/list': { paged: { over: { entity: 'togethernote', sortable: ['id'] } }, http: { method: 'GET', path: '/notes' } },
  'together/count': { input: z.object({ label: z.string() }), http: { method: 'GET', path: '/count/{label}' } },
  'together/refused': { http: { method: 'GET', path: '/refused' } },
  'together/noted': { http: { method: 'GET', path: '/noted' } },
  // Declares `concurrency`, so its own route sends the tag the next write needs.
  'together/clock': { concurrency: { over: 'togethernote', idFrom: 'id' }, http: { method: 'GET', path: '/clock/{id}' } },
} as const;

const dir = mkdtempSync(join(tmpdir(), 'substrat-reads-'));
const host = new SqliteScopeHost({ dir });
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
const alice = principalId.parse(ulid());

const appWith = (
  options: MountOperationsOptions = { reads: true },
  before: (app: Hono) => void = () => undefined,
  stub: () => Promise<ScopeStub> = () => host.getScope(alice, t, s),
) => {
  const app = new Hono();
  app.onError((err, c) => problemResponse(c, err));
  before(app);
  mountOperations(app, operations, stub, options);
  return app;
};
const ask = async (app: Hono, reads: unknown, v: unknown = 1, headers: Record<string, string> = {}) => {
  const res = await app.request('/api/reads', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ v, reads }) });
  return { res, body: (await res.json()) as { v: number; answers: Record<string, unknown>[] } & Record<string, unknown> };
};
const answersOf = async (app: Hono, reads: unknown) => (await ask(app, reads)).body.answers;

beforeAll(async () => {
  host.registerModule(readTogetherMod);
  await host.admin.createTenant(staff, { id: t, slug: 'reads-route', name: 'Reads' });
  await host.admin.grantEntitlement(staff, t, 'together');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'together-vertical' });
  await host.admin.activateScope(staff, t, s);
  await (await host.getScope(alice, t, s)).invoke('together/add', { first: 0, count: 5 });
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('POST /api/reads', () => {
  it('answers each read what its own route answers, a refusal included', async () => {
    const app = appWith();
    const { res, body } = await ask(app, [
      { id: 'l', operation: 'together/list', input: { limit: 2 } },
      { id: 'c', operation: 'together/count', input: { label: 'x' } },
      { id: 'no', operation: 'together/refused' },
      { id: 'bad', operation: 'together/count', input: {} },
    ]);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const single = async (path: string) => (await app.request(path)).json();
    const [l, c, no, bad] = body.answers;
    expect(l).toEqual({ id: 'l', result: await single('/api/notes?limit=2'), more: true, token: expect.any(String) });
    expect(c!['result']).toEqual(await single('/api/count/x'));
    const { instance: _instance, ...refused } = (await single('/api/refused')) as Record<string, unknown>;
    expect(no!['problem']).toEqual(refused);
    expect(bad!['problem']).toMatchObject({ status: 400, code: 'validation_failed', errors: expect.any(Array) });
    expect(await answersOf(app, [{ id: 'l', operation: 'together/list', input: { limit: 2 }, have: l!['token'] }]))
      .toEqual([{ id: 'l', same: true, token: l!['token'] }]);
  });

  it('bounds a list as its route does, and takes pages and no cursor', async () => {
    const app = appWith();
    const [big, two, cursor] = await answersOf(app, [
      { id: 'big', operation: 'together/list', input: { limit: 1_000_000 } },
      { id: 'two', operation: 'together/list', input: { limit: 2 }, pages: 2 },
      { id: 'cursor', operation: 'together/list', input: { cursor: 'x' } },
    ]);
    expect(big!['problem']).toMatchObject({ status: (await app.request('/api/notes?limit=1000000')).status });
    expect(two!['result']).toHaveLength(4);
    expect(cursor!['problem']).toMatchObject({ status: 400 });
  });

  it('serves only what is a GET, and does not say what else exists', async () => {
    const [write, unknown] = await answersOf(appWith(), [
      { id: 'a', operation: 'together/add', input: { first: 900, count: 1 } },
      { id: 'b', operation: 'together/nowhere' },
    ]);
    expect(write!['problem']).toMatchObject({ status: 404 });
    expect(unknown!['problem']).toMatchObject({ status: 404 });
  });

  it('names every read and how it ended on the request\'s own log line, and nothing a caller wrote', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const app = appWith(undefined, (a) => a.use('*', invocationLog({ routerSecret: () => 'shh' })));
    const routed = { 'x-substrat-router': 'shh', 'x-substrat-tenant': t, 'x-substrat-scope': s, 'x-substrat-vertical': 'acme/widgets', 'x-substrat-surface': 'app' };
    const count = { operation: 'together/count', input: { label: 'typed by a person' } };
    const [{ token }] = (await answersOf(app, [{ id: 'a', ...count }])) as [{ token: string }];
    await ask(app, [
      { id: 'a', ...count },
      { id: 'b', ...count, have: token },
      { id: 'c', operation: 'together/refused' },
      { id: 'd', operation: 'together/noted' },
      { id: 'e', operation: 'typed by a person' },
    ], 1, routed);
    const lines = log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('"invocation"'));
    log.mockRestore();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      status: 200,
      reads: [
        { operation: 'together/count', outcome: 'ok' },
        { operation: 'together/count', outcome: 'same' },
        { operation: 'together/refused', outcome: 'permission_denied' },
        { operation: 'together/noted', outcome: 'alone' },
        { operation: null, outcome: 'not_found' },
      ],
    });
    expect(lines[0]).not.toContain('typed by a person');
  });

  it('refuses a request no page of ours would send', async () => {
    const app = appWith();
    const one = { id: 'a', operation: 'together/count', input: { label: 'x' } };
    for (const [reads, v] of [[[one], 2], [[], 1], [[one, one], 1], [Array(33).fill(one).map((r, i) => ({ ...r, id: `${i}` })), 1]] as const) {
      expect((await ask(app, reads, v)).res.status).toBe(400);
    }
    const act = `Bearer x.${btoa(JSON.stringify({ act: { sub: 'agent' } }))}.x`;
    expect((await ask(app, [one], 1, { authorization: act })).res.status).toBe(401);
  });

  it('sends back to its own route a read the app answers in its own way', async () => {
    const alone = async (app: Hono, operation: string, input?: object) =>
      (await answersOf(app, [{ id: 'x', operation, input }]))[0]!['alone'] === true;
    // A write inside the read, an answer with an entity tag, an error the app's own mapper answers, and a stub
    // with no batch.
    expect(await alone(appWith(), 'together/noted')).toBe(true);
    expect(await alone(appWith(), 'together/clock', { id: 'x' })).toBe(true);
    expect(await alone(appWith({ reads: true, onError: (c) => c.json({ ours: true }, 403) }), 'together/refused')).toBe(true);
    const { readTogether: _none, ...plain } = await host.getScope(alice, t, s);
    expect(await alone(appWith({ reads: true }, undefined, async () => plain), 'together/count', { label: 'x' })).toBe(true);
    // App code in front of the read's path, and not in front of the batch's.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const guard = async (_c: unknown, next: () => Promise<void>) => next();
    const covers = async (path: string) => alone(appWith({ reads: true }, (app) => app.use(path, guard)), 'together/count', { label: 'x' });
    // The last four stretch over more than one segment, or over none.
    const inFront = ['/api/count/*', '/api/count/:l', '/api/:kind/secret', '/api/count/:l?', '/api/count/:rest{.+}', '/api/cou*', '/api/:x{count/[a-z]+}', '/api/count/x/*/:y?'];
    expect((await Promise.all(inFront.map(covers))).every(Boolean)).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('together/count'));
    expect(await Promise.all(['*', '/api/*', '/api/:rest{.+}', '/api/notes/*', '/api/count'].map(covers))).toEqual([false, false, false, false, false]);
    expect(await alone(appWith({ reads: true }, (app) => app.get('/api/count/x', (c) => c.text('mine'))), 'together/count', { label: 'x' })).toBe(true);
    warn.mockRestore();
  });

  it('is there only when asked for, and refuses to share its path or its answer', async () => {
    expect((await appWith({}).request('/api/reads', { method: 'POST', body: '{}' })).status).toBe(404);
    expect(() => appWith({ reads: true, respond: (c) => c.json({}) })).toThrow(/respond/);
    expect(() => appWith({ reads: true }, (app) => app.post('/api/reads', (c) => c.text('mine')))).toThrow(/registered before/);
    const clash = { 'together/add': { http: { method: 'POST', path: '/reads' } } };
    expect(() => mountOperations(new Hono(), clash, () => host.getScope(alice, t, s), { reads: true })).toThrow(/bound to POST/);
    // GET there is the signal socket, so a read bound to it would never be reached.
    const read = { 'together/count': { http: { method: 'GET', path: '/reads' } } };
    expect(() => mountOperations(new Hono(), read, () => host.getScope(alice, t, s), { reads: true })).toThrow(/bound to GET \/reads/);
  });
});

describe('GET /api/reads', () => {
  const upgrade = { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' };
  const watching = async (seen: { table?: unknown }) => {
    const real = await host.getScope(alice, t, s);
    return {
      ...real,
      watchReads: async (_request: Request, table: unknown) => {
        seen.table = table;
        return new Response(null, { status: 204 });
      },
    } as ScopeStub;
  };

  it('hands the host the reads a page may watch, and refuses what is not its own page', async () => {
    const seen: { table?: unknown } = {};
    // `together/count` has app code in front of it and `together/clock` sends a tag, so the batch answers
    // neither and the socket leaves both out.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const app = appWith({ reads: true }, (a) => a.use('/api/count/*', async (_c, next) => next()), () => watching(seen));
    warn.mockRestore();
    expect((await app.request('/api/reads')).status).toBe(426);
    expect((await app.request('http://app.test/api/reads', { headers: { ...upgrade, origin: 'http://elsewhere.test' } })).status).toBe(403);
    expect((await app.request('http://app.test/api/reads', { headers: { ...upgrade, origin: 'http://app.test' } })).status).toBe(204);
    expect(seen.table).toEqual({
      'together/list': { paged: true, takesInput: false },
      'together/refused': { paged: false, takesInput: false },
      'together/noted': { paged: false, takesInput: false },
    });
    const plain = appWith();
    const res = await plain.request('/api/reads', { headers: upgrade });
    expect([res.status, res.headers.get('x-substrat-live')]).toEqual([501, 'poll']);
  });
});
