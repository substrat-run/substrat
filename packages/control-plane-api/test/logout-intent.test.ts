import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  DELIVER_LOGOUT_KIND,
  DELIVER_LOGOUT_WINDOW_MS,
  moduleManifest,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PlatformRequest,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { globalFetch, ulid, undeclaredOperations, type FetchLike, type OperationHandler } from '@substrat-run/kernel';
import { deliverLogoutHandler, drainScopePlatformRequests, LOGOUT_DELIVERY_TIMEOUT_MS, LOGOUT_PASS_BUDGET_MS } from '../src/index.js';

/**
 * An issuer's logout, from the row in its journal to a real HTTP server standing in for the app. The
 * runtime's own `fetch` makes the call, so what it does with a redirect and a timeout is real; only
 * the name lookup is replaced, `https://<hostname>` to the local server.
 */
const TOKEN = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJhZGEifQ.c2lnbmF0dXJl';

const issuer = {
  manifest: moduleManifest.parse({
    id: '@test/issuer',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'issuer',
  }),
  migrations: [],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'issuer/ask': ((ctx, input: { kind: string; payload: unknown }) => ctx.requestPlatform(input)) as OperationHandler<never, unknown>,
  }),
};

describe('deliver-logout', () => {
  const staff = platformActorId.parse(ulid());
  const t1: TenantId = tenantId.parse(ulid());
  const t2: TenantId = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let server: Server;
  let calls: { host: string; method: string; path: string; type: string | undefined; body: string }[] = [];
  let answers: Record<string, (req: IncomingMessage, res: ServerResponse) => void> = {};

  const scope = async (t: TenantId, hostnames: string[] = []): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'app' });
    await host.admin.activateScope(staff, t, s);
    for (const [i, hostname] of hostnames.entries()) {
      await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: s, surface: 'app', region: 'eu', canonical: i === 0 });
      await host.admin.setHostnameStatus(staff, hostname, 'active');
    }
    return s;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-logout-intent-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(issuer);
    for (const t of [t1, t2]) {
      await host.admin.createTenant(staff, { id: t, slug: `t-${ulid().toLowerCase()}`, name: 'T' });
      await host.admin.grantEntitlement(staff, t, 'issuer');
    }
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const name = String(req.headers['x-test-host']);
        calls.push({ host: name, method: req.method!, path: req.url!, type: req.headers['content-type'], body });
        const answer = answers[name];
        if (answer) answer(req, res);
        else res.writeHead(200).end();
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    calls = [];
    answers = {};
  });

  const toServer: FetchLike = (input, init) => {
    const url = new URL(input);
    expect(url.protocol).toBe('https:');
    return globalFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${url.pathname}`, {
      ...init,
      headers: { ...init?.headers, 'x-test-host': url.hostname },
    });
  };

  /** A fresh issuer in `t1` with its own journal, and a drain of it at a clock the test moves. */
  const world = async () => {
    const s = await scope(t1);
    const stub = await host.getScope(principalId.parse(ulid()), t1, s);
    let offset = 0;
    const order: string[] = [];
    const failures: unknown[] = [];
    const now = () => new Date(Date.now() + offset);
    return {
      order,
      failures,
      advance: (ms: number) => (offset += ms),
      ask: (payload: unknown, kind: string = DELIVER_LOGOUT_KIND) => stub.invoke<string>('issuer/ask', { kind, payload }),
      row: async (id: string) => (await host.listPlatformRequestHistory(t1, s)).find((r) => r.id === id) as PlatformRequest,
      drain: ({ deadline, ...over }: { timeoutMs?: number; passBudgetMs?: number; deadline?: number } = {}) =>
        drainScopePlatformRequests(
          host as never,
          { tenantId: t1, scopeId: s, vertical: 'issuer', scope: { kind: 'app', forkedFrom: null }, lifecycle: { scope: 'active', tenant: 'active' } },
          {
            [DELIVER_LOGOUT_KIND]: deliverLogoutHandler({ admin: host.admin, actor: staff, fetch: toServer, now, ...over }),
            mail: async (_ctx, r) => {
              order.push(`mail after ${calls.length} calls`);
              return { status: 'done', result: r.id };
            },
          },
          { recordFailure: (e) => void failures.push(e), ...(deadline !== undefined ? { deadline } : {}) },
        ),
    };
  };

  it('posts the token once as a form to a platform hostname the directory holds, and the settled row loses it', async () => {
    const target = await scope(t1, ['login.acme.example', 'acme.substrat.run']);
    await host.admin.setHostnameIssuance(staff, 'login.acme.example', { status: 'active', customHostnameId: 'ch_1', validationRecords: [] });
    const w = await world();
    const id = await w.ask({ scopeId: target, logoutToken: TOKEN });
    expect(await w.drain()).toMatchObject({ drained: 1, done: 1 });
    expect(calls).toEqual([
      { host: 'acme.substrat.run', method: 'POST', path: '/api/auth/backchannel-logout', type: 'application/x-www-form-urlencoded', body: `logout_token=${TOKEN}` },
    ]);
    expect(await w.row(id)).toMatchObject({ status: 'done', result: { delivered: true, status: 200 }, payload: { scopeId: target } });
    expect(JSON.stringify(await w.row(id))).not.toContain(TOKEN);
  });

  it("refuses a scope of another tenant and one that does not exist, alike, and calls nobody", async () => {
    const w = await world();
    const ids = [
      await w.ask({ scopeId: await scope(t2, ['other.substrat.run']), logoutToken: TOKEN }),
      await w.ask({ scopeId: ulid(), logoutToken: TOKEN }),
    ];
    expect(await w.drain()).toMatchObject({ failed: 2 });
    expect(calls).toEqual([]);
    for (const id of ids) {
      expect(await w.row(id)).toMatchObject({ status: 'failed', lastError: 'not delivered: the target is not an app of this tenant', failure: { code: 'not_found' } });
    }
  });

  it('refuses a payload that names an address, and keeps no token from it', async () => {
    const w = await world();
    const id = await w.ask({ scopeId: await scope(t1, ['named.substrat.run']), logoutToken: TOKEN, url: 'https://evil.example/' });
    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect(calls).toEqual([]);
    expect(JSON.stringify([await w.row(id), w.failures])).not.toContain(TOKEN);
  });

  it('an app that answers nowhere is done, without a call', async () => {
    const pending = await scope(t1);
    await host.admin.bindHostname(staff, { hostname: 'pending.substrat.run', tenantId: t1, scopeId: pending, surface: 'app', region: 'eu', canonical: true });
    const w = await world();
    const id = await w.ask({ scopeId: pending, logoutToken: TOKEN });
    expect(await w.drain()).toMatchObject({ done: 1 });
    expect(await w.row(id)).toMatchObject({ result: { delivered: false, reason: 'not-reachable' } });
    expect(calls).toEqual([]);
  });

  // The app echoes the token in every answer: no outcome may repeat it.
  it.each([
    [204, 'done', { delivered: true }],
    [404, 'done', { delivered: false, reason: 'not-supported' }],
    [400, 'failed', null],
    [302, 'failed', null],
    [429, 'pending', { retryAt: expect.any(String) }],
    [503, 'pending', { retryAt: expect.any(String) }],
    ['no answer', 'pending', { retryAt: expect.any(String) }],
  ] as const)('an app that answers %s leaves the request %s', async (answer, status, result) => {
    const name = `a${String(answer).replace(' ', '-')}.substrat.run`;
    const target = await scope(t1, [name]);
    answers[name] = (_req, res) => {
      if (answer === 'no answer') return;
      res.writeHead(answer, { location: `/elsewhere?${TOKEN}` }).end(answer === 204 ? undefined : TOKEN);
    };
    const w = await world();
    const id = await w.ask({ scopeId: target, logoutToken: TOKEN });
    expect(await w.drain(answer === 'no answer' ? { timeoutMs: 500 } : {})).toMatchObject({ [status]: 1 });
    expect(calls).toHaveLength(1);
    const { payload, ...row } = await w.row(id);
    expect(row).toMatchObject({ status, result });
    expect(JSON.stringify([row, w.failures])).not.toContain(TOKEN);
    if (status !== 'pending') expect(JSON.stringify(payload)).not.toContain(TOKEN);
  });

  it('a retry waits its backoff, and none starts once the window has passed', async () => {
    const target = await scope(t1, ['down.substrat.run']);
    answers['down.substrat.run'] = (_req, res) => void res.writeHead(500).end();
    const w = await world();
    const id = await w.ask({ scopeId: target, logoutToken: TOKEN });
    await w.drain();
    await w.drain(); // a kick right after: not tried, and no attempt counted
    expect(calls).toHaveLength(1);
    expect((await w.row(id)).attempts).toBe(1);
    w.advance(31_000);
    await w.drain();
    expect(calls).toHaveLength(2);
    w.advance(DELIVER_LOGOUT_WINDOW_MS);
    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect(calls).toHaveLength(2);
    expect((await w.row(id)).lastError).toBe('not delivered: gave up 24 hours after it was asked for; last: down.substrat.run answered 500');
  });

  it('a retry whose window passes while the directory is read is not sent', async () => {
    const target = await scope(t1, ['late.substrat.run']);
    let at = Date.now();
    const handler = deliverLogoutHandler({
      admin: {
        getScopeRecord: (...a) => host.admin.getScopeRecord(...a),
        listHostnames: (...a) => ((at += 2_000), host.admin.listHostnames(...a)),
      },
      actor: staff,
      fetch: toServer,
      now: () => new Date(at),
    });
    const request = { payload: { scopeId: target, logoutToken: TOKEN }, requestedAt: new Date(at + 1_000 - DELIVER_LOGOUT_WINDOW_MS).toISOString() };
    const run = (attempts: number) => handler({ tenantId: t1 } as never, { ...request, attempts, lastError: null, result: null } as never);
    expect(await run(1)).toMatchObject({ status: 'failed' });
    expect(calls).toHaveLength(0);
    // The first attempt is made whatever the time.
    expect(await run(0)).toMatchObject({ status: 'done' });
  });

  it('says logouts follow when one was settled or none could be started, and not when all wait for a dead app', async () => {
    const app = await scope(t1, ['app.substrat.run']);
    const w = await world();
    await w.ask({}, 'mail');
    expect(await w.drain({ deadline: 0 })).toEqual({ drained: 0, done: 0, failed: 0, pending: 0, more: true });
    expect(await w.drain()).not.toHaveProperty('logoutsFollow');
    await w.ask({ scopeId: app, logoutToken: TOKEN });
    expect(await w.drain({ deadline: 0 })).toMatchObject({ drained: 0, logoutsFollow: true });
    answers['app.substrat.run'] = (_req, res) => void res.writeHead(503).end();
    for (let i = 0; i < 2; i++) expect(await w.drain()).not.toHaveProperty('logoutsFollow');
    delete answers['app.substrat.run'];
    w.advance(60 * 60_000);
    expect(await w.drain()).toMatchObject({ done: 1, logoutsFollow: true });
  });

  it('mail listed after a dead app goes first, and the dead app is called once in the pass', async () => {
    const dead = await scope(t1, ['dead.substrat.run']);
    const live = await scope(t1, ['live.substrat.run']);
    answers['dead.substrat.run'] = () => undefined;
    const w = await world();
    for (let i = 0; i < 3; i++) await w.ask({ scopeId: dead, logoutToken: TOKEN });
    await w.ask({ scopeId: live, logoutToken: TOKEN });
    await w.ask({}, 'mail');
    expect(await w.drain({ timeoutMs: 500 })).toMatchObject({ done: 2, pending: 3 });
    expect(w.order).toEqual(['mail after 0 calls']);
    expect(calls.map((c) => c.host)).toEqual(['dead.substrat.run', 'live.substrat.run']);
  });

  it('stops starting logouts when the pass has spent its time on them; the next pass goes on', async () => {
    const slow = await scope(t1, ['slow.substrat.run']);
    const next = await scope(t1, ['next.substrat.run']);
    answers['slow.substrat.run'] = () => undefined;
    const w = await world();
    await w.ask({ scopeId: slow, logoutToken: TOKEN });
    const id = await w.ask({ scopeId: next, logoutToken: TOKEN });
    // `more`: the drain object comes back soon instead of leaving it to the scheduled pass.
    expect(await w.drain({ passBudgetMs: 50, timeoutMs: 500 })).toMatchObject({ pending: 2, more: true, logoutsFollow: true });
    expect(calls.map((c) => c.host)).toEqual(['slow.substrat.run']);
    expect(await w.row(id)).toMatchObject({ status: 'pending', attempts: 0 });
    // The slow app's own retry is waiting for its time, which asks for nothing.
    expect(await w.drain({ passBudgetMs: 50, timeoutMs: 500 })).not.toHaveProperty('more');
    expect(await w.row(id)).toMatchObject({ status: 'done' });
    expect([LOGOUT_DELIVERY_TIMEOUT_MS, LOGOUT_PASS_BUDGET_MS]).toEqual([5_000, 10_000]);
  });
});
