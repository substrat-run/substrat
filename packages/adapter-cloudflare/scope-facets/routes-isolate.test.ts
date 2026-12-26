/**
 * 25d, alternative A: a live read's WebSocket through an app's routes in an isolate the platform
 * loads (`fixture/routes-isolate.ts`). The request comes in at the script's main module, which is
 * the platform's; the app's routes run loaded, with no network, holding only a handle pinned to the
 * asserted tenant; the socket is the scope supervisor's.
 *
 * What it holds:
 *   - through the handle's `fetch`, the `101` and its socket come back out through both hops;
 *   - through an RPC method returning the same `101`, they do not: workerd cannot serialize a
 *     WebSocket across RPC, so a live handle in a loaded isolate is a fetcher;
 *   - a write in the scope reaches the reader, and the reader's `ping` reaches the supervisor;
 *   - the loaded isolate is loaded once, and a second socket through it works as the first;
 *   - the handle opens only the asserted tenant's scopes, whatever tenant the routes name;
 *   - the loaded routes have no network and no binding but the handle.
 *
 * The routes are the app's facet (`fixture/routes-facet.ts`), bundled as a release would carry them,
 * asking through `liveReadsThrough`; the handle is `defineRoutesLiveDoor` (`src/routes-facet.ts`).
 */
