import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { INERT_SCOPE_REASON, previewScopeSlug, ulid } from '@substrat-run/kernel';
import {
  PEER_INVOKE_KIND,
  platformOutcomeEvent,
  platformRequestId,
  platformActorId,
  principalId,
  SCOPE_MOVED_HEADER,
  SCOPE_MOVED_REASON,
  scopeId,
  tenantId,
  type PeerCaller,
  type PeerCallRequest,
  type PlatformRequest,
  type ScopeId,
} from '@substrat-run/contracts';
import {
  ENVIRONMENT_PEER_UNPAIRED,
  MAX_PLATFORM_REQUEST_ATTEMPTS,
  PEER_PROCESS_FOLLOW_MAX_MS,
  drainScopePlatformRequests,
  peerInvokeHandler,
  type EnvironmentPeerCallOutcome,
  type PlatformRequestHandler,
} from '../src/platform-drain.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { VerticalClient } from '../src/vertical-client.js';
import { brokerPeerDelivery } from '../src/broker-peer-delivery.js';

/**
 * The ASYNCHRONOUS leg of a peer call (#1706) — the one module code can use, since an
 * operation, a consumer and a schedule all run inside the scope's Durable Object, where
 * there is no network and no egress worker to name the caller.
 *
 * The property this file exists for: **the caller is the scope the intent was drained
 * from**. The payload has no field for one, and a payload that tries to name a tenant or a
 * caller changes nothing about who the target is told called.
 */

function intent(over: Partial<PlatformRequest> = {}): PlatformRequest {
  return {
    id: platformRequestId.parse(ulid()),
    kind: PEER_INVOKE_KIND,
    payload: {},
    requestedBy: principalId.parse(ulid()),
    status: 'pending',
    attempts: 0,
    lastError: null,
    result: null,
    requestedAt: new Date().toISOString() as PlatformRequest['requestedAt'],
    settledAt: null,
    ...over,
  };
}

/** What the handler decided, without the event the settle writes: that has a case of its own. */
const decided =
  (handler: PlatformRequestHandler): PlatformRequestHandler =>
  async (ctx, request) => {
    const { event: _event, gaveUpEvent: _gaveUp, ...rest } = await handler(ctx, request);
    return rest;
  };

