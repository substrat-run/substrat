/**
 * 25d, alternative A (scope-facets.md §9): the source calls a route makes through the door handle
 * (`door.platform.presignSourceItem`, `processSourceItem`, `uploadSourceItem`), and the two mounts
 * (`mountSourceUpload`, `mountSourceItemOpen`) over them with `relay`. In node, with a fake platform:
 * which call is made for whose tenant and scope, that only control data crosses, and that a refusal comes
 * back as the mounts answer it from a worker, in the platform's code and reason alone.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { RoutesDoorCalls, ROUTES_FACET_DOOR_BINDING, ROUTES_NODE_HEADER } from '../src/routes-door.js';
import { routesFacetApp } from '../src/routes-facet.js';
import { mountSourceItemOpen } from '../src/source-open.js';
import { mountSourceUpload } from '../src/source-upload-mount.js';

const tenant: TenantId = tenantId.parse(ulid());
const scope: ScopeId = scopeId.parse(ulid());
const otherScope = scopeId.parse(ulid());
const PROOF = 'sbsu_' + 'A'.repeat(43);
const READ_PROOF = 'sbsr_' + 'A'.repeat(43);
const OPS = { start: 'files/start', parts: 'files/parts', status: 'files/status', complete: 'files/complete', abort: 'files/abort' } as const;

interface Sent {
  path: string;
  body: Record<string, unknown>;
  headers: string[];
}
let sent: Sent[] = [];
let answer: (path: string) => Response = () => new Response('{}', { status: 200 });
const fetchImpl = (async (url: string, init: RequestInit) => {
  sent.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)), headers: [...new Headers(init.headers).keys()] });
  return answer(new URL(url).pathname);
}) as unknown as typeof fetch;
const handle = () => new RoutesDoorCalls({} as never, { CONTROL_PLANE_URL: 'https://cp.example', fetchImpl }, tenant);
const problem = (status: number, code: string, reason: string, detail = 'item inbox/q3.pdf is gone') =>
  new Response(JSON.stringify({ type: `https://substrat.net/errors/${code}`, title: code, status, code, detail, reason }), { status, headers: { 'content-type': 'application/problem+json' } });

const routes = routesFacetApp((app, { door }) => {
  const person = async () => ({
    tenantId: tenant,
    scopeId: scope,
    sessionId: 'session-1',
    invoke: async <O,>(operation: string) =>
      (operation === 'files/open'
        ? { proof: READ_PROOF, provider: 'acme.files', connectionId: 'conn-1', itemId: 'inbox/q3.pdf', entity: { entityType: 'document', entityId: 'D1' }, expiresAt: '2026-12-24T12:00:00.000Z' }
        : { proof: PROOF, sessionId: 'S1', provider: 'acme.files', connectionId: 'conn-1', target: { directory: '', name: 'a.bin', size: 10, contentType: 'application/octet-stream', conflict: 'fail' } }) as O,
  });
  mountSourceUpload(app, { path: '/upload/:step', operations: OPS, person, relay: door.platform.uploadSourceItem });
  mountSourceItemOpen(app, { path: '/files/:entityId/open', operation: 'files/open', person, relay: door.platform.presignSourceItem });
  app.post('/raw/:name', async (c) => {
    const call = (door.platform as unknown as Record<string, (c: unknown, ...a: unknown[]) => Promise<unknown>>)[c.req.param('name')]!;
    const { args } = (await c.req.json()) as { args: unknown[] };
    try {
      return c.json({ ok: await call(c, ...args) });
    } catch (err) {
      return c.json({ code: (err as { code?: string }).code, message: (err as Error).message, extensions: (err as { extensions?: unknown }).extensions });
    }
  });
});
const ask = (path: string, init: RequestInit & { on?: ScopeId } = {}) =>
  routes.request(path, { ...init, headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...init.headers, [ROUTES_NODE_HEADER]: JSON.stringify({ tenantId: tenant, scopeId: init.on ?? scope }) } }, { [ROUTES_FACET_DOOR_BINDING]: handle() });
const raw = async (name: string, ...args: unknown[]) => (await ask(`/raw/${name}`, { method: 'POST', body: JSON.stringify({ args }) })).json() as Promise<Record<string, unknown>>;

describe('the source calls through the door handle (25d A)', () => {
  it('a mount with neither relay nor access refuses when it is set up, not at the first request', () => {
    const person = async () => null;
    const app = new Hono();
    expect(() => mountSourceUpload(app, { path: '/u/:step', operations: OPS, person })).toThrow(/relay/);
    expect(() => mountSourceItemOpen(app, { path: '/o/:entityId', operation: 'o', person })).toThrow(/relay/);
  });

  it('an upload through the mount makes each step for the handle\'s tenant and the routed scope: control data only, no credential', async () => {
    sent = [];
    answer = () => new Response(JSON.stringify({ sessionId: 'S1', plan: { kind: 'single' }, expiresAt: '2026-12-25T10:00:00.000Z' }), { status: 200 });
    const res = await ask('/upload/start', { method: 'POST', body: '{}' });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe('/internal/connections/upload/start');
    expect(sent[0]!.body).toMatchObject({ tenantId: tenant, scopeId: scope, proof: PROOF, connectionId: 'conn-1', sessionId: 'S1' });
    expect(sent[0]!.headers).toEqual(['content-type']);
  });

  it('an open through the mount answers the link, and a refusal in the platform\'s code and reason alone, never its detail', async () => {
    sent = [];
    answer = () => new Response(JSON.stringify({ url: 'https://files.example/signed', expiresAt: '2026-12-24T12:05:00.000Z' }), { status: 200 });
    const ok = await ask('/files/D1/open', { method: 'GET' });
    expect([ok.status, ok.headers.get('location')]).toEqual([302, 'https://files.example/signed']);
    expect(sent[0]).toMatchObject({ path: '/internal/connections/presign', body: { tenantId: tenant, scopeId: scope, proof: READ_PROOF, itemId: 'inbox/q3.pdf' } });
    answer = () => problem(404, 'not_found', 'source_item_gone');
    const gone = await ask('/files/D1/open', { method: 'GET' });
    const text = await gone.text();
    expect(gone.status).toBe(404);
    expect(JSON.parse(text)).toMatchObject({ code: 'not_found', reason: 'source_item_gone' });
    expect(text).not.toContain('q3.pdf');
  });

  it('a source refusal crosses the handle as its code and reason in fixed words, before any mount answers it', async () => {
    answer = () => problem(404, 'not_found', 'source_item_gone');
    const refused = await raw('presignSourceItem', { proof: READ_PROOF, connectionId: 'c', itemId: 'inbox/q3.pdf' });
    expect(refused).toEqual({ code: 'not_found', message: 'The platform refused the call.', extensions: { reason: 'source_item_gone' } });
  });

  it('with relay, neither mount asks for access', async () => {
    let asked = 0;
    const access = () => {
      asked += 1;
      return { controlPlaneUrl: 'https://cp.example' };
    };
    const person = async () => ({
      tenantId: tenant,
      scopeId: scope,
      sessionId: 'session-1',
      invoke: async <O,>() => ({ proof: PROOF, sessionId: 'S1', connectionId: 'conn-1', itemId: 'i' }) as O,
    });
    const app = new Hono();
    mountSourceUpload(app, { path: '/u/:step', operations: OPS, person, access, relay: (async () => ({})) as never });
    mountSourceItemOpen(app, { path: '/o/:entityId', operation: 'o', person, access, relay: (async () => ({ url: 'https://files.example/signed' })) as never });
    const headers = { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
    expect((await app.request('/u/status', { method: 'POST', headers, body: '{"sessionId":"S1"}' })).status).toBe(200);
    expect((await app.request('/o/D1', { headers })).status).toBe(302);
    expect(asked).toBe(0);
  });

  it('a refusal the platform declared no code for answers unavailable, as from a worker, never a code read off its status', async () => {
    answer = () => new Response('not here', { status: 404 });
    const res = await ask('/files/D1/open', { method: 'GET' });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'unavailable' });
  });

  it('a refused upload step keeps its reason and Retry-After as the direct call does', async () => {
    answer = () => new Response(JSON.stringify({ status: 429, code: 'rate_limited', reason: 'source_upload_rate_limited', detail: 'x' }), { status: 429, headers: { 'content-type': 'application/problem+json', 'retry-after': '30' } });
    const res = await ask('/upload/start', { method: 'POST', body: '{}' });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
  });

  it('a call naming a tenant or a scope is refused for every source call, and nothing is sent', async () => {
    sent = [];
    const presign = { proof: READ_PROOF, connectionId: 'c', itemId: 'i' };
    const upload = { proof: PROOF, connectionId: 'c', sessionId: 'S1' };
    const process = { ...presign, task: 'read-text' };
    for (const naming of [{ tenantId: ulid() }, { scopeId: otherScope }]) {
      expect((await raw('presignSourceItem', { ...presign, ...naming })).code).toBe('validation_failed');
      expect((await raw('uploadSourceItem', 'status', { ...upload, ...naming })).code).toBe('validation_failed');
      expect((await raw('processSourceItem', { ...process, ...naming })).code).toBe('validation_failed');
    }
    expect(sent).toEqual([]);
    // The same process call naming neither is sent, once: what was refused above is the name, not the body.
    answer = () => new Response(JSON.stringify({ landed: 1 }), { status: 200 });
    expect(await raw('processSourceItem', process)).toEqual({ ok: { landed: 1 } });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toMatchObject({ tenantId: tenant, scopeId: scope, task: 'read-text' });
  });

  it('only the five steps are answered, and an upload step past the bound is refused as too large, with every other check passed', async () => {
    sent = [];
    const upload = { proof: PROOF, connectionId: 'c', sessionId: 'S1' };
    expect((await raw('uploadSourceItem', 'delete', upload)).code).toBe('validation_failed');
    // A completion the schema allows: 10 000 ETags of 200 characters is 2.2M characters, over the bound.
    const etags = (n: number, length: number) => Array.from({ length: n }, (_, i) => ({ number: i + 1, etag: 'e'.repeat(length) }));
    const over = await raw('uploadSourceItem', 'complete', { ...upload, etags: etags(10_000, 200) });
    expect(over).toMatchObject({ code: 'validation_failed', message: expect.stringContaining('too large') });
    expect(sent).toEqual([]);
    // Under the bound, the same shape is sent: 3 500 ETags of 256 characters (the longest an ETag may be) is ~1.0M.
    answer = () => new Response(JSON.stringify({ itemId: 'item-1' }), { status: 200 });
    const under = await raw('uploadSourceItem', 'complete', { ...upload, etags: etags(3_500, 256) });
    expect(under).toMatchObject({ ok: { itemId: 'item-1' } });
    expect(sent).toHaveLength(1);
    // The step is the call's own argument: one written into the request does not change it.
    await raw('uploadSourceItem', 'status', { ...upload, step: 'abort' });
    expect(sent[1]!.path).toBe('/internal/connections/upload/status');
  });

  it('a completion carries the folder the proof named through the handle', async () => {
    sent = [];
    answer = () => new Response(JSON.stringify({ itemId: 'item-1' }), { status: 200 });
    const done = await raw('uploadSourceItem', 'complete', { proof: PROOF, connectionId: 'c', sessionId: 'S1', folder: { directory: 'clips', name: 'a.mov' } });
    expect(done).toMatchObject({ ok: { itemId: 'item-1' } });
    expect(sent[0]!.body).toMatchObject({ folder: { directory: 'clips', name: 'a.mov' } });
  });
});