import { env, SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { PROBLEM_CONTENT_TYPE, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { checkedWithin, isCheckedWithin, isVouchedWithin, ulid, vouchedWithin } from '@substrat-run/kernel';
import { liveReadsThrough, readRoutesLiveAsk, ROUTES_LIVE_ASK_HEADER } from '../src/routes-live.js';
import { CloudflareScopeHost } from '../src/host.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { ASSERTED_TENANT_HEADER, ROUTES_PREFIX, routesLoads } from './fixture/routes-isolate.js';
import type { Walked } from './fixture/walk.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const host = new CloudflareScopeHost({ scope: e.SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);

async function freshScope(): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return { t, s };
}

async function until(done: () => boolean, ms = 2_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
}

/** Open a live read through the dispatcher, and hold it two ways. */
async function openThrough(route: string, t: TenantId, s: ScopeId) {
  const response = await SELF.fetch(`https://app.test${ROUTES_PREFIX}${route}?scope=${s}&principal=${owner}`, {
    headers: { upgrade: 'websocket', connection: 'Upgrade', [ASSERTED_TENANT_HEADER]: t },
  });
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  expect(ws).toBeTruthy();
  const received: string[] = [];
  const closes: number[] = [];
  ws.accept();
  ws.addEventListener('message', (event) => {
    received.push(String((event as MessageEvent).data));
  });
  ws.addEventListener('close', (event) => {
    closes.push((event as CloseEvent).code);
  });
  return { ws, received, closes };
}

describe("an app's routes in a loaded isolate carry a live read's WebSocket (25d A)", () => {
  // The handle as a fetcher: the only way a socket crosses into the loaded isolate and back.
  {
    const route = '/api/live';
    it('opens, pushes, answers and closes through the handle, and a second socket through the same isolate', async () => {
      const { t, s } = await freshScope();
      const first = await openThrough(route, t, s);

      // Server to client: a write in the scope is pushed to the reader.
      await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'n1' });
      await until(() => first.received.some((m) => m !== 'pong'));
      const frames = first.received.filter((m) => m !== 'pong').map((m) => JSON.parse(m) as { entityId: string });
      expect(frames).toEqual([expect.objectContaining({ entityId: 'n1' })]);

      // Client to server: the reader's ping reaches the supervisor, and its answer comes back.
      first.ws.send('ping');
      await until(() => first.received.includes('pong'));
      expect(first.received).toContain('pong');

      // The routes isolate is the tenant's, loaded once; a second socket goes through the same one.
      const second = await openThrough(route, t, s);
      expect(routesLoads.filter((id) => id.includes(t))).toHaveLength(1);
      await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'n2' });
      await until(() => second.received.length > 0 && first.received.filter((m) => m !== 'pong').length > 1);
      expect(second.received.map((m) => (JSON.parse(m) as { entityId: string }).entityId)).toEqual(['n2']);

      first.ws.close(1000, 'reader left');
      second.ws.close(1000, 'reader left');
      await until(() => first.closes.length > 0 && second.closes.length > 0);
      expect([...first.closes, ...second.closes]).toEqual([1000, 1000]);
    });
  }

  it("opens only the asserted tenant's scopes, whatever tenant the routes name", async () => {
    const mine = await freshScope();
    const theirs = await freshScope();
    const ask = (named: TenantId, s: ScopeId) =>
      SELF.fetch(`https://app.test${ROUTES_PREFIX}/api/live?tenant=${named}&scope=${s}&principal=${owner}`, {
        headers: { upgrade: 'websocket', connection: 'Upgrade', [ASSERTED_TENANT_HEADER]: mine.t },
      });
    // The other tenant's scope, named with its tenant: the handle asks the host as the asserted tenant.
    const refused = await ask(theirs.t, theirs.s);
    expect(refused.webSocket).toBeNull();
    expect(refused.status).toBe(404);
    expect(refused.headers.get('content-type')).toBe(PROBLEM_CONTENT_TYPE);
    expect(await refused.json()).toMatchObject({ code: 'not_found', detail: expect.stringMatching(/unknown scope for tenant/) });
    // Its own scope, with the other tenant named beside it: the name is not sent, and the pin wins.
    const own = await ask(theirs.t, mine.s);
    expect(own.status).toBe(101);
    own.webSocket!.accept();
    own.webSocket!.close(1000, 'reader left');
  });

  it('carries each kind of narrowing across the hop, branded again on the platform side, and names no tenant', async () => {
    const entity = { entityType: 'note', entityId: 'n1' };
    const sent: Request[] = [];
    const live = liveReadsThrough({ fetch: async (request) => (sent.push(request), new Response(null, { status: 204 })) });
    const base = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), principal: owner };
    const upgrade = () => new Request('https://app.test/api/live', { headers: { upgrade: 'websocket', connection: 'Upgrade' } });
    for (const within of [entity, vouchedWithin(entity, { because: 'the widget redeemed this session’s token' }), checkedWithin(entity, 'facets:read')]) {
      await live.subscribe({ ...base, request: upgrade(), within, expiresAt: '2026-12-17T03:00:00.000Z' });
    }
    expect(sent.map((r) => r.headers.get(ROUTES_LIVE_ASK_HEADER)).every((h) => h !== null && !h.includes(base.tenantId))).toBe(true);
    // A header is a ByteString: the reason's U+2019 travels escaped, whatever this runtime would admit.
    expect(sent.every((r) => /^[\x21-\x7e]+$/.test(r.headers.get(ROUTES_LIVE_ASK_HEADER)!))).toBe(true);
    const [plain, vouched, checked] = sent.map((r) => readRoutesLiveAsk(r)!);
    expect(plain).toMatchObject({ scopeId: base.scopeId, principal: owner, within: entity, expiresAt: '2026-12-17T03:00:00.000Z' });
    expect(isVouchedWithin(plain!.within) || isCheckedWithin(plain!.within)).toBe(false);
    expect(isVouchedWithin(vouched!.within)).toBe(true);
    expect(vouched!.within).toMatchObject({ entity, because: 'the widget redeemed this session’s token' });
    expect(isCheckedWithin(checked!.within)).toBe(true);
    expect(checked!.within).toMatchObject({ entity, permission: 'facets:read' });
    // The upgrade goes on as it came, without the ask; a request with none, or a malformed one, is no ask.
    expect(plain!.request.headers.get('upgrade')).toBe('websocket');
    expect(plain!.request.headers.has(ROUTES_LIVE_ASK_HEADER)).toBe(false);
    expect(readRoutesLiveAsk(upgrade())).toBeNull();
    const malformed = upgrade();
    malformed.headers.set(ROUTES_LIVE_ASK_HEADER, JSON.stringify({ scopeId: base.scopeId, principal: owner, tenantId: base.tenantId }));
    expect(readRoutesLiveAsk(malformed)).toBeNull();
    malformed.headers.set(ROUTES_LIVE_ASK_HEADER, '%E0%A4%A');
    expect(readRoutesLiveAsk(malformed)).toBeNull();
  });

  it('does not carry a socket across an RPC method, so the live handle has to be a fetcher', async () => {
    const { t, s } = await freshScope();
    await expect(
      SELF.fetch(`https://app.test${ROUTES_PREFIX}/api/live-rpc?scope=${s}&principal=${owner}`, {
        headers: { upgrade: 'websocket', connection: 'Upgrade', [ASSERTED_TENANT_HEADER]: t },
      }),
    ).rejects.toThrow(/Could not serialize object of type "WebSocket"/);
  });

  it('answers the door handle over RPC for the tenant its props pin, whatever tenant the routes name', async () => {
    const asserted = tenantId.parse(ulid());
    const named = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const response = await SELF.fetch(`https://app.test${ROUTES_PREFIX}/api/door?tenant=${named}&scope=${s}`, {
      headers: { [ASSERTED_TENANT_HEADER]: asserted },
    });
    expect(await response.json()).toEqual({
      ok: true,
      value: {
        tenant: asserted,
        request: { url: expect.stringContaining('/api/door'), method: 'POST', headers: [['x-substrat-tenant', named]], scopeId: s },
        operation: 'fixture/op',
        input: { n: 1 },
        options: { idempotencyKey: 'k1' },
      },
    });
  });

  it("carries the rest of the door's calls over the same handle, pinned the same way", async () => {
    const asserted = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const response = await SELF.fetch(`https://app.test${ROUTES_PREFIX}/api/door-call?tenant=${tenantId.parse(ulid())}&scope=${s}`, {
      headers: { [ASSERTED_TENANT_HEADER]: asserted },
    });
    expect(await response.json()).toMatchObject({ ok: true, value: { tenant: asserted, verb: 'inviteDesk', args: ['listInvites', s] } });
  });

  it("calls the app's door hooks in the loaded isolate, which invoke back through the scope the platform handed them", async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const response = await SELF.fetch(`https://app.test${ROUTES_PREFIX}/hooks?scope=${s}&principal=${owner}`, {
      headers: { [ASSERTED_TENANT_HEADER]: t },
    });
    expect(await response.json()).toEqual({
      answer: {
        ok: true,
        value: { who: { node: { tenantId: t, scopeId: s }, principal: owner }, back: { ok: true, value: { tenant: t, operation: 'fixture/me' } } },
      },
      invoked: [{ operation: 'fixture/me', input: { asked: true }, options: { idempotencyKey: 'm1' } }],
    });
  });

  it("runs the world's build in the loaded isolate, which calls back through the world the platform handed it", async () => {
    const t = tenantId.parse(ulid());
    const response = await SELF.fetch(`https://app.test${ROUTES_PREFIX}/world`, { headers: { [ASSERTED_TENANT_HEADER]: t } });
    expect(await response.json()).toEqual({
      answer: { ok: true, value: { ok: true, value: { tenant: t, sub: 'ada' } } },
      called: [
        { sub: 'ada', operation: 'fixture/join', input: { seated: 1 } },
        { to: 'ada', entity: { entityType: 'owner', entityId: 'x' }, permissions: ['fixture:read'], grantedBy: 'ada' },
      ],
    });
  });

  it('gives the loaded routes no network and no binding but the handles', async () => {
    const t = tenantId.parse(ulid());
    const response = await SELF.fetch(`https://app.test${ROUTES_PREFIX}/api/reach`, { headers: { [ASSERTED_TENANT_HEADER]: t } });
    const body = (await response.json()) as { reached: string; envKeys: string[] };
    expect(body.reached).toMatch(/not permitted to access the internet/);
    expect(body.envKeys.sort()).toEqual(['SUBSTRAT_DOOR', 'SUBSTRAT_LIVE']);
  });

  it("an app's facet holds no binding of the platform", async () => {
    const t = tenantId.parse(ulid());
    const response = await SELF.fetch(`https://app.test${ROUTES_PREFIX}/api/walk`, { headers: { [ASSERTED_TENANT_HEADER]: t } });
    const body = (await response.json()) as { walked: Walked; handleCalls: Record<string, string>; envKeys: string[] };
    const { walked } = body;
    // The walk went everywhere it should have, and ended: from env, the context, the globals and the ambient env and exports.
    expect(walked.capped).toBe(false);
    expect(walked.perRoot.env).toBeGreaterThan(1);
    expect(walked.perRoot.ctx).toBeGreaterThan(10);
    expect(walked.perRoot.globalThis).toBeGreaterThan(100);
    expect(walked.perRoot['ambient.exports']).toBeGreaterThan(1);
    // The two handles are the whole env, pinned to the tenant the router asserted, never the routes' own.
    expect(body.envKeys).toEqual(['SUBSTRAT_DOOR', 'SUBSTRAT_LIVE']);
    expect(walked.ambientEnvKeys).toEqual(['SUBSTRAT_DOOR', 'SUBSTRAT_LIVE']);
    expect(walked.namespaces).toEqual([]);
    expect(walked.calls).toEqual([]);
    // What leaves the isolate, by where it was found: the two handles, and the isolate's own entrypoints.
    expect(walked.stubs.map((s) => s.path).sort()).toEqual([
      'ambient.exports.RoutesHooks',
      'ambient.exports.default',
      'ambient.exports.default.constructor.prototype',
      'env.SUBSTRAT_DOOR',
      'env.SUBSTRAT_LIVE',
    ]);
    expect({ exportKeys: walked.exportKeys, exportHits: walked.exportHits }).toEqual({ exportKeys: ['RoutesHooks', 'default'], exportHits: [] });
    expect(Object.values(walked.fetched).filter((r) => !/not permitted to access the internet/.test(r))).toEqual([]);
    expect(Object.keys(walked.fetched)).toHaveLength(4);
    expect(Object.keys(body.handleCalls)).toHaveLength(8);
    for (const [call, answer] of Object.entries(body.handleCalls)) expect(answer, call).not.toBe('answered');
  });
});