describe('peerInvokeHandler (#1706)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());
  const caller = scopeId.parse(ulid()); // the scope the intent is drained from
  const target = scopeId.parse(ulid()); // the CRM instance in t
  const elsewhere = scopeId.parse(ulid()); // a CRM instance in the OTHER tenant

  /** A vertical client recording what the platform asked its deployment to do. */
  const calls: Parameters<VerticalClient['verticalInvoke']>[0][] = [];
  const client = {
    verticalInvoke: async (input: Parameters<VerticalClient['verticalInvoke']>[0]) => {
      calls.push(input);
      return { listed: 2 };
    },
  } as unknown as VerticalClient;

  const whole = (over: { client?: VerticalClient | undefined } = {}) =>
    peerInvokeHandler({
      host,
      actor: staff,
      resolveVerticalForScope: async () => ('client' in over ? over.client : client),
    });
  const handler = (over: { client?: VerticalClient | undefined } = {}) => decided(whole(over));

  const ctx = { tenantId: t, scopeId: caller, vertical: 'acme/board-room' };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-peer-invoke-'));
    host = new SqliteScopeHost({ dir });
    for (const [tenant, slug] of [
      [t, 'acme'],
      [other, 'other'],
    ] as const) {
      await host.admin.createTenant(staff, { id: tenant, slug, name: slug });
    }
    await host.provisionScope(staff, { tenantId: t, scopeId: caller, vertical: 'acme/board-room' });
    await host.admin.activateScope(staff, t, caller);
    await host.provisionScope(staff, { tenantId: t, scopeId: target, vertical: 'acme/crm' });
    await host.admin.activateScope(staff, t, target);
    await host.provisionScope(staff, { tenantId: other, scopeId: elsewhere, vertical: 'acme/crm' });
    await host.admin.activateScope(staff, other, elsewhere);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('delivers to the target instance in the CALLER’s tenant, as the caller', async () => {
    const request = intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } });
    const outcome = await handler()(ctx, request);

    expect(outcome.status).toBe('done');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      caller: { vertical: 'acme/board-room', scope: caller },
      tenantId: t,
      scopeId: target, // the instance in t — never the one in the other tenant
      operation: 'customer/list',
      // At-least-once: the intent id is the key, so a redelivery replays rather than reruns.
      idempotencyKey: request.id,
    });
  });

  // #3473: the readiness read attributes a peer-invoke receipt by this field alone, so it must be the drain's.
  it.each(['broker-kick', 'drain', undefined] as const)('a delivered call records the drain context’s delivery path (%s) in its receipt', async (deliveryPath) => {
    const request = intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } });
    const outcome = await handler()({ ...ctx, ...(deliveryPath ? { deliveryPath } : {}) }, request);
    expect(outcome).toEqual({
      status: 'done',
      result: { invoked: 'customer/list', result: { listed: 2 }, ...(deliveryPath ? { deliveryPath } : {}) },
    });
  });

  it('a queued call to a bare slug reaches the tenant\'s pinned install, and hands the door the directory\'s slug (#2252)', async () => {
    calls.length = 0;
    const pinned = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: pinned, vertical: 'acme/ledger' });
    await host.admin.activateScope(staff, t, pinned);
    // Another tenant's listed vertical, installed here, is another vertical.
    const foreign = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: foreign, vertical: 'other/desk' });
    await host.admin.activateScope(staff, t, foreign);

    const outcome = await handler()(ctx, intent({ payload: { vertical: 'ledger', operation: 'entry/list' } }));
    expect(outcome.status).toBe('done');
    expect(calls[0]).toMatchObject({
      caller: { vertical: 'acme/board-room', scope: caller, tenantSlug: 'acme' },
      tenantId: t,
      scopeId: pinned,
    });
    expect(await handler()(ctx, intent({ payload: { vertical: 'desk', operation: 'x/y' } }))).toEqual({
      status: 'failed',
      error: "app 'desk' is not installed in this tenant",
      failure: { origin: 'platform', code: 'not_found', permission: null },
    });
  });

  it('a pinned caller naming its own bare slug is a self-call, refused like the exact one (#2252)', async () => {
    calls.length = 0;
    const self = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: self, vertical: 'acme/desk' });
    await host.admin.activateScope(staff, t, self);
    const outcome = await handler()(
      { tenantId: t, scopeId: self, vertical: 'acme/desk' },
      intent({ payload: { vertical: 'desk', operation: 'x/y' } }),
    );
    expect(outcome).toEqual({
      status: 'failed',
      error: "'acme/desk' cannot peer-call itself",
      failure: { origin: 'platform', code: 'validation_failed', permission: null },
    });
    expect(calls).toHaveLength(0);
  });

  it('THE property: a payload cannot name its own caller or another tenant', async () => {
    calls.length = 0;
    const outcome = await handler()(
      ctx,
      intent({
        payload: {
          vertical: 'acme/crm',
          operation: 'customer/list',
          // Everything an attacker would try. The payload schema has no field for a caller,
          // and the tenant is the drained scope's, so these are simply not read.
          caller: { vertical: 'acme/somebody-else', scope: scopeId.parse(ulid()), tenantSlug: 'other' },
          tenantSlug: 'other',
          tenantId: other,
          scopeId: elsewhere,
        },
      }),
    );

    expect(outcome.status).toBe('done');
    expect(calls[0]).toMatchObject({
      // The slug is the directory's for the drained scope's tenant, never the payload's.
      caller: { vertical: 'acme/board-room', scope: caller, tenantSlug: 'acme' },
      tenantId: t,
      scopeId: target,
    });
  });

  it('refuses a target that is not installed in the caller’s tenant — the other tenant’s is not reachable', async () => {
    calls.length = 0;
    const outcome = await handler()(
      { tenantId: other, scopeId: elsewhere, vertical: 'acme/crm' },
      intent({ payload: { vertical: 'acme/absent', operation: 'x/y' } }),
    );
    expect(outcome).toMatchObject({ status: 'failed', failure: { origin: 'platform', code: 'not_found' } });
    expect(String(outcome.error)).toMatch(/not installed in this tenant/);
    expect(calls).toHaveLength(0);
  });

  it('rechecks tenant and scope suspension on each delivery, with an active twin', async () => {
    const request = intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } });
    for (const suspend of ['tenant', 'scope']) {
      calls.length = 0;
      if (suspend === 'tenant') await host.admin.setTenantStatus(staff, t, 'suspended');
      else await host.admin.suspendScope(staff, t, caller);
      try {
        expect((await handler()(ctx, request)).status).toBe('failed');
        expect(calls).toHaveLength(0);
      } finally {
        if (suspend === 'tenant') await host.admin.setTenantStatus(staff, t, 'active');
        else await host.admin.unsuspendScope(staff, t, caller);
      }
      expect((await handler()(ctx, request)).status).toBe('done');
      expect(calls).toHaveLength(1);
    }
  });

  it('refuses active previews and forged caller identity before delivery', async () => {
    const preview = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: preview, vertical: ctx.vertical, kind: 'preview' });
    await host.admin.activateScope(staff, t, preview);
    for (const from of [{ ...ctx, scopeId: preview }, { ...ctx, vertical: 'acme/stranger' }, { ...ctx, scopeId: scopeId.parse(ulid()) }]) {
      calls.length = 0;
      expect((await handler()(from, intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }))).status).toBe('failed');
      expect(calls).toHaveLength(0);
    }
  });

  it('refuses a vertical calling itself', async () => {
    const outcome = await handler()(ctx, intent({ payload: { vertical: 'acme/board-room', operation: 'x/y' } }));
    expect(outcome).toMatchObject({ status: 'failed', failure: { code: 'validation_failed' } });
    expect(String(outcome.error)).toMatch(/cannot peer-call itself/);
  });

  it('refuses when no deployment serves the target', async () => {
    const outcome = await handler({ client: undefined })(
      ctx,
      intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }),
    );
    expect(outcome).toMatchObject({ status: 'failed', failure: { code: 'not_found' } });
    expect(String(outcome.error)).toMatch(/no deployment serves/);
  });

  // one-model §5.11: a door's refusal is the call's answer, not a fault to wait out for a hundred passes.
  it("a refusal at the target's door settles at once with its code; the platform credential's 401 or codeless 403, and a 5xx, stay pending", async () => {
    const secret = 'the target said something private';
    const answering = (status: number, code?: string) =>
      ({
        verticalInvoke: async () => {
          throw new ControlPlaneError(status, secret, undefined, code ? { body: JSON.stringify({ code }) } : {});
        },
      }) as unknown as VerticalClient;
    const request = () => intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } });
    expect(await handler({ client: answering(403, 'permission_denied') })(ctx, request())).toEqual({
      status: 'failed',
      error: secret,
      failure: { origin: 'platform', code: 'permission_denied', permission: null },
      withheld: "the call to 'acme/crm' (operation 'customer/list') was refused at its deployment",
    });
    // A codeless 403 is the `/internal/*` gate refusing the platform's credential (vertical-host), not the call.
    for (const status of [401, 403, 503]) {
      expect(await handler({ client: answering(status) })(ctx, request())).toMatchObject({ status: 'pending' });
    }
  });

  it("a copy of the target that is no longer the one served leaves the call pending, so a later pass reaches where it is served", async () => {
    const answering = (headers: Headers) =>
      ({
        verticalInvoke: async () => {
          throw new ControlPlaneError(409, 'no longer the one served', undefined, { body: JSON.stringify({ code: 'conflict', reason: SCOPE_MOVED_REASON }), headers });
        },
      }) as unknown as VerticalClient;
    const request = () => intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } });
    const moved = new Headers({ [SCOPE_MOVED_HEADER]: scopeId.parse(ulid()) });
    expect(await handler({ client: answering(moved) })(ctx, request())).toMatchObject({ status: 'pending' });
    // The same 409 without the store's word is the target's own refusal, and settles.
    expect(await handler({ client: answering(new Headers()) })(ctx, request())).toMatchObject({ status: 'failed' });
  });

  /** D-90: the caller's scope is told how the call ended, by an event its settle writes. */
  describe('the settle announces the end of the call (D-90)', () => {
    const answering = (status: number, code?: string) =>
      ({
        verticalInvoke: async () => {
          throw new ControlPlaneError(status, 'the target said something private', undefined, code ? { body: JSON.stringify({ code }) } : {});
        },
      }) as unknown as VerticalClient;
    /** One pass over one request. `refusesEvents`: the caller's deployment is older than the event. */
    const settlesOf = async (over: { client?: VerticalClient }, attempts = 0, refusesEvents = false) => {
      const request = intent({ attempts, payload: { vertical: 'acme/crm', operation: 'customer/list' } });
      const settles: { status: string; event?: unknown }[] = [];
      await drainScopePlatformRequests(
        {
          listPlatformRequests: async () => [request],
          settlePlatformRequest: async (_t: unknown, _s: unknown, _id: string, o: { status: string; event?: unknown }) => {
            settles.push(o);
            if (refusesEvents && o.event) throw new ControlPlaneError(400, 'invalid body');
          },
        } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>,
        { ...ctx, scope: { kind: 'primary', forkedFrom: null }, lifecycle: { scope: 'active', tenant: 'active' } },
        { [PEER_INVOKE_KIND]: whole(over) },
      );
      const ended = (type: string, rest: object) =>
        platformOutcomeEvent.parse({
          type,
          entity: { entityType: 'platform-request', entityId: request.id },
          payload: { request: request.id, vertical: 'acme/crm', operation: 'customer/list', attempts: attempts + 1, gaveUp: false, code: null, ...rest },
        });
      return { settles, ended };
    };

    it.each([
      ['ran', { client }, 0, 'done', 'peer-call.done', {}],
      ['was refused at the door', { client: answering(403, 'permission_denied') }, 0, 'failed', 'peer-call.refused', { code: 'permission_denied' }],
      ['was given up on', { client: answering(503) }, MAX_PLATFORM_REQUEST_ATTEMPTS - 1, 'failed', 'peer-call.refused', { gaveUp: true }],
    ] as const)('a call that %s', async (_how, over, attempts, status, type, rest) => {
      const { settles, ended } = await settlesOf(over, attempts);
      expect(settles).toEqual([expect.objectContaining({ status, event: ended(type, rest) })]);
    });

    it('journals an accepted process even on the final delivery attempt', async () => {
      const id = ulid();
      const client = {
        verticalInvoke: async (input: Parameters<VerticalClient['verticalInvoke']>[0]) => {
          input.onProcess?.({ id, job: 'proc/rename', status: 'running', startedAt: '2026-12-12T10:00:00.000Z', endedAt: null });
          return null;
        },
      } as unknown as VerticalClient;
      const { settles } = await settlesOf({ client }, MAX_PLATFORM_REQUEST_ATTEMPTS - 1);
      expect(settles).toMatchObject([{ status: 'pending', result: { process: { runId: id } } }]);
      expect(settles[0]).not.toHaveProperty('event');
    });

    it('a call still being tried announces nothing', async () => {
      const { settles } = await settlesOf({ client: answering(503) });
      expect(settles).toEqual([expect.objectContaining({ status: 'pending' })]);
      expect(settles[0]).not.toHaveProperty('event');
    });

    it('an app built before the event is settled without it, so the call does not run again', async () => {
      const { settles } = await settlesOf({ client }, 0, true);
      expect(settles.map((o) => [o.status, o.event !== undefined])).toEqual([['done', true], ['done', false]]);
    });
  });

  it('refuses a malformed payload rather than guessing at it', async () => {
    await expect(handler()(ctx, intent({ payload: { operation: 'customer/list' } }))).rejects.toThrow();
  });

  describe('the caller’s `substrat.calls` gates this leg too (#1706)', () => {
    /** Publish a version of the caller whose stored manifest declares `calls`. */
    let versionCounter = 0;
    const publish = async (calls: string[] | undefined): Promise<string> => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id,
        verticalSlug: 'acme/board-room',
        version: `1.0.${versionCounter++}`,
        manifestDigest: `m-${id}`,
        permissionDigest: 'p',
        migrationDigest: 'g',
        deploymentRef: null,
        manifestJson: JSON.stringify({ slug: 'acme/board-room', ...(calls === undefined ? {} : { calls }) }),
      });
      return id;
    };

    beforeAll(async () => {
      await host.admin.registerVertical(staff, {
        slug: 'acme/board-room',
        name: 'Board room',
        source: 'builtin',
      });
    });

    it('refuses a target the caller did not declare, and says what to declare', async () => {
      calls.length = 0;
      const versionId = await publish(['acme/somebody-else']);
      const outcome = await handler()(
        { ...ctx, versionId },
        intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }),
      );
      expect(outcome).toMatchObject({ status: 'failed', failure: { code: 'permission_denied' } });
      expect(String(outcome.error)).toMatch(/substrat\.dependencies/);
      expect(calls).toHaveLength(0);
    });

    it('twin: a declared target goes through', async () => {
      calls.length = 0;
      const versionId = await publish(['acme/crm']);
      const outcome = await handler()(
        { ...ctx, versionId },
        intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }),
      );
      expect(outcome.status).toBe('done');
      expect(calls).toHaveLength(1);
    });

    it('a version pushed before the declaration existed is unenforced, as a pre-#303 outbound is', async () => {
      calls.length = 0;
      const versionId = await publish(undefined);
      const outcome = await handler()(
        { ...ctx, versionId },
        intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }),
      );
      expect(outcome.status).toBe('done');
      expect(calls).toHaveLength(1);
    });

    /**
     * A declaration that cannot be READ is not an absent declaration (#1719 review). `null`
     * means "pushed before `calls` existed" and is unenforced by design, so swallowing a
     * lookup failure into `null` would turn a storage blip into "every target is declared" —
     * the gate off, silently, on exactly the path it guards.
     */
    it('a version lookup that THROWS leaves the intent pending — it never falls through as undeclared', async () => {
      calls.length = 0;
      const versionId = await publish(['acme/somebody-else']);
      const broken = peerInvokeHandler({
        host: {
          ...host,
          admin: {
            ...host.admin,
            getVersion: async () => {
              throw new Error('directory unavailable');
            },
          },
        } as unknown as typeof host,
        actor: staff,
        resolveVerticalForScope: async () => client,
      });
      const outcome = await broken(
        { ...ctx, versionId },
        intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }),
      );
      // Pending, not failed: a storage fault is transient, and the drain retries it to its
      // attempt ceiling before settling it. What must never happen is the call going through.
      expect(outcome.status).toBe('pending');
      expect(String(outcome.error)).toMatch(/directory unavailable/);
      expect(calls).toHaveLength(0);
    });

    it('a version the directory does not have fails — an unreadable declaration is not a blank one', async () => {
      calls.length = 0;
      const outcome = await handler()(
        { ...ctx, versionId: ulid() },
        intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }),
      );
      expect(outcome.status).toBe('failed');
      expect(String(outcome.error)).toMatch(/not in the directory/);
      expect(calls).toHaveLength(0);
    });
  });

  it('a malformed target slug is refused where it is WRITTEN, not two drain passes later', async () => {
    // The payload's `vertical` is held to the slug grammar by the schema the handler parses
    // first (#1719 review). Before that it was any non-empty string, so a typo passed the
    // enqueue, sat in the outbox, and failed at delivery — where the author who wrote it is
    // no longer looking.
    calls.length = 0;
    await expect(
      handler()(ctx, intent({ payload: { vertical: 'Acme CRM', operation: 'customer/list' } })),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('reaches the home scope when the tenant runs two instances of the target, and a binding chooses', async () => {
    const second = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: second, vertical: 'acme/crm' });
    await host.admin.activateScope(staff, t, second);
    calls.length = 0;

    // #3625: the earlier install is the app's home scope in the tenant, and an unbound call reaches it.
    const outcome = await handler()(ctx, intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }));
    expect(outcome.status).toBe('done');
    expect(calls.at(-1)?.scopeId).toBe(target);

    // Queuing records a target slug, not a scope. Execution consults the binding then in force.
    const queued = intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } });
    await host.admin.setPeerBinding(staff, t, caller, 'acme/crm', second);
    expect((await handler()(ctx, queued)).status).toBe('done');
    expect(calls.at(-1)?.scopeId).toBe(second);
    await host.admin.setPeerBinding(staff, t, caller, 'acme/crm', target);
    expect((await handler()(ctx, intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }))).status).toBe('done');
    expect(calls.at(-1)?.scopeId).toBe(target);
    await host.admin.setPeerBinding(staff, t, caller, 'acme/crm', second);

    await host.admin.archiveScope(staff, t, second);
    calls.length = 0;
    const stale = await handler()(ctx, intent({ payload: { vertical: 'acme/crm', operation: 'customer/list' } }));
    expect(stale).toMatchObject({ status: 'failed', failure: { code: 'precondition_failed' } });
    expect(String(stale.error)).toMatch(/bound instance.*unavailable/);
    expect(calls).toHaveLength(0);
    await host.admin.setPeerBinding(staff, t, caller, 'acme/crm', null); // leave the fixture as we found it
  });

  describe('a queued call that starts a process in the target (K-77 step 3, proposed)', () => {
    const runId = ulid();
    const running = { id: runId, job: 'proc/rename', status: 'running' as const, startedAt: '2026-12-12T10:00:00.000Z', endedAt: null };
    /** A deployment whose invoke starts `run`, and whose status read answers `status` for it. */
    const starting = (run: typeof running, status: () => unknown) => {
      const invokes: unknown[] = [];
      const reads: Parameters<VerticalClient['verticalRunStatus']>[0][] = [];
      const c = {
        verticalInvoke: async (input: Parameters<VerticalClient['verticalInvoke']>[0]) => {
          invokes.push(input);
          input.onProcess?.(run);
          return { renamed: true };
        },
        verticalRunStatus: async (input: Parameters<VerticalClient['verticalRunStatus']>[0]) => {
          reads.push(input);
          return status();
        },
      } as unknown as VerticalClient;
      return { c, invokes, reads };
    };
    /** Minutes after the run began, never the real clock: the follow limit is days from `startedAt`, so a test that read today's date went red the day it passed. */
    const soon = new Date(Date.parse(running.startedAt) + 10 * 60_000);
    const following = (c: VerticalClient, now: Date = soon) =>
      decided(peerInvokeHandler({ host, actor: staff, resolveVerticalForScope: async () => c, now: () => now }));
    const payload = { vertical: 'acme/crm', operation: 'doc/rename' };

    it('holds the intent pending with the run journaled, and a later pass follows the run instead of calling again', async () => {
      let status: unknown = running;
      const { c, invokes, reads } = starting(running, () => status);
      const first = await following(c)(ctx, intent({ payload }));
      const follow = { invoked: 'doc/rename', result: { renamed: true }, process: { runId, scopeId: target } };
      expect(first).toEqual({ status: 'pending', result: follow, acceptedProcess: true });

      // Still running: nothing was attempted, so the pass counts no attempt.
      const again = intent({ payload, result: follow, attempts: 1 });
      expect(await following(c)(ctx, again)).toEqual({ status: 'deferred' });
      expect(invokes).toHaveLength(1);
      expect(reads[0]).toMatchObject({ caller: { vertical: 'acme/board-room', scope: caller, tenantSlug: 'acme' }, tenantId: t, scopeId: target, runId });

      const done = { ...running, status: 'done' as const, endedAt: '2026-12-12T10:05:00.000Z' };
      status = done;
      expect(await following(c)({ ...ctx, deliveryPath: 'drain' }, again)).toEqual({
        status: 'done',
        result: { invoked: 'doc/rename', result: { renamed: true }, process: done, deliveryPath: 'drain' },
      });
      expect(invokes).toHaveLength(1);
    });

    it.each([
      ['a failed run', { ...running, status: 'failed', endedAt: '2026-12-12T10:05:00.000Z' }, 'conflict'],
      ['a run its deployment no longer reports as this app’s', null, 'not_found'],
    ] as const)('settles %s as refused', async (_name, status, code) => {
      const { c } = starting(running, () => status);
      const follow = { invoked: 'doc/rename', result: null, process: { runId, scopeId: target } };
      const outcome = await following(c)(ctx, intent({ payload, result: follow }));
      expect(outcome).toMatchObject({ status: 'failed', failure: { origin: 'platform', code } });
    });

    it('stops following a run still running past the longest a process may hold', async () => {
      const { c } = starting(running, () => running);
      const requestedAt = '2026-12-01T00:00:00.000Z';
      const follow = { invoked: 'doc/rename', result: null, process: { runId, scopeId: target } };
      const request = intent({ payload, result: follow, requestedAt: requestedAt as PlatformRequest['requestedAt'] });
      // Delayed delivery does not consume any of the target run's lifetime.
      const inside = new Date(Date.parse(running.startedAt) + PEER_PROCESS_FOLLOW_MAX_MS);
      expect(await following(c, inside)(ctx, request)).toEqual({ status: 'deferred' });
      const past = new Date(inside.getTime() + 1);
      expect(await following(c, past)(ctx, request)).toMatchObject({ status: 'failed', failure: { code: 'precondition_failed' } });
    });
  });
});

