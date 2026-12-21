/**
 * D-90, end to end on the pure host: a write in another app is queued in the caller's own
 * transaction, and the caller learns what became of it.
 *
 * Nothing here is a fake of the platform. The calling app's module asks for the call with
 * `ctx.requestPlatform`; the drain (`drainScopePlatformRequests` with `peerInvokeHandler`) delivers
 * it through a real `VerticalClient` to the target's real door (`mountPlatformSurface`), which runs
 * the target's operation on a `SqliteScopeHost`; and the settle lands on the caller's own journal row
 * with its outcome event. The target is contract-tests' process module, whose declared peer is the
 * calling app, so one call is a plain write and the other starts a process (K-81).
 *
 * Pinned:
 * - the receipt: the call is a request id the moment the caller commits, read as `accepted`, and a
 *   rolled-back caller leaves no request;
 * - the outcome: once delivered, `done` with the target's result, announced as `peer-call.done` in the
 *   calling scope; a door's refusal is `refused` with its code, announced as `peer-call.refused`;
 * - a revoked grant stops the next step: after the target switches the calling app off, its next
 *   queued write is refused at the door, and a process it started stops before its next step and
 *   is answered `refused`, with the document unchanged.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, PROCESS_STARTER_REFUSED_NOTE, ulid, type ScopeHost } from '@substrat-run/kernel';
import {
  isPlatformRequest,
  moduleManifest,
  PEER_CALL_DONE,
  PEER_CALL_REFUSED,
  PEER_INVOKE_KIND,
  peerInvokeAnswerOf,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type CommandAnswer,
  type PermissionKey,
  type PlatformRequestId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  PROCESS_MODULE_ID,
  PROCESS_WRITE_KEY,
  QUEUED_PROCESS_PEER,
  processMod,
  testOperations,
} from '@substrat-run/contract-tests';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import { drainScopePlatformRequests, peerInvokeHandler } from '../src/platform-drain.js';
import { VerticalClient } from '../src/vertical-client.js';

/** The process module's scopes run this app; the calling app is the peer it declares. */
const TARGET = 'process-vertical';
const CALLER = QUEUED_PROCESS_PEER;
const SEND = permissionKey.parse('caller:send');
const SECRET = 'sekret';
type Env = { PLATFORM_SECRET: string };

/** The calling app: one operation that queues a call to the target, and one that reads what came of it. */
const callerMod = {
  manifest: moduleManifest.parse({
    id: '@test/queued-caller',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'caller:send', description: 'queue a call to the process app, and read its answer' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'queued-caller',
  }),
  migrations: [],
  ...testOperations({
    'caller/send': async (ctx, raw) => {
      assertAllowed(await ctx.check(SEND));
      const { operation, input, fail } = raw as { operation: string; input: unknown; fail?: boolean };
      const id = ctx.requestPlatform({ kind: PEER_INVOKE_KIND, payload: { vertical: TARGET, operation, input } });
      if (fail) throw new Error('the caller changed its mind after asking');
      return { id };
    },
    'caller/answer': async (ctx, raw) => {
      assertAllowed(await ctx.check(SEND));
      const { id } = raw as { id: string };
      const request = ctx.platformRequests({ kind: PEER_INVOKE_KIND, limit: 50 }).filter(isPlatformRequest).find((r) => r.id === id);
      return request ? peerInvokeAnswerOf(request) : null;
    },
  }),
};

