/**
 * The peer door's far end over HTTP (#1706): `/internal/vertical-invoke` and `/internal/peer-switch`
 * against a REAL `SqliteScopeHost`, behind the platform-secret gate every `/internal` verb shares.
 *
 * What is pinned here, each beside its twin:
 * - only the platform reaches it — no secret, 403, and the host is never called;
 * - a bearer token is not a credential here. The door takes no token at all, so #1683's
 *   own-token check is never the thing between a caller and it: a bearer is ignored with the
 *   secret (the call still acts as the peer) and useless without it (still 403);
 * - the body names the caller and nothing that could act as a person — a `principal` beside it
 *   is refused (strict), so no future field can turn a peer call into an impersonation;
 * - the call acts as `{ vertical, scope }` on the spine, and an undeclared peer is refused;
 * - with `SUBSTRAT_SUPERVISOR_SIGNED_PEER` on, the door hands the router's wire headers and the exact
 *   body on for a supervised scope's supervisor to verify (#3466), and with it off, nothing.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import {
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  PLATFORM_SECRET_HEADER,
  PARENT_REQUEST_ID_HEADER,
  PEER_CALL_HOLD_HEADER,
  PEER_CALL_HOLD_QUERY,
  PEER_CALL_QUEUED,
  PEER_CALL_QUEUED_HEADER,
  PEER_CALL_PLACED_HEADER,
  PEER_CALL_PLACED_QUEUE,
  REQUEST_ID_HEADER,
  SCOPE_GATE_REASONS,
  substratError,
  SUPERVISOR_SIGNED_PEER_VAR,
  type PrincipalId,
} from '@substrat-run/contracts';
import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER } from '@substrat-run/contracts/wire-signing';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PEER_CALLER, peerMod } from '@substrat-run/contract-tests';
import { invocationLog, mountPlatformSurface, writePlatformCallLine, type VerticalScopeHost } from '../src/index.js';

type Env = { PLATFORM_SECRET: string };
const SECRET = 'sekret';
const ENV: Env = { PLATFORM_SECRET: SECRET };
const READ = permissionKey.parse('peer:read');
const WRITE = permissionKey.parse('peer:write');

describe('/internal/vertical-invoke — the peer door over HTTP (#1706)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-peer-http-'));
  const sqlite = new SqliteScopeHost({ dir });
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const alice: PrincipalId = principalId.parse(ulid());
  const callerScope = scopeId.parse(ulid());
  const calls: unknown[][] = [];

  // The deployment's host, as `mountPlatformSurface` sees it: only the two peer verbs are
  // reached here, each forwarding to the real pure host's door and switch.
  const host = {
    verticalInvokeLocal: async (...args: unknown[]) => {
      calls.push(args);
      const [caller, tenant, scope, operation, input, options] = args as Parameters<
        NonNullable<VerticalScopeHost['verticalInvokeLocal']>
      >;
      return (await sqlite.getVerticalScope(caller, tenant, scope)).invoke(operation, input, options);
    },
    peerSwitchLocal: async (scope: string, vertical: string, to: 'on' | 'off', opts?: { tenantHeld?: boolean }) => {
      calls.push(['peerSwitchLocal', scope, vertical, to, opts]);
      return { held: true, changed: true, permissions: [READ, WRITE] };
    },
  } as unknown as VerticalScopeHost;

  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => host,
    roles: [],
    ownerRoleKey: 'admin',
  });

  const invoke = (body: unknown, headers: Record<string, string> = {}) =>
    app.request(
      '/internal/vertical-invoke',
      { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) },
      ENV,
    );
  const platform = { [PLATFORM_SECRET_HEADER]: SECRET };
  const note = (id: string) => ({
    caller: { vertical: PEER_CALLER, scope: callerScope },
    tenantId: t,
    scopeId: s,
    operation: 'peer/note',
    input: { id, body: `note ${id}` },
  });
  const actorOf = async (id: string): Promise<unknown> => {
    const rows = await (await sqlite.getScope(alice, t, s)).invoke<{ actor: string; entity_id: string }[]>(
      'peer/outbox',
    );
    const row = rows.find((r) => r.entity_id === id);
    return row ? JSON.parse(row.actor) : undefined;
  };

  beforeAll(async () => {
    sqlite.registerModule(peerMod);
    await sqlite.admin.createTenant(staff, { id: t, slug: `peer-http-${t.slice(-8).toLowerCase()}`, name: 'Peer HTTP' });
    await sqlite.admin.grantEntitlement(staff, t, 'peer');
    await sqlite.provisionScope(staff, { tenantId: t, scopeId: s });
    await sqlite.admin.activateScope(staff, t, s);
    await sqlite.admin.defineRole(staff, t, { key: 'owner', permissions: [READ, WRITE], source: 'vertical' });
    await sqlite.admin.assignRole(staff, { principalId: alice, roleKey: 'owner', node: { tenantId: t, scopeId: null } });
  });

  afterAll(async () => {
    await sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('without the platform secret: 403, and the door is never reached', async () => {
    const before = calls.length;
    const res = await invoke(note('no-secret'));
    expect(res.status).toBe(403);
    expect(calls.length).toBe(before);
    expect(await actorOf('no-secret')).toBeUndefined();
  });

  it('a bearer token is no credential here: without the secret it is still 403', async () => {
    const before = calls.length;
    const res = await invoke(note('bearer-only'), { authorization: 'Bearer eyJhbGciOiJSUzI1NiJ9.e30.sig' });
    expect(res.status).toBe(403);
    expect(calls.length).toBe(before);
  });

  it('twin: with the secret, the operation runs and the spine names { vertical, scope }', async () => {
    const res = await invoke(note('with-secret'), platform);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { id: 'with-secret' } });
    expect(await actorOf('with-secret')).toEqual({ vertical: PEER_CALLER, scope: callerScope });
  });

  it('with the signed-peer switch on, hands the wire headers and the exact body on for a supervisor, and off, nothing (#3466)', async () => {
    const wire = { [WIRE_ENVELOPE_HEADER]: 'the-envelope', [WIRE_SIGNATURE_HEADER]: 'the-signature' };
    const sent = (id: string, env: Record<string, string>) => {
      const body = JSON.stringify(note(id));
      return {
        body,
        res: app.request(
          '/internal/vertical-invoke',
          { method: 'POST', headers: { 'content-type': 'application/json', ...platform, ...wire }, body },
          env,
        ),
      };
    };
    const on = sent('signed-on', { ...ENV, [SUPERVISOR_SIGNED_PEER_VAR]: 'on' });
    expect((await on.res).status).toBe(200);
    expect(calls.at(-1)?.[6]).toEqual({ envelope: 'the-envelope', signature: 'the-signature', body: on.body });
    const off = sent('signed-off', ENV);
    expect((await off.res).status).toBe(200);
    expect(calls.at(-1)?.[6]).toBeUndefined();
  });

  describe('a synchronous call the router holds to queries (D-90)', () => {
    const held = { ...platform, [PEER_CALL_HOLD_HEADER]: PEER_CALL_HOLD_QUERY };
    // What a host that knows its declarations answers; the shared fake above is one that cannot say.
    const declared = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(declared, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () =>
        ({ ...host, servesQuery: (op: string) => ({ 'peer/list': true, 'peer/note': false })[op] }) as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'admin',
    });
    const post = (body: unknown, headers: Record<string, string>) =>
      declared.request(
        '/internal/vertical-invoke',
        { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) },
        ENV,
      );

    it('refuses an operation that is no query before anything runs, naming both remedies', async () => {
      const before = calls.length;
      const res = await post(note('held'), held);
      expect(res.status).toBe(403);
      const { code, detail } = (await res.json()) as { code: string; detail: string };
      expect(code).toBe('forbidden');
      expect(detail).toContain("'peer/note' is not declared a query");
      expect(detail).toContain('ctx.requestPlatform');
      expect(calls.length).toBe(before);
    });

    it('answers a query, and an operation nothing here binds is the scope’s to refuse', async () => {
      expect((await post({ ...note('x'), operation: 'peer/list', input: undefined }, held)).status).toBe(200);
      const before = calls.length;
      expect((await post({ ...note('x'), operation: 'peer/nothing' }, held)).status).toBeGreaterThanOrEqual(400);
      expect(calls.length).toBe(before + 1);
    });

    it('without the mark the same write runs, and so does one on a host that cannot say', async () => {
      expect((await post(note('unheld'), platform)).status).toBe(200);
      expect((await invoke(note('old-host'), held)).status).toBe(200);
    });
  });

  it('a bearer beside the secret changes nothing: the call still acts as the peer, never as the token’s user', async () => {
    const res = await invoke(note('bearer-and-secret'), { ...platform, authorization: `Bearer for-${alice}` });
    expect(res.status).toBe(200);
    expect(await actorOf('bearer-and-secret')).toEqual({ vertical: PEER_CALLER, scope: callerScope });
  });

  it('a body that also names a principal is refused — strict — and nothing runs', async () => {
    const before = calls.length;
    const res = await invoke({ ...note('with-principal'), principal: alice }, platform);
    expect(res.status).toBe(400);
    expect(calls.length).toBe(before);
    expect(await actorOf('with-principal')).toBeUndefined();
  });

  it('an undeclared peer reaches the door and is refused there: 403 forbidden', async () => {
    const res = await invoke({ ...note('stranger'), caller: { vertical: 'acme/stranger', scope: callerScope } }, platform);
    expect(res.status).toBe(403);
    expect(await actorOf('stranger')).toBeUndefined();
  });

  it('the peer switch forwards the parsed switch and answers its outcome', async () => {
    const res = await app.request(
      '/internal/peer-switch',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...platform },
        body: JSON.stringify({ scopeId: s, vertical: PEER_CALLER, to: 'off' }),
      },
      ENV,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ held: true, changed: true, permissions: [READ, WRITE] });
    expect(calls.at(-1)).toEqual(['peerSwitchLocal', s, PEER_CALLER, 'off', { tenantHeld: undefined }]);
  });

  it("carries the platform's tenantHeld through to the host (#2030), and refuses one that is not a boolean", async () => {
    const post = (body: unknown) =>
      app.request(
        '/internal/peer-switch',
        { method: 'POST', headers: { 'content-type': 'application/json', ...platform }, body: JSON.stringify(body) },
        ENV,
      );
    const body = { scopeId: s, vertical: PEER_CALLER, to: 'off' };
    expect((await post({ ...body, tenantHeld: true })).status).toBe(200);
    expect(calls.at(-1)).toEqual(['peerSwitchLocal', s, PEER_CALLER, 'off', { tenantHeld: true }]);
    const before = calls.length;
    expect((await post({ ...body, tenantHeld: 'yes' })).status).toBe(400);
    expect(calls.length).toBe(before);
  });

  describe('the call is one line, naming the request that made it (#2192)', () => {
    // As deployed: the request is stamped (here by the middleware, hosted by the platform's
    // entry), and no router assertion names a tenant, so the stamp's own writer is silent.
    const logged = new Hono<{ Bindings: Env }>();
    logged.use('*', invocationLog<Env>({ routerSecret: () => 'router-secret' }));
    mountPlatformSurface<Env>(logged, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => host,
      roles: [],
      ownerRoleKey: 'admin',
    });
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      logged.request(
        '/internal/vertical-invoke',
        { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) },
        ENV,
      );
    const PARENT = ulid();
    let log: ReturnType<typeof vi.spyOn>;
    const output = () => log.mock.calls.map((c: unknown[]) => String(c[0]));
    const lines = () =>
      output()
        .map((l: string) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return null; } })
        .filter((l: Record<string, unknown> | null): l is Record<string, unknown> => l?.['substrat'] === 'invocation');
    beforeAll(() => {
      log = vi.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => log.mockClear());
    afterAll(() => log.mockRestore());

    it('writes exactly one line: the body’s tenant and scope, its own request id, the caller’s as parent, and its events stamped', async () => {
      const res = await post(note('lined'), { ...platform, [PARENT_REQUEST_ID_HEADER]: PARENT, 'x-substrat-vertical': 'acme/target' });
      expect(res.status).toBe(200);
      const id = res.headers.get(REQUEST_ID_HEADER);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).toMatchObject({
        tenantId: t,
        scopeId: s,
        vertical: 'acme/target',
        method: 'POST',
        path: '/internal/vertical-invoke',
        invocationId: id,
        parentInvocationId: PARENT,
        // Where the parent's line is: the caller's scope, from the verified body.
        parentScopeId: callerScope,
        status: 200,
        level: 'info',
        operation: 'peer/note',
        principalKind: 'vertical',
        eventCount: 1,
        // #2762: the scope host's count — `peer/note` logs nothing, which is a `0`, not "not recorded".
        logLines: 0,
        // D-90: the app that made the call as itself; this host cannot say what is a query.
        peerCaller: PEER_CALLER,
      });
      expect(lines()[0]).not.toHaveProperty('peerQuery');
      // The operation ran under the same id, which is what stamps its events with it.
      expect((calls.at(-1)![5] as { invocationId?: string }).invocationId).toBe(id);
    });

    it('a call made as the app names whether the target reads it as a query, whatever the switch says (D-90)', async () => {
      const declared = new Hono<{ Bindings: Env }>();
      declared.use('*', invocationLog<Env>({ routerSecret: () => 'router-secret' }));
      mountPlatformSurface<Env>(declared, {
        platformSecret: (env) => env.PLATFORM_SECRET,
        hostFor: () =>
          ({ ...host, servesQuery: (op: string) => ({ 'peer/list': true, 'peer/note': false })[op] }) as unknown as VerticalScopeHost,
        roles: [],
        ownerRoleKey: 'admin',
      });
      const sent = (body: unknown, headers: Record<string, string> = {}) =>
        declared.request(
          '/internal/vertical-invoke',
          { method: 'POST', headers: { 'content-type': 'application/json', ...platform, ...headers }, body: JSON.stringify(body) },
          ENV,
        );
      expect((await sent(note('unheld-write'))).status).toBe(200);
      expect((await sent({ ...note('x'), operation: 'peer/list', input: undefined })).status).toBe(200);
      // A queued call may write: it names its caller, is marked queued, and carries no `peerQuery`.
      expect((await sent(note('queued-write'), { [PEER_CALL_QUEUED_HEADER]: PEER_CALL_QUEUED })).status).toBe(200);
      // A named environment's queued call, which the router places with the line's mark alone.
      expect((await sent(note('placed-write'), { [PEER_CALL_PLACED_HEADER]: PEER_CALL_PLACED_QUEUE })).status).toBe(200);
      expect(lines().map((l: Record<string, unknown>) => [l['operation'], l['peerCaller'], l['peerQuery'], l['peerQueued']])).toEqual([
        ['peer/note', PEER_CALLER, false, undefined],
        ['peer/list', PEER_CALLER, true, undefined],
        ['peer/note', PEER_CALLER, undefined, true],
        ['peer/note', PEER_CALLER, undefined, true],
      ]);
    });

    it('a refused call is still one line, with the status the caller got', async () => {
      const res = await post(
        { ...note('refused-line'), caller: { vertical: 'acme/stranger', scope: callerScope } },
        { ...platform, [PARENT_REQUEST_ID_HEADER]: PARENT },
      );
      expect(res.status).toBe(403);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).toMatchObject({ status: 403, level: 'warn', problemCode: 'forbidden', parentInvocationId: PARENT });
    });

    it('names the status and code the caller got: a suspended scope is the neutral 404 not_found on both', async () => {
      const gated = new Hono<{ Bindings: Env }>();
      gated.use('*', invocationLog<Env>({ routerSecret: () => 'router-secret' }));
      mountPlatformSurface<Env>(gated, {
        platformSecret: (env) => env.PLATFORM_SECRET,
        hostFor: () =>
          ({
            verticalInvokeLocal: async () => {
              throw substratError('conflict', `scope not active (status: suspended): ${s}`, { reason: SCOPE_GATE_REASONS.notActive });
            },
          }) as unknown as VerticalScopeHost,
        roles: [],
        ownerRoleKey: 'admin',
      });
      const res = await gated.request(
        '/internal/vertical-invoke',
        { method: 'POST', headers: { 'content-type': 'application/json', ...platform }, body: JSON.stringify(note('suspended')) },
        ENV,
      );
      expect(res.status).toBe(404);
      expect(((await res.json()) as { code?: string }).code).toBe('not_found');
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).toMatchObject({ status: 404, problemCode: 'not_found', level: 'warn' });
    });

    it('the tenant is the verified body’s: a tenant header beside it changes nothing', async () => {
      const other = tenantId.parse(ulid());
      const res = await post(note('header-tenant'), { ...platform, 'x-substrat-tenant': other, 'x-substrat-scope': ulid() });
      expect(res.status).toBe(200);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).toMatchObject({ tenantId: t, scopeId: s });
      expect(output().join('\n')).not.toContain(other);
    });

    it('without the platform secret there is no line at all, whatever the body or headers name', async () => {
      const res = await post(note('no-secret-line'), { [PARENT_REQUEST_ID_HEADER]: PARENT });
      expect(res.status).toBe(403);
      expect(lines()).toHaveLength(0);
    });

    it.each([
      ['lowercased', PARENT.toLowerCase()],
      ['repeated', `${PARENT}, ${ulid()}`],
      ['oversized', `${PARENT}${'Z'.repeat(4000)}`],
      ['not an id', 'drop table'],
    ])('a %s parent is dropped: never on the line, never logged raw', async (_name, value) => {
      const res = await post(note(`bad-parent-${_name}`), { ...platform, [PARENT_REQUEST_ID_HEADER]: value });
      expect(res.status).toBe(200);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).not.toHaveProperty('parentInvocationId');
      expect(lines()[0]).not.toHaveProperty('parentScopeId');
      expect(output().join('\n')).not.toContain(value);
    });

    it('names the caller’s trace, as the router continued it, and a new one for a malformed one (#3368)', async () => {
      const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
      await post(note('traced'), { ...platform, traceparent: `00-${TRACE}-00f067aa0ba902b7-01` });
      await post(note('bad-trace'), { ...platform, traceparent: `00-${TRACE}-00f067aa0ba902b7-01, x` });
      expect(lines()).toHaveLength(2);
      expect(lines()[0]).toMatchObject({ traceId: TRACE });
      expect(lines()[1]!['traceId']).toMatch(/^[0-9a-f]{32}$/);
      expect(lines()[1]!['traceId']).not.toBe(TRACE);
    });

    it('a call with no parent writes no parent key, so the line is what it was before the field', async () => {
      await post(note('no-parent'), platform);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).not.toHaveProperty('parentInvocationId');
      expect(lines()[0]).not.toHaveProperty('parentScopeId');
    });

    it('a malformed parent scope is dropped beside a good parent, and never logged raw', () => {
      const bad = `${callerScope}, ${ulid()}`;
      writePlatformCallLine({
        tenantId: t, scopeId: s, vertical: null, method: 'POST', url: 'https://v/internal/vertical-invoke', env: {},
        invocationId: ulid(), parentInvocationId: PARENT, parentScopeId: bad, status: 200, problemCode: null,
        principalKind: 'vertical', operation: 'peer/note', emitted: undefined, started: Date.now(),
      });
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).toMatchObject({ parentInvocationId: PARENT });
      expect(lines()[0]).not.toHaveProperty('parentScopeId');
      expect(output().join('\n')).not.toContain(bad);
    });

    it('an unstamped request (no entry, no middleware) still runs, and writes no line', async () => {
      const res = await invoke(note('unstamped'), { ...platform, [PARENT_REQUEST_ID_HEADER]: PARENT });
      expect(res.status).toBe(200);
      expect(lines()).toHaveLength(0);
    });
  });

  it('a deployment built before the door answers 501 on both routes', async () => {
    const bare = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(bare, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => ({}) as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'admin',
    });
    const post = (path: string, body: unknown) =>
      bare.request(
        path,
        { method: 'POST', headers: { 'content-type': 'application/json', ...platform }, body: JSON.stringify(body) },
        ENV,
      );
    expect((await post('/internal/vertical-invoke', note('old'))).status).toBe(501);
    expect((await post('/internal/peer-switch', { scopeId: s, vertical: PEER_CALLER, to: 'off' })).status).toBe(501);
  });
});

describe('a queued call that starts a process, and the run it answers with (K-77 step 3, proposed)', () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const callerScope = scopeId.parse(ulid());
  const run = { id: ulid(), job: 'proc/rename', status: 'running' as const, startedAt: '2026-12-12T10:00:00.000Z', endedAt: null };
  const options: unknown[] = [];
  const reads: unknown[][] = [];
  const host = {
    verticalInvokeLocal: async (...args: unknown[]) => {
      const opts = args[5] as { onProcessStarted?: (r: { job: string; runId: string }) => void } | undefined;
      options.push(opts);
      opts?.onProcessStarted?.({ job: run.job, runId: run.id });
      return { renamed: true };
    },
    verticalRunStatusLocal: async (...args: unknown[]) => (reads.push(args), run),
  } as unknown as VerticalScopeHost;
  const appFor = (h: VerticalScopeHost) => {
    const a = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(a, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor: () => h, roles: [], ownerRoleKey: 'admin' });
    return a;
  };
  const app = appFor(host);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET, ...headers }, body: JSON.stringify(body) }, ENV);
  const call = { caller: { vertical: PEER_CALLER, scope: callerScope }, tenantId: t, scopeId: s, operation: 'proc/rename', input: {} };
  const queued = { [PEER_CALL_QUEUED_HEADER]: PEER_CALL_QUEUED };

  it('only the platform’s queued mark lets the call start a process, and the answer names the run', async () => {
    const res = await post('/internal/vertical-invoke', call, queued);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { renamed: true }, process: run });
    expect(options.at(-1)).toMatchObject({ queued: true });
    expect(reads.at(-1)).toEqual([{ vertical: PEER_CALLER, scope: callerScope }, t, s, run.id]);
  });

  it.each([
    ['without the mark (a synchronous call)', call, {}],
    ['for a person question, even marked', { ...call, asks: 'person' }, queued],
    ['with the line’s mark alone (a router-placed queued call)', call, { [PEER_CALL_PLACED_HEADER]: PEER_CALL_PLACED_QUEUE }],
  ] as const)('%s: no queued option reaches the host', async (_name, body, headers) => {
    const res = await post('/internal/vertical-invoke', body, headers);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ result: { renamed: true } });
    expect(options.at(-1)).not.toHaveProperty('queued');
  });

  it('the run-status route reads the run as the calling app, takes no other field, and an older host answers 501', async () => {
    const body = { caller: { vertical: PEER_CALLER, scope: callerScope }, tenantId: t, scopeId: s, runId: run.id };
    const res = await post('/internal/vertical-run-status', body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ run });
    expect(reads.at(-1)).toEqual([{ vertical: PEER_CALLER, scope: callerScope }, t, s, run.id]);

    const before = reads.length;
    expect((await post('/internal/vertical-run-status', { ...body, principal: principalId.parse(ulid()) })).status).toBe(400);
    expect((await post('/internal/vertical-run-status', { ...body, asks: 'person' })).status).toBe(400);
    expect(reads.length).toBe(before);

    const older = appFor({ verticalInvokeLocal: host.verticalInvokeLocal } as unknown as VerticalScopeHost);
    const res501 = await older.request('/internal/vertical-run-status', { method: 'POST', headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: SECRET }, body: JSON.stringify(body) }, ENV);
    expect(res501.status).toBe(501);
  });
});