/**
 * D-83's second position for the QUEUED leg (#3530 step 5): a named environment's scope calls the
 * same environment of the target app, placed through the router's peer transport, which dispatches it
 * non-primary; production's install is never its answer. Off unless the control plane wires both
 * halves: the drain's `environmentKind` and the handler's `placeEnvironmentCall`.
 */
describe("a named environment's queued peer call (D-83, #3530 step 5)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const DESK = 'acme/desk';
  const CRM = 'acme/crm';
  let deskProd: ScopeId;
  let deskStaging: ScopeId;
  let crmStaging: ScopeId;
  let deskQa: ScopeId;
  let deskRecorded: ScopeId;
  let scratch: ScopeId;

  /** What the router was asked to place, and what it answers next. */
  let placed: { caller: PeerCaller; request: PeerCallRequest }[];
  let answer: () => Promise<EnvironmentPeerCallOutcome>;
  /** Production's dispatch: an environment's call must never reach it. */
  let dispatched: number;

  const handler = (wired = true) =>
    decided(peerInvokeHandler({
      host,
      actor: staff,
      resolveVerticalForScope: async () =>
        ({ verticalInvoke: async () => ((dispatched += 1), { via: 'production' }) }) as unknown as VerticalClient,
      ...(wired
        ? { placeEnvironmentCall: async (caller: PeerCaller, request: PeerCallRequest) => (placed.push({ caller, request }), answer()) }
        : {}),
    }));
  const from = (s: ScopeId) => ({ tenantId: t, scopeId: s, vertical: DESK });
  const call = () => intent({ payload: { vertical: CRM, operation: 'customer/list', input: { q: 'a' } } });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-peer-invoke-env-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    const live = async (vertical: string, extra: Record<string, unknown> = {}): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical, ...extra });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    const preview = (vertical: string, tag: string, install: ScopeId) =>
      live(vertical, { kind: 'preview', slug: previewScopeSlug(vertical, tag), forkedFrom: install, forkedAt: new Date().toISOString() });
    const environment = async (vertical: string, name: string, install: ScopeId) => {
      const s = await preview(vertical, name, install);
      await host.admin.defineEnvironment(staff, { tenantId: t, vertical, name });
      return s;
    };
    deskProd = await live(DESK);
    const crmProd = await live(CRM);
    deskStaging = await environment(DESK, 'staging', deskProd);
    crmStaging = await environment(CRM, 'staging', crmProd);
    deskQa = await environment(DESK, 'qa', deskProd); // crm has no environment named qa
    // Nor one named demo, and this one was given a recording of crm's answers instead.
    deskRecorded = await environment(DESK, 'demo', deskProd);
    await host.admin.setEnvironmentPeerRecording(staff, { tenantId: t, vertical: DESK, name: 'demo' }, CRM, {
      version: 1, scrubbed: true, calls: [{ operation: 'customer/list', result: { listed: 7 } }],
    });
    scratch = await preview(DESK, 'scratch', deskProd); // a preview no environment names
  });

  beforeEach(() => {
    placed = [];
    dispatched = 0;
    answer = async () => ({ ok: true, result: { listed: 1 } });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is placed through the router as the drained scope, keyed by the intent, and never dispatched to production', async () => {
    expect(await host.admin.resolvePeerInstance(t, deskStaging, CRM)).toMatchObject({ instance: { scopeId: crmStaging } });
    const request = call();
    const outcome = await handler()({ ...from(deskStaging), deliveryPath: 'drain' }, request);
    expect(outcome).toEqual({
      status: 'done',
      result: { invoked: 'customer/list', result: { listed: 1 }, environment: true, deliveryPath: 'drain' },
    });
    expect(placed).toEqual([
      {
        caller: { vertical: DESK, tenantId: t, scopeId: deskStaging, calls: null, depth: 0 },
        request: { vertical: CRM, operation: 'customer/list', input: { q: 'a' }, idempotencyKey: request.id },
      },
    ]);
    expect(dispatched).toBe(0);
  });

  it("an environment with no pair, and a preview no environment names, reach nothing — production's install least of all", async () => {
    expect(await handler()(from(deskQa), call())).toEqual({ status: 'failed', error: ENVIRONMENT_PEER_UNPAIRED(CRM), failure: { origin: 'platform', code: 'not_found', permission: null } });
    expect(await handler()(from(scratch), call())).toEqual({ status: 'failed', error: ENVIRONMENT_PEER_UNPAIRED(CRM), failure: { origin: 'platform', code: 'not_found', permission: null } });
    expect(placed).toEqual([]);
    expect(dispatched).toBe(0);
  });

  it('an environment with no pair but a recording of the target is placed through the router, which answers from it', async () => {
    answer = async () => ({ ok: true, result: { listed: 7 } });
    const request = call();
    expect(await handler()(from(deskRecorded), request)).toEqual({
      status: 'done',
      result: { invoked: 'customer/list', result: { listed: 7 }, environment: true },
    });
    expect(placed).toEqual([
      {
        caller: { vertical: DESK, tenantId: t, scopeId: deskRecorded, calls: null, depth: 0 },
        request: { vertical: CRM, operation: 'customer/list', input: { q: 'a' }, idempotencyKey: request.id },
      },
    ]);
    expect(dispatched).toBe(0);
  });

  it('unwired, a call from any scope that is not an install is refused as it always was', async () => {
    const outcome = await handler(false)(from(deskStaging), call());
    expect(outcome).toMatchObject({ status: 'failed', error: expect.stringMatching(/must be a primary/) });
    expect(dispatched).toBe(0);
    // Production's call is untouched by the wiring: its own dispatch, never the router's.
    expect((await handler()(from(deskProd), call())).status).toBe('done');
    expect(dispatched).toBe(1);
    expect(placed).toEqual([]);
  });

  /**
   * D-90 (§5): the broker's own delivery of the same call, as the control plane wires it where an
   * environment's queued calls are switched on: the drain's `environmentKind` and the handler's
   * `placeEnvironmentCall`, from one copy of the deps.
   */
  const brokerDelivers = (s: ScopeId, environmentKind = true) =>
    brokerPeerDelivery({
      host,
      actor: staff,
      resolveVerticalForScope: async () =>
        ({ verticalInvoke: async () => ((dispatched += 1), { via: 'production' }) }) as unknown as VerticalClient,
      placeEnvironmentCall: async (caller: PeerCaller, request: PeerCallRequest) => (placed.push({ caller, request }), answer()),
      contextOf: async (tenant, scope) => {
        const record = await host.admin.getScopeRecord(staff, tenant, scope);
        return {
          tenantId: tenant,
          scopeId: scope,
          vertical: DESK,
          scope: { kind: record!.kind, forkedFrom: record!.forkedFrom ?? null },
          lifecycle: { scope: 'active' as const, tenant: 'active' as const },
        };
      },
      ...(environmentKind ? { options: () => ({ environmentKind: (kind: string) => kind === PEER_INVOKE_KIND }) } : {}),
    })({ tenantId: t, scopeId: s }, call());

  it("on the broker's own delivery, is placed through the router as on the drain, and never dispatched to production", async () => {
    const answered = await brokerDelivers(deskStaging);
    expect(answered).toMatchObject({
      settle: { status: 'done', result: { invoked: 'customer/list', result: { listed: 1 }, environment: true, deliveryPath: 'broker' } },
    });
    expect(placed).toHaveLength(1);
    expect(placed[0]!.caller).toEqual({ vertical: DESK, tenantId: t, scopeId: deskStaging, calls: null, depth: 0 });
    expect(dispatched).toBe(0);
  });

  it("on the broker's own delivery, an environment with no pair is refused there and reaches nothing, production's install least of all", async () => {
    expect(await brokerDelivers(deskQa)).toMatchObject({
      settle: { status: 'failed', lastError: ENVIRONMENT_PEER_UNPAIRED(CRM), failure: { origin: 'platform', code: 'not_found', permission: null } },
    });
    expect(placed).toEqual([]);
    expect(dispatched).toBe(0);
  });

  it("on the broker's own delivery without the environment's kind, the call is settled inert, as the drain settles it", async () => {
    expect(await brokerDelivers(deskStaging, false)).toMatchObject({ settle: { status: 'failed', lastError: INERT_SCOPE_REASON } });
    expect(placed).toEqual([]);
    expect(dispatched).toBe(0);
  });

  it("the router's answer decides: unavailable or a 5xx stays pending, a refusal fails, and neither journals the target's text", async () => {
    const secret = 'the target said something private';
    answer = async () => ({ ok: false, status: 503, code: 'unavailable', message: secret });
    expect(await handler()(from(deskStaging), call())).toEqual({
      status: 'pending',
      error: "the call to 'acme/crm' (operation 'customer/list') was answered 503 unavailable",
    });
    answer = async () => ({ ok: false, status: 403, code: 'forbidden', message: secret });
    expect(await handler()(from(deskStaging), call())).toEqual({
      status: 'failed',
      error: "the call to 'acme/crm' (operation 'customer/list') was answered 403 forbidden",
      failure: { origin: 'platform', code: 'forbidden', permission: null },
    });
    answer = async () => {
      throw new Error('rpc broke');
    };
    expect(await handler()(from(deskStaging), call())).toMatchObject({
      status: 'pending',
      withheld: "the call to 'acme/crm' (operation 'customer/list') did not reach the router",
    });
  });

  it("the drain lets an environment's peer-invoke through only when told to, and every other kind stays inert", async () => {
    const drain = async (kinds: string[], environmentKind?: (kind: string) => boolean) => {
      const pending = kinds.map((kind) => intent({ kind, payload: { vertical: CRM, operation: 'customer/list' } }));
      const settled = new Map<string, { status: string; lastError?: string | null }>();
      await drainScopePlatformRequests(
        {
          listPlatformRequests: async () => pending,
          settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: string; lastError?: string | null }) =>
            void settled.set(id, o),
        } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>,
        { ...from(deskStaging), scope: { kind: 'preview', forkedFrom: deskProd }, lifecycle: { scope: 'active', tenant: 'active' } },
        { [PEER_INVOKE_KIND]: handler(), 'send-email': async () => ({ status: 'done' }) },
        environmentKind ? { environmentKind } : {},
      );
      return pending.map((p) => settled.get(p.id));
    };
    const inert = expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON });

    expect(await drain([PEER_INVOKE_KIND])).toEqual([inert]);
    expect(placed).toEqual([]);
    expect(await drain([PEER_INVOKE_KIND, 'send-email'], (k) => k === PEER_INVOKE_KIND)).toEqual([
      expect.objectContaining({ status: 'done' }),
      inert,
    ]);
    expect(placed).toHaveLength(1);
  });
});