describe('a write in another app is queued, and the caller learns its outcome (D-90)', () => {
  const staff = platformActorId.parse(ulid());
  const person = principalId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let client: VerticalClient;

  let worlds = 0;
  /** One tenant per world: the caller resolves the one instance of the target app in it. */
  const world = async () => {
    const t = tenantId.parse(ulid());
    const caller = scopeId.parse(ulid());
    const target = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `acme-${++worlds}`, name: 'Acme' });
    for (const key of ['process', 'queued-caller']) await host.admin.grantEntitlement(staff, t, key);
    for (const [s, vertical] of [[caller, CALLER], [target, TARGET]] as const) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(staff, t, s);
    }
    await host.admin.grant(staff, { principalId: person, permission: SEND, node: { tenantId: t, scopeId: caller }, grantedBy: person });
    const node = { tenantId: t, scopeId: target };
    await host.admin.grant(staff, { principalId: person, permission: PROCESS_WRITE_KEY as PermissionKey, node, grantedBy: person });
    await (await host.getScope(person, t, target)).invoke('proc/add-doc', { docId: 'd1', title: 'A' });
    return { t, caller, target };
  };

  const send = async (w: { t: TenantId; caller: ScopeId }, operation: string, input: unknown, fail = false) =>
    ((await (await host.getScope(person, w.t, w.caller)).invoke('caller/send', { operation, input, fail })) as { id: PlatformRequestId }).id;
  const answer = async (w: { t: TenantId; caller: ScopeId }, id: string) =>
    (await (await host.getScope(person, w.t, w.caller)).invoke('caller/answer', { id })) as CommandAnswer | null;
  const title = async (w: { t: TenantId; target: ScopeId }) =>
    ((await (await host.getScope(person, w.t, w.target)).invoke('proc/read-doc', { docId: 'd1' })) as { title: string }).title;
  /** The outcome events the settle wrote into the calling scope, by the request each one ends. */
  const outcomes = async (w: { t: TenantId; caller: ScopeId }) =>
    (await host.admin.readUndrainedEvents(staff, w.t, w.caller, 500))
      .filter((e) => e.type === PEER_CALL_DONE || e.type === PEER_CALL_REFUSED)
      .map((e) => [e.type, e.entity.entityId, (e.payload as { code: string | null }).code]);

  /** One pass of the platform's drain over the calling scope, as the control plane runs it. */
  const drain = async (w: { t: TenantId; caller: ScopeId }) => {
    const record = await host.admin.getScopeRecord(staff, w.t, w.caller);
    // The pure host's own journal verbs are the ones the deployment's settle route runs.
    const journal = {
      listPlatformRequests: (t: TenantId, s: ScopeId) => host.listPlatformRequests(t, s),
      settlePlatformRequest: (...args: Parameters<SqliteScopeHost['settlePlatformRequest']>) => host.settlePlatformRequest(...args),
    } as unknown as Parameters<typeof drainScopePlatformRequests>[0];
    return drainScopePlatformRequests(
      journal,
      {
        tenantId: w.t,
        scopeId: w.caller,
        vertical: CALLER,
        scope: { kind: record!.kind, forkedFrom: record!.forkedFrom ?? null },
        lifecycle: { scope: 'active', tenant: 'active' },
      },
      { [PEER_INVOKE_KIND]: peerInvokeHandler({ host: host as unknown as ScopeHost, actor: staff, resolveVerticalForScope: async () => client }) },
    );
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-queued-peer-write-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(processMod);
    host.registerModule(callerMod);
    // The process module's rename, as its own suite registers it: one step, run as whoever started it.
    host.registerJob(PROCESS_MODULE_ID as never, 'proc-rename', async (pass) => {
      const { docId, title: next } = pass.payload as { docId: string; title: string };
      await pass.step('rename', async () => (await pass.scope()).invoke('proc/rename-doc', { docId, title: next }));
      return { done: true };
    });
    // The target's deployment: its real door, over this host.
    const deployment = {
      verticalInvokeLocal: async (...args: Parameters<NonNullable<VerticalScopeHost['verticalInvokeLocal']>>) => {
        const [caller, t, s, operation, input, options] = args;
        return (await host.getVerticalScope(caller, t, s)).invoke(operation, input, options);
      },
      verticalRunStatusLocal: async (...args: Parameters<NonNullable<VerticalScopeHost['verticalRunStatusLocal']>>) => {
        const [caller, t, s, runId] = args;
        return (await host.getVerticalScope(caller, t, s)).runStatus!(runId);
      },
    } as unknown as VerticalScopeHost;
    const door = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(door, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor: () => deployment, roles: [], ownerRoleKey: 'admin' });
    client = new VerticalClient({
      fetch: ((input: RequestInfo | URL, init?: RequestInit) => door.fetch(new Request(input, init), { PLATFORM_SECRET: SECRET })) as typeof fetch,
      baseUrl: 'https://target.internal',
      platformSecret: SECRET,
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a queued write is a receipt when the caller commits, and done with the result once delivered; a refusal at the door is refused with its code', async () => {
    const w = await world();
    // A caller that rolls back leaves no request behind.
    await expect(send(w, 'proc/rename-doc', { docId: 'd1', title: 'never' }, true)).rejects.toThrow();
    expect(await host.listPlatformRequests(w.t, w.caller)).toEqual([]);

    const id = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'B' });
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });
    expect(await title(w)).toBe('A');

    expect(await drain(w)).toMatchObject({ done: 1, failed: 0 });
    expect(await answer(w, id)).toEqual({ outcome: 'done', result: { docId: 'd1', previous: 'A' } });
    expect(await title(w)).toBe('B');
    expect(await outcomes(w)).toEqual([[PEER_CALL_DONE, id, null]]);

    // The target switches the calling app off: its next write is refused at the door, and nothing is written.
    await host.admin.revokeFromPeer(staff, { vertical: CALLER, node: { tenantId: w.t, scopeId: w.target }, reason: 'stop it' });
    const next = await send(w, 'proc/rename-doc', { docId: 'd1', title: 'C' });
    expect(await drain(w)).toMatchObject({ done: 0, failed: 1 });
    expect(await answer(w, next)).toMatchObject({ outcome: 'refused', code: 'forbidden' });
    expect(await title(w)).toBe('B');
    expect((await outcomes(w)).at(-1)).toEqual([PEER_CALL_REFUSED, next, 'forbidden']);
  });

  it('a queued call that starts a process is accepted while it runs, and stops at its next step once the grant is revoked (K-81)', async () => {
    const w = await world();
    const id = await send(w, 'proc/start', { job: 'proc-rename', instance: 'i1', docId: 'd1', title: 'B' });
    // Delivered, the target answers accepted: the run is journaled and the request stays pending.
    expect(await drain(w)).toMatchObject({ done: 0, failed: 0, pending: 1 });
    expect(await answer(w, id)).toEqual({ outcome: 'accepted', handle: id });

    await host.admin.revokeFromPeer(staff, { vertical: CALLER, node: { tenantId: w.t, scopeId: w.target }, reason: 'stop it' });
    expect(await host.runDueJobs(w.t, w.target)).toMatchObject({ failed: 1 });
    expect((await host.jobRuns(w.t, w.target))[0]).toMatchObject({ status: 'failed', lastError: PROCESS_STARTER_REFUSED_NOTE });
    expect(await title(w)).toBe('A');

    // The next pass follows the run, not the call, and settles the caller's request refused.
    expect(await drain(w)).toMatchObject({ failed: 1 });
    expect(await answer(w, id)).toMatchObject({ outcome: 'refused', code: 'conflict' });
    expect(await outcomes(w)).toEqual([[PEER_CALL_REFUSED, id, 'conflict']]);
  });
});
