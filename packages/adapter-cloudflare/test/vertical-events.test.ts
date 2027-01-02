import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import {
  errorCodeOf,
  eventId,
  instant,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type MintedCapability,
  type PrincipalId,
  type RoleDefinition,
  type Scope,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  BOARD_VERTICAL,
  CRM_VERTICAL,
  adminRowFaultSql,
  capMod,
  boardImportMod,
  crmExportMod,
  testMod,
  verticalEventsContractSuite,
} from '@substrat-run/contract-tests';
import { crossVerticalHealth, INERT_SCOPE_REASON, UNRECORDED_OUTCOME_LOG, runPlatformSweep, ulid, webCryptoSecretBox, type CandidatesHint, type FetchLike, type ModuleRegistration, type SweepRunInput } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import { ControlPlaneError, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient, createControlPlaneApi, hostedCrossVerticalReach } from '@substrat-run/control-plane-api';
import { CloudflareScopeHost, type CapabilityDelegation, type CloudflareScopeHostOptions, type EntityGrantDelegation, type EventDrainDelegation } from './test-host.js';
import { kickCoalescerName, type KickCoalescerDo, type KickOutcome } from '../src/kick-coalescer-do.js';
import { runAlarm } from '@substrat-run/kernel/alarm';
import { warmControlPlane } from './do-warmup.js';
import { armRewind, landRewind, TEST_HOLD_SNAPSHOT_MS } from './pitr-emulation.js';

/**
 * #2114: the lever's outcome-row fault — a trigger on the suite's directory singleton, which both
 * the consumer host and the hosted fixture's lever host write their admin log to.
 */
const refuseAdminRows = async (scope: string, phase: string) => {
  const exec = (sql: string) =>
    runInDurableObject(env.VE_CONTROL_PLANE.get(env.VE_CONTROL_PLANE.idFromName('control-plane')), (_i, state) => {
      state.storage.sql.exec(sql);
    });
  const { create, drop } = adminRowFaultSql(scope, phase);
  await exec(create);
  return () => exec(drop);
};

const forgetBindingIdentity = async (_t: TenantId, s: ScopeId) => {
  await runInDurableObject(env.CRM_SCOPE.get(env.CRM_SCOPE.idFromName(s)), (_instance, state) => {
    state.storage.sql.exec("DELETE FROM _substrat_tuples WHERE substr(relation, 1, 10) = 'bound-app:'");
  });
};

// #1705 on workerd: the export read (the (type, id) seek and the recursive hop walk), the
// import journal and the watermark's compare-and-set are DO SQL here, run by real Durable
// Objects. Two deployments, one class each, over a directory of their own.
verticalEventsContractSuite('adapter-cloudflare (workerd)', async () => {
  await warmControlPlane(env.VE_CONTROL_PLANE);
  const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
  const producer = new CloudflareScopeHost({ scope: env.CRM_SCOPE, controlPlane: env.VE_CONTROL_PLANE, secretBox });
  producer.registerModule(crmExportMod);
  const consumer = new CloudflareScopeHost({ scope: env.BOARD_SCOPE, controlPlane: env.VE_CONTROL_PLANE, secretBox });
  consumer.registerModule(boardImportMod);
  // Edge health's door read. This directory host serves the scopes itself and has no peer-switch
  // delegation, so its `peerGrantsStatus` refuses a scope bound to a vertical. The far end is the
  // same read the shared control plane's delegation makes.
  return {
    producer,
    consumer,
    refuseAdminRows,
    door: async (_t, s) => consumer.peerGrantsStatusLocal(s),
    forgetBindingIdentity,
    seatContractBindings: seatContractBindingsOn(producer),
    cleanup: async () => {},
  };
});

/** D-89: the reconcile's half of a binding, on the deployment serving the target (crm's, in this suite). */
const seatContractBindingsOn = (host: CloudflareScopeHost) => async (t: TenantId, s: ScopeId) => {
  const bindings = (await host.admin.contractBindingTargets(platformActorId.parse(ulid()))).find((x) => x.targetScopeId === s)?.bindings ?? [];
  await host.seatScopeLocal({ tenantId: t, scopeId: s, contractBindings: bindings });
};

/**
 * #1705 on the SHARED control plane, which serves no scope's storage itself: every
 * cross-vertical verb refuses a scope bound to a vertical rather than answering from its own
 * module-less placeholder DO. Answering there is not a failure a caller would notice — the
 * read reports a hosted producer as having nothing to export, and a delivery journals a batch
 * into a scope that is not the one it names.
 *
 * `servesScopesElsewhere` is any delegation being set (#1706's own rule), so one delegation
 * that is never called stands the host up in that shape.
 */
describe('cross-vertical verbs on the shared control plane (#1705)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const hosted = scopeId.parse(ulid());
  const ownScope = scopeId.parse(ulid());
  const wants = [{ type: 'crm.customer-created', schemaVersion: 1 }];
  const batch = (scope: typeof hosted) => ({
    source: { vertical: CRM_VERTICAL, scopeId: scopeId.parse(ulid()) },
    after: null,
    next: eventId.parse(ulid()),
    events: [],
    withheld: [],
  });
  const unreached: EventDrainDelegation = {
    readUndrained: async () => {
      throw new Error('the delegation is never called by these verbs');
    },
    markDrained: async () => {
      throw new Error('the delegation is never called by these verbs');
    },
    redrain: async () => {
      throw new Error('the delegation is never called by these verbs');
    },
    prune: async () => {
      throw new Error('the delegation is never called by these verbs');
    },
  };
  let shared: CloudflareScopeHost;

  beforeAll(async () => {
    await warmControlPlane(env.VE_CONTROL_PLANE);
    const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
    // The shape of the shared control plane: a delegation set, and the consumer vertical's
    // modules registered so `importState` gets past its "this deployment imports nothing" answer.
    shared = new CloudflareScopeHost({
      scope: env.BOARD_SCOPE,
      controlPlane: env.VE_CONTROL_PLANE,
      secretBox,
      eventDrainDelegation: unreached,
    });
    shared.registerModule(boardImportMod);
    await shared.admin.createTenant(staff, { id: t, slug: `ve-cp-${t.toLowerCase()}`, name: 'Shared CP' });
    await shared.admin.grantEntitlement(staff, t, 'board-import');
    await shared.admin.grantEntitlement(staff, t, 'crm-export');
    // One scope served by a vertical's own deployment, and one this host serves itself.
    await shared.provisionScope(staff, { tenantId: t, scopeId: hosted, vertical: BOARD_VERTICAL });
    await shared.admin.activateScope(staff, t, hosted);
    await shared.provisionScope(staff, { tenantId: t, scopeId: ownScope });
    await shared.admin.activateScope(staff, t, ownScope);
  });

  it('refuses the producer read, the consumer state read and a delivery for a hosted scope', async () => {
    const served = `is served by the '${BOARD_VERTICAL}' deployment`;
    await expect(
      shared.admin.readExportedEvents(staff, t, hosted, { consumer: BOARD_VERTICAL, after: null, wants, limit: 10 }),
    ).rejects.toThrow(served);
    await expect(shared.admin.importState(staff, t, hosted)).rejects.toThrow(served);
    await expect(shared.deliverToPeer(t, hosted, batch(hosted))).rejects.toThrow(served);
  });

  // #1686: the operator's capability read. A scope a vertical's own deployment serves keeps
  // its directory THERE; this namespace holds a placeholder, and an empty list from it would
  // read as "no link into this scope". So the shared control plane refuses rather than answer
  // — the control-plane API asks the vertical instead — and the scope it serves itself reads.
  it('refuses the capability read for a hosted scope, and reads one it serves itself', async () => {
    const served = `is served by the '${BOARD_VERTICAL}' deployment`;
    await expect(shared.admin.listCapabilities(staff, t, hosted)).rejects.toThrow(served);
    expect(await shared.admin.listCapabilities(staff, t, ownScope)).toEqual({ entries: [], nextCursor: null });
    // The vertical's own door is the local read, with no directory gate of its own.
    expect(await shared.listCapabilitiesLocal(ownScope)).toEqual({ entries: [], nextCursor: null });
    // A bad bound keeps its error across the DO hop: refused here, not as a bare stub message.
    await expect(shared.admin.listCapabilities(staff, t, ownScope, { limit: 201 })).rejects.toThrow(/200/);
  });

  it('edge health with no reach says it cannot answer, rather than reporting no edges (#1705 PR 3)', async () => {
    const view = await crossVerticalHealth(shared, { actor: staff, tenantId: t });
    expect(view.unavailable).toMatch(/cannot reach the deployments/);
    expect(view.edges).toEqual([]);
    // The twin: the same host handed a reach answers (here: nothing imports into this tenant yet).
    const reached = await crossVerticalHealth(shared, {
      actor: staff,
      tenantId: t,
      crossVertical: {
        reach: {
          candidates: () => [],
          importState: async () => ({ consumes: [], cursors: [] }),
          readExports: async () => {
            throw new Error('not reached');
          },
          deliver: async () => {
            throw new Error('not reached');
          },
        },
      },
    });
    expect(reached.unavailable).toBeNull();
  });

  it('answers for a scope it does serve — the refusal is about WHERE the storage is, not the verb', async () => {
    const read = await shared.admin.readExportedEvents(staff, t, ownScope, {
      consumer: BOARD_VERTICAL,
      after: null,
      wants,
      limit: 10,
    });
    expect(read).toMatchObject({ events: [], paused: null });
    expect((await shared.admin.importState(staff, t, ownScope)).consumes.length).toBeGreaterThan(0);
  });
});

// -- #1705 PR 2: the hosted transport -------------------------------------------------------
//
// On the hosted path each vertical is its own deployment: a CP-less host over its own Durable
// Object class, reachable only through the platform-secret-gated `/internal` surface that
// `mountPlatformSurface` mounts. The control plane holds the directory and runs the phase, and
// reaches both ends of every edge with `hostedCrossVerticalReach` over `VerticalClient`. The
// fixtures below are exactly that: two deployments, one directory, and HTTP between them.

const PLATFORM_SECRET = 'hosted-vertical-events-secret';
const key = (k: string) => permissionKey.parse(k);
const CRM_OWNER: RoleDefinition = { key: 'crm-owner', permissions: [key('customer:write')], source: 'vertical' };
const BOARD_OWNER: RoleDefinition = { key: 'board-owner', permissions: [key('association:read')], source: 'vertical' };

/** The three cross-vertical routes and the host verb each calls: what an older script lacks. */
const CROSS_VERTICAL_ROUTES = {
  '/internal/exported-events': 'exportedEventsLocal',
  '/internal/import-state': 'importStateLocal',
  '/internal/import-events': 'importEventsLocal',
  '/internal/import-cursor': 'importCursorLocal',
} as const;
const CROSS_VERTICAL_VERBS = new Set<string>(Object.values(CROSS_VERTICAL_ROUTES));

/**
 * One vertical's deployment. `era` says how old its script is:
 * - `current`: this PR's routes over this PR's host;
 * - `host-predates`: the routes exist, but the host has no far end (the route answers 501);
 * - `routes-predate`: a script built before the routes (the paths are 404).
 */
function deployment(
  scope: DurableObjectNamespace,
  mod: ModuleRegistration,
  owner: RoleDefinition,
  era: 'current' | 'host-predates' | 'routes-predate' = 'current',
) {
  const app = new Hono<{ Bindings: Record<string, never> }>();
  if (era === 'routes-predate') {
    for (const path of Object.keys(CROSS_VERTICAL_ROUTES)) app.all(path, (c) => c.notFound());
  }
  const hostFor = (): CloudflareScopeHost => {
    const host = new CloudflareScopeHost({ scope, switchHoldSnapshotMs: TEST_HOLD_SNAPSHOT_MS });
    host.registerModule(mod);
    return host;
  };
  const surfaceHost = (): VerticalScopeHost => {
    const host = hostFor();
    if (era !== 'host-predates') return host;
    return new Proxy(host, {
      get: (target, prop) => {
        if (typeof prop === 'string' && CROSS_VERTICAL_VERBS.has(prop)) return undefined;
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
  };
  mountPlatformSurface(app, {
    platformSecret: () => PLATFORM_SECRET,
    hostFor: surfaceHost,
    roles: [owner],
    ownerRoleKey: owner.key,
  });
  const paths: string[] = [];
  const client = new VerticalClient({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      paths.push(new URL(req.url).pathname);
      return app.fetch(req, {});
    }) as typeof fetch,
    platformSecret: PLATFORM_SECRET,
  });
  /** The vertical's own `/internal/provision` half of an install, and the owner it seats. */
  const provision = async (t: TenantId, s: ScopeId): Promise<PrincipalId> => {
    const ownerId = principalId.parse(ulid());
    await client.provisionInstance({ tenantId: t, scopeId: s, owner: ownerId, slug: 'hosted', name: 'hosted' });
    return ownerId;
  };
  return { client, hostFor, paths, provision };
}

/** The platform's routing for the two fixture verticals: each scope to its vertical's deployment. */
const routeTo =
  (crm: { client: VerticalClient }, board: { client: VerticalClient }) =>
  async (rec: { vertical: string | null }): Promise<VerticalClient | undefined> =>
    rec.vertical === CRM_VERTICAL ? crm.client : rec.vertical === BOARD_VERTICAL ? board.client : undefined;

verticalEventsContractSuite('adapter-cloudflare (workerd, hosted transport)', async () => {
  await warmControlPlane(env.VE_CONTROL_PLANE);
  const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
  // The directory side, and the suite's own window into each scope for setup and assertions.
  const producer = new CloudflareScopeHost({ scope: env.CRM_SCOPE, controlPlane: env.VE_CONTROL_PLANE, secretBox });
  producer.registerModule(crmExportMod);
  const consumer = new CloudflareScopeHost({ scope: env.BOARD_SCOPE, controlPlane: env.VE_CONTROL_PLANE, secretBox });
  consumer.registerModule(boardImportMod);
  // The two deployments the platform reaches over `/internal`.
  const crm = deployment(env.CRM_SCOPE, crmExportMod, CRM_OWNER);
  const board = deployment(env.BOARD_SCOPE, boardImportMod, BOARD_OWNER);
  const { candidates: _registry, ...transport } = hostedCrossVerticalReach({
    admin: consumer.admin,
    actor: platformActorId.parse(ulid()),
    clientForScope: routeTo(crm, board),
    readImports: (slug, versionId) => consumer.versionImports(slug, versionId),
  });
  // #1705 PR 3: the replay lever as the shared control plane pulls it. The directory resolves the
  // producer and writes the admin rows, and the delegation moves the watermark in the consumer's
  // deployment, over its `/internal/import-cursor`, as `importCursorDelegationFor` does.
  const leverActor = platformActorId.parse(ulid());
  const leverHost = new CloudflareScopeHost({
    scope: env.BOARD_SCOPE,
    controlPlane: env.VE_CONTROL_PLANE,
    secretBox,
    // Edge health's door read, as the shared control plane makes it: over the consumer
    // deployment's `/internal/peer-grants`, with the admin log's reason joined here.
    peerSwitchDelegation: {
      // #2045 (Codex r3): a deployment built with the switch fence.
      fenceSupported: async () => true,
      switch: async () => {
        throw new Error('the suite switches peers on the deployments directly');
      },
      status: async (a) => {
        const rec = await consumer.admin.getScopeRecord(leverActor, a.tenantId, a.scopeId);
        const client = rec ? await routeTo(crm, board)(rec) : undefined;
        if (!client) throw new Error(`no deployment serving scope ${a.scopeId}`);
        return client.peerGrantsStatus({ scopeId: a.scopeId });
      },
    },
    importCursorDelegation: {
      move: async (a) => {
        const rec = await consumer.admin.getScopeRecord(leverActor, a.tenantId, a.scopeId);
        const client = rec ? await routeTo(crm, board)(rec) : undefined;
        if (!client) throw new Error(`no deployment serving scope ${a.scopeId}`);
        return client.importCursorMove(a);
      },
    },
  });
  return {
    producer,
    consumer,
    transport,
    lever: (t, s, move) => leverHost.admin.moveImportCursor(leverActor, t, s, move),
    refuseAdminRows,
    door: (t, s) => leverHost.admin.peerGrantsStatus(leverActor, { tenantId: t, scopeId: s }),
    afterInstall: async (t, s, vertical) => {
      await (vertical === CRM_VERTICAL ? crm : board).provision(t, s);
    },
    forgetBindingIdentity,
    seatContractBindings: seatContractBindingsOn(producer),
    // The suite ran over the wire, not around it: every verb crossed its deployment's
    // `/internal` surface. Without this, a suite that fell back to the in-process reach would
    // pass here and prove nothing about the transport.
    cleanup: async () => {
      expect(crm.paths).toContain('/internal/exported-events');
      expect(board.paths).toEqual(
        expect.arrayContaining(['/internal/import-state', '/internal/import-events', '/internal/import-cursor']),
      );
    },
  };
});

/**
 * #1705 PR 2: a CP-less deployment has no directory to say which scopes it serves, and an
 * unprovisioned Durable Object answers every read with a plausible empty result: "nothing to
 * export", "never read anything". Each far end therefore proves the scope was provisioned HERE,
 * for THIS tenant, before it answers, and refuses `conflict` otherwise, which the platform can
 * never mistake for "this deployment predates the route" (404 → 501).
 */
describe('the cross-vertical far ends refuse a scope this deployment does not serve (#1705 PR 2)', () => {
  const crm = deployment(env.CRM_SCOPE, crmExportMod, CRM_OWNER);
  const board = deployment(env.BOARD_SCOPE, boardImportMod, BOARD_OWNER);
  const t = tenantId.parse(ulid());
  const u = tenantId.parse(ulid());
  const p = scopeId.parse(ulid());
  const c = scopeId.parse(ulid());
  const foreign = scopeId.parse(ulid());
  const read = { consumer: BOARD_VERTICAL, after: null, wants: [{ type: 'crm.customer-created', schemaVersion: 1 }], limit: 10 };
  const batch = {
    source: { vertical: CRM_VERTICAL, scopeId: p },
    after: null,
    next: eventId.parse(ulid()),
    events: [],
    withheld: [],
  };
  const refusal = (x: Promise<unknown>) => x.then(() => undefined, (e: unknown) => e);

  beforeAll(async () => {
    await crm.provision(t, p);
    await board.provision(t, c);
  });

  it('answers for a scope it provisioned, for its tenant', async () => {
    await expect(crm.hostFor().exportedEventsLocal(t, p, read)).resolves.toMatchObject({ paused: null, events: [] });
    expect((await board.hostFor().importStateLocal(t, c)).consumes.length).toBeGreaterThan(0);
    await expect(board.hostFor().importEventsLocal(t, c, batch)).resolves.toMatchObject({ stale: false });
  });

  // #2004 on the CP-less door: no directory to say the scope is a copy, so the scope's own
  // classification (`is_copy`, which the platform's flagged restore sets) is what pauses it.
  it('pauses a delivery into a copy it serves, with nothing run and the watermark unmoved (#2004)', async () => {
    const copy = scopeId.parse(ulid());
    await board.hostFor().restoreScopeLocal(copy, await board.hostFor().exportScopeLocal(c), {
      sourceScopeId: c,
      markCopy: { kind: 'preview', forkedFrom: c },
    });
    const cursorOf = async (s: ScopeId) => (await board.hostFor().importStateLocal(t, s)).cursors[0]?.cursor ?? null;
    const at = await cursorOf(copy);
    const next = { ...batch, after: at, next: eventId.parse(ulid()) };
    await expect(board.hostFor().importEventsLocal(t, copy, next)).resolves.toMatchObject({
      delivered: 0,
      stale: false,
      paused: { reason: INERT_SCOPE_REASON },
    });
    expect(await cursorOf(copy)).toBe(at);
    // The twin: the scope it was copied from takes the same batch, and its watermark moves.
    await expect(board.hostFor().importEventsLocal(t, c, next)).resolves.toMatchObject({ paused: null, stale: false });
    expect(await cursorOf(c)).toBe(next.next);
  });

  it('refuses a scope it never provisioned — each of the three verbs', async () => {
    expect(errorCodeOf(await refusal(crm.hostFor().exportedEventsLocal(t, foreign, read)))).toBe('conflict');
    expect(errorCodeOf(await refusal(board.hostFor().importStateLocal(t, foreign)))).toBe('conflict');
    expect(errorCodeOf(await refusal(board.hostFor().importEventsLocal(t, foreign, batch)))).toBe('conflict');
  });

  it('refuses its own scope named under another tenant (K-3)', async () => {
    expect(errorCodeOf(await refusal(crm.hostFor().exportedEventsLocal(u, p, read)))).toBe('conflict');
    expect(errorCodeOf(await refusal(board.hostFor().importStateLocal(u, c)))).toBe('conflict');
    expect(errorCodeOf(await refusal(board.hostFor().importEventsLocal(u, c, batch)))).toBe('conflict');
  });

  it('the replay lever\'s far end refuses a scope it never provisioned, or its own under another tenant (#1705 PR 3)', async () => {
    const at = {
      move: { mode: 'skip' as const, from: CRM_VERTICAL, through: 'now' as const, acknowledge: 'skip-events' as const, reason: 'r' },
      source: { vertical: CRM_VERTICAL, scopeId: p },
      replayId: ulid(),
    };
    expect(errorCodeOf(await refusal(board.hostFor().importCursorLocal(t, foreign, at)))).toBe('conflict');
    expect(errorCodeOf(await refusal(board.hostFor().importCursorLocal(u, c, at)))).toBe('conflict');
    // The twin: its own scope, for its own tenant, moves.
    await expect(board.hostFor().importCursorLocal(t, c, at)).resolves.toMatchObject({ mode: 'skip', replayId: at.replayId });
  });

  it('a deployment that imports nothing still refuses a scope it does not serve, before saying so', async () => {
    // Its "imports nothing" is a fact about its code. Given for a foreign scope it would read, to
    // the platform, as a scope that imports nothing, when the truth is that it asked the wrong
    // deployment.
    const importsNothing = new CloudflareScopeHost({ scope: env.CRM_SCOPE });
    importsNothing.registerModule(testMod);
    expect(errorCodeOf(await refusal(importsNothing.importStateLocal(t, foreign)))).toBe('conflict');
    await expect(importsNothing.importStateLocal(t, p)).resolves.toEqual({ consumes: [], cursors: [] });
  });

  it('a host WITH a directory decides from the directory, not from projected roles', async () => {
    const staff = platformActorId.parse(ulid());
    const d = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await warmControlPlane(env.VE_CONTROL_PLANE);
    const full = new CloudflareScopeHost({
      scope: env.CRM_SCOPE,
      controlPlane: env.VE_CONTROL_PLANE,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    });
    full.registerModule(crmExportMod);
    await full.admin.createTenant(staff, { id: d, slug: `ve-full-${d.toLowerCase()}`, name: 'Full' });
    // Provisioned through the directory only: no local provision, so no projected role rows.
    await full.provisionScope(staff, { tenantId: d, scopeId: s, vertical: CRM_VERTICAL });
    await full.admin.activateScope(staff, d, s);
    await expect(full.exportedEventsLocal(d, s, read)).resolves.toMatchObject({ events: [] });
    // The twin: a pair the directory does not know is refused, as on a CP-less host.
    expect(errorCodeOf(await refusal(full.exportedEventsLocal(d, foreign, read)))).toBe('conflict');
    expect(errorCodeOf(await refusal(full.exportedEventsLocal(u, s, read)))).toBe('conflict');
  });

  it('over the wire the refusal is a 409, never an empty answer and never a "redeploy"', async () => {
    const e = await refusal(crm.client.exportedEvents({ tenantId: t, scopeId: foreign, input: read }));
    expect(e).toBeInstanceOf(ControlPlaneError);
    expect((e as ControlPlaneError).status).toBe(409);
    expect((e as ControlPlaneError).message).toContain('does not serve it');
    const s = await refusal(board.client.importState({ tenantId: u, scopeId: c }));
    expect((s as ControlPlaneError).status).toBe(409);
    // The twin: the same calls for the served pair answer.
    await expect(crm.client.exportedEvents({ tenantId: t, scopeId: p, input: read })).resolves.toMatchObject({ events: [] });
    // Self-contained: apply this case's own batch from wherever the watermark stands, over the
    // wire, then read it back. The answer is the scope's real state, not an empty default.
    const before = await board.client.importState({ tenantId: t, scopeId: c });
    const mine = {
      ...batch,
      after: before.cursors.find((x) => x.source === p)?.cursor ?? null,
      next: eventId.parse(ulid()),
    };
    await expect(board.client.importEvents({ tenantId: t, scopeId: c, batch: mine })).resolves.toMatchObject({ stale: false });
    expect((await board.client.importState({ tenantId: t, scopeId: c })).cursors).toEqual([
      expect.objectContaining({ source: p, cursor: mine.next }),
    ]);
  });
});

/**
 * #1705 PR 2 — version skew. A producer whose deployment predates the routes must stop its
 * edges with a "redeploy", never answer as a producer with nothing new: an empty export list and
 * "this deployment cannot answer" must not look alike, or an edge sits `idle` forever over a
 * backlog. Held through the whole phase, on the control plane's own reach.
 */
describe('a producer deployment that predates the cross-vertical routes (#1705 PR 2)', () => {
  const staff = platformActorId.parse(ulid());
  const noFetch: FetchLike = async () => new Response('unused');
  let dir: CloudflareScopeHost;
  const t = tenantId.parse(ulid());
  const p = scopeId.parse(ulid());
  const c = scopeId.parse(ulid());
  const current = deployment(env.CRM_SCOPE, crmExportMod, CRM_OWNER);
  const board = deployment(env.BOARD_SCOPE, boardImportMod, BOARD_OWNER);

  const sweepWith = async (crm: ReturnType<typeof deployment>, consumer = board, runs: SweepRunInput[] = []) => {
    const reach = hostedCrossVerticalReach({
      admin: dir.admin,
      actor: staff,
      clientForScope: routeTo(crm, consumer),
      readImports: (slug, versionId) => dir.versionImports(slug, versionId),
    });
    const report = await runPlatformSweep(dir, {
      recordSweepRun: async (e) => runs.push(e),
      actor: staff,
      fetch: noFetch,
      sweepers: {},
      drainRetries: false,
      gcSnapshots: false,
      reconcileMigrations: false,
      runSchedules: false,
      crossVertical: { reach: { ...reach, candidates: (scopes) => scopes.filter((s) => s.tenantId === t) } },
    });
    return (report.crossVertical?.edges ?? []).find((e) => e.consumer.scopeId === c);
  };

  beforeAll(async () => {
    await warmControlPlane(env.VE_CONTROL_PLANE);
    const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
    dir = new CloudflareScopeHost({ scope: env.BOARD_SCOPE, controlPlane: env.VE_CONTROL_PLANE, secretBox });
    dir.registerModule(boardImportMod);
    const crmDir = new CloudflareScopeHost({ scope: env.CRM_SCOPE, controlPlane: env.VE_CONTROL_PLANE, secretBox });
    crmDir.registerModule(crmExportMod);
    await dir.admin.createTenant(staff, { id: t, slug: `ve-skew-${t.toLowerCase()}`, name: 'Skew' });
    await crmDir.provisionScope(staff, { tenantId: t, scopeId: p, vertical: CRM_VERTICAL });
    await dir.admin.activateScope(staff, t, p);
    await dir.provisionScope(staff, { tenantId: t, scopeId: c, vertical: BOARD_VERTICAL });
    await dir.admin.activateScope(staff, t, c);
    const owner = await current.provision(t, p);
    await board.provision(t, c);
    await (await current.hostFor().getScope(owner, t, p)).invoke('crm/create', { name: 'Waiting' });
  });

  for (const era of ['routes-predate', 'host-predates'] as const) {
    it(`${era}: the edge fails naming the redeploy, and the watermark holds`, async () => {
      const old = deployment(env.CRM_SCOPE, crmExportMod, CRM_OWNER, era);
      const edge = await sweepWith(old);
      expect(edge).toMatchObject({ state: 'failed', delivered: 0 });
      expect(edge?.reason).toMatch(/redeploy/);
      expect(old.paths).toContain('/internal/exported-events');
      expect((await board.client.importState({ tenantId: t, scopeId: c })).cursors).toEqual([]);
    });
  }

  // The consumer's two routes, on an old CONSUMER deployment: each is a 501 saying to redeploy,
  // from the route itself (`host-predates`) or from the client reading the 404 (`routes-predate`).
  // Never "imports nothing" or a batch reported as applied.
  for (const era of ['routes-predate', 'host-predates'] as const) {
    it(`${era} consumer: import-state and import-events answer 501, naming the redeploy`, async () => {
      const old = deployment(env.BOARD_SCOPE, boardImportMod, BOARD_OWNER, era);
      const said = era === 'routes-predate' ? /predates cross-app events/ : /cannot import events.*redeploy it/;
      const batch = {
        source: { vertical: CRM_VERTICAL, scopeId: p },
        after: null,
        next: eventId.parse(ulid()),
        events: [],
        withheld: [],
      };
      for (const call of [
        () => old.client.importState({ tenantId: t, scopeId: c }),
        () => old.client.importEvents({ tenantId: t, scopeId: c, batch }),
      ]) {
        const e = (await call().then(() => null, (err: unknown) => err)) as ControlPlaneError;
        expect(e).toBeInstanceOf(ControlPlaneError);
        expect(e.status).toBe(501);
        expect(e.message).toMatch(said);
      }
      expect(old.paths).toEqual(['/internal/import-state', '/internal/import-events']);
    });

    // #1705 PR 3: the lever on an old consumer deployment. A 501 either way, and "nothing moved"
    // is true, because the route never ran. Never a move reported as made.
    it(`${era} consumer: import-cursor answers 501, and the watermark holds`, async () => {
      const old = deployment(env.BOARD_SCOPE, boardImportMod, BOARD_OWNER, era);
      const said = era === 'routes-predate' ? /predates cross-app events/ : /cannot move an import watermark.*redeploy it/;
      const before = (await board.client.importState({ tenantId: t, scopeId: c })).cursors;
      const e = (await old.client
        .importCursorMove({
          tenantId: t,
          scopeId: c,
          at: {
            move: { mode: 'skip', from: CRM_VERTICAL, through: 'now', acknowledge: 'skip-events', reason: 'skew' },
            source: { vertical: CRM_VERTICAL, scopeId: p },
            replayId: ulid(),
          },
        })
        .then(() => null, (err: unknown) => err)) as ControlPlaneError;
      expect(e).toBeInstanceOf(ControlPlaneError);
      expect(e.status).toBe(501);
      expect(e.message).toMatch(said);
      expect((await board.client.importState({ tenantId: t, scopeId: c })).cursors).toEqual(before);
    });
  }

  it('an old consumer deployment is a failed edge to "*" in the sweep-run rows, never a silent skip', async () => {
    const runs: SweepRunInput[] = [];
    const edge = await sweepWith(current, deployment(env.BOARD_SCOPE, boardImportMod, BOARD_OWNER, 'routes-predate'), runs);
    expect(edge).toMatchObject({ state: 'failed', producer: { vertical: '*' } });
    // The board consumer's rows. (crm imports from board too, and reads through the same old
    // deployment, so its own producer-side edge fails beside this one, as it should.)
    expect(runs.filter((r) => r.unit.startsWith(`${c}:`))).toEqual([
      expect.objectContaining({ kind: 'vertical-events', unit: `${c}:*`, outcome: 'failed', error: expect.stringMatching(/redeploy/) }),
    ]);
  });

  it('the same edge, once the producer is redeployed, delivers the backlog', async () => {
    const edge = await sweepWith(current);
    expect(edge).toMatchObject({ state: 'delivered', delivered: 1 });
  });
});

/**
 * #1705 PR 2 — the control plane's narrowing against a REAL directory and stored manifests,
 * not a fake admin. Which scopes the phase calls is read from each running version's pushed
 * manifest, through the unaudited `versionImports`: a fleet whose versions import nothing makes
 * zero `/internal` calls, and passes over known versions write no access row.
 */
describe('the hosted narrowing over a real directory (#1705 PR 2)', () => {
  const staff = platformActorId.parse(ulid());
  const sweeper = platformActorId.parse(ulid());
  const noFetch: FetchLike = async () => new Response('unused');
  const t = tenantId.parse(ulid());
  const NONE = ulid();
  const IMPORTS = ulid();
  const quiet = [ulid(), ulid(), ulid(), ulid()].map((id) => scopeId.parse(id));
  const importer = scopeId.parse(ulid());
  let dir: CloudflareScopeHost;
  const board = deployment(env.BOARD_SCOPE, boardImportMod, BOARD_OWNER);

  const manifest = (registry: object) =>
    JSON.stringify({
      version: '1.0.0',
      entry: 'worker.js',
      compatibilityDate: '2025-01-01',
      doClasses: ['ScopeDO'],
      bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
      digests: { manifest: 'm', permission: 'p', migration: 'g' },
      registry,
    });

  const pass = async () => {
    const reach = hostedCrossVerticalReach({
      admin: dir.admin,
      actor: sweeper,
      clientForScope: async (rec) => (rec.vertical === BOARD_VERTICAL ? board.client : undefined),
      readImports: (slug, versionId) => dir.versionImports(slug, versionId),
    });
    const real = reach.candidates!;
    // The real narrowing, over this tenant's rows. The directory is shared with the other
    // describes here, whose scopes carry no version and would (rightly) be kept as doubt.
    const scoped = { ...reach, candidates: (all: readonly Scope[], hint?: CandidatesHint) => real(all.filter((x) => x.tenantId === t), hint) };
    return runPlatformSweep(dir, {
      actor: sweeper,
      fetch: noFetch,
      sweepers: {},
      drainRetries: false,
      gcSnapshots: false,
      reconcileMigrations: false,
      runSchedules: false,
      crossVertical: { reach: scoped },
    });
  };

  beforeAll(async () => {
    await warmControlPlane(env.VE_CONTROL_PLANE);
    const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
    dir = new CloudflareScopeHost({ scope: env.BOARD_SCOPE, controlPlane: env.VE_CONTROL_PLANE, secretBox });
    dir.registerModule(boardImportMod);
    await dir.admin.createTenant(staff, { id: t, slug: `ve-narrow-${t.toLowerCase()}`, name: 'Narrow' });
    await dir.admin.registerVertical(staff, { slug: BOARD_VERTICAL, name: 'Board', source: 'cli', ownerTenant: t });
    const publish = (id: string, registry: object) =>
      dir.admin.publishVersion(staff, {
        id,
        verticalSlug: BOARD_VERTICAL,
        version: id,
        manifestDigest: `m-${id}`,
        permissionDigest: 'p',
        migrationDigest: 'g',
        deploymentRef: `board-${id.toLowerCase()}`,
        manifestJson: manifest(registry),
      });
    await publish(NONE, { permissions: [], roles: [], entityGrants: [] });
    await publish(IMPORTS, {
      permissions: [],
      roles: [],
      entityGrants: [],
      imports: [{ from: CRM_VERTICAL, type: 'crm.customer-created', schemaVersion: 1, declaredBy: ['@test/board-import'] }],
    });
    for (const [s, v] of [...quiet.map((q) => [q, NONE] as const), [importer, IMPORTS] as const]) {
      await dir.provisionScope(staff, { tenantId: t, scopeId: s, vertical: BOARD_VERTICAL });
      await dir.admin.activateScope(staff, t, s);
      await dir.admin.bindScopeVersion(staff, t, s, v);
    }
  });

  it('a version whose manifest imports nothing costs its scopes zero /internal calls; the importing one is asked', async () => {
    board.paths.length = 0;
    await pass();
    // Four scopes on a version that imports nothing: never called. One on a version that does: asked once.
    expect(board.paths).toEqual(['/internal/import-state']);
  });

  it('passes over known versions write no access row, where the audited read would write one per call', async () => {
    // Every actor, not only the sweeper's: a registry read audited under ANY actor is the cost.
    const registryRows = async () =>
      [
        ...(await dir.admin.accessLog(staff, { method: 'versionManifest' })),
        ...(await dir.admin.accessLog(staff, { method: 'versionImports' })),
      ].length;
    // A delta, not a total: the access log is the whole directory's, and a row another
    // describe left in it would read as one of these passes' (#1899).
    const before = await registryRows();
    await pass();
    await pass();
    await pass();
    expect(await registryRows()).toBe(before);
    // The twin: the audited verb does write one, which is why the narrowing does not use it.
    await dir.admin.versionManifest(sweeper, BOARD_VERTICAL, NONE);
    expect((await dir.admin.accessLog(staff, { actor: sweeper, method: 'versionManifest' })).length).toBe(1);
    expect(await registryRows()).toBe(before + 1);
  });
});

/**
 * #1705 PR 2 — the router kick's global bound. A tenant's code sets the response header that
 * asks for a kick, so it can ask on every response. One Durable Object per producer holds the
 * only state that decides how often a pass runs: passes for one producer start at least a window
 * apart, and a burst costs one pass plus one trailing pass, whatever the tenant sends.
 */
describe('the cross-vertical kick is coalesced per producer, fleet-wide (#1705 PR 2)', () => {
  const log = () => env.KICK_LOG.get(env.KICK_LOG.idFromName('log')) as unknown as { lines(): Promise<string[]> };
  const passesFor = async (s: string) => (await log().lines()).filter((l) => l.endsWith(`:${s}`) && l.startsWith('pass:'));
  const askedFor = async (s: string) => (await log().lines()).filter((l) => l.startsWith(`asked:${s}=`));
  const coalescer = (ns: DurableObjectNamespace, t: string, s: string) =>
    ns.get(ns.idFromName(kickCoalescerName(tenantId.parse(t), scopeId.parse(s))));
  const kick = (stub: DurableObjectStub, t: string, s: string): Promise<KickOutcome> =>
    (stub as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s));

  /** Move the recorded start of the last pass back past the window, instead of waiting it out. */
  const windowOver = (stub: DurableObjectStub) =>
    runInDurableObject(stub, async (_i, state) => {
      const st = await state.storage.get<{ lastStartedAt: number }>('state');
      if (st) await state.storage.put('state', { ...st, lastStartedAt: st.lastStartedAt - 61_000 });
    });
  const storageOf = (stub: DurableObjectStub) =>
    runInDurableObject(stub, async (_i, state) => ({
      keys: [...(await state.storage.list()).keys()],
      alarm: await state.storage.getAlarm(),
    }));

  it('a burst of kicks inside the window is one pass, then one trailing pass by alarm, then the object clears', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_TEST, t, s);
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => kick(stub, t, s)));
    expect(outcomes.filter((o) => o === 'ran')).toHaveLength(1);
    expect(outcomes.filter((o) => o !== 'ran')).toHaveLength(7);
    expect(await passesFor(s)).toHaveLength(1);
    // The trailing pass is armed for the window's end, not run now.
    expect((await storageOf(stub)).alarm).not.toBeNull();
    await windowOver(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await passesFor(s)).toHaveLength(2);
    // Nothing was kicked since the trailing pass started: its window's end runs no third pass,
    // and clears the object, so a producer that kicked once leaves no storage behind.
    await windowOver(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await passesFor(s)).toHaveLength(2);
    expect(await storageOf(stub)).toEqual({ keys: [], alarm: null });
  });

  it('a kick during a pass that has outlasted its window joins it, never a second pass beside it', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_SLOW, t, s);
    const lines = async () => (await log().lines()).filter((l) => l.endsWith(`:${s}`));
    const first = kick(stub, t, s);
    // Wait on the pass's own signal, not the clock.
    for (let i = 0; i < 3000 && !(await lines()).includes(`start:${s}`); i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(await kick(stub, t, s)).toBe('coalesced');
    await (env.KICK_LOG.get(env.KICK_LOG.idFromName('log')) as unknown as { record(l: string): Promise<void> }).record(`release:${s}`);
    expect(await first).toBe('ran');
    // One pass, start to end, with nothing started inside it.
    expect(await lines()).toEqual([`start:${s}`, `release:${s}`, `end:${s}`]);
  });

  it('an alarm before the window has passed runs nothing and re-arms', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_TEST, t, s);
    expect(await kick(stub, t, s)).toBe('ran');
    expect(await kick(stub, t, s)).toBe('deferred');
    await runDurableObjectAlarm(stub);
    expect(await passesFor(s)).toHaveLength(1);
    expect((await storageOf(stub)).alarm).not.toBeNull();
  });

  it('#3365: from its alarm only — a kick runs nothing, and a pass that says `more` arms the next until one does not', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_ALARM, t, s);
    // Never inside the kick, whose caller's lifetime would bound the pass: it arms an alarm due at
    // once, which the runtime may fire before this line does — so the pass is waited for, not forced.
    expect(await kick(stub, t, s)).toBe('deferred');
    await runDurableObjectAlarm(stub);
    for (let i = 0; i < 400 && (await passesFor(s)).length < 1; i += 1) await new Promise((r) => setTimeout(r, 5));
    expect(await passesFor(s)).toHaveLength(1);
    // The pass stopped with more to do: the next is armed for the window's end with no kick.
    await windowOver(stub);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await passesFor(s)).toHaveLength(2);
    // That one finished: the object clears.
    await windowOver(stub);
    await runDurableObjectAlarm(stub);
    expect(await passesFor(s)).toHaveLength(2);
    expect(await storageOf(stub)).toEqual({ keys: [], alarm: null });
    // K-69: a kick naming nothing asks for everything; the continuation asked only for what had more.
    expect(await askedFor(s)).toEqual([`asked:${s}=*`, `asked:${s}=events`]);
  });

  it('a kick while its own alarm runs, its window over, sets the next alarm later than the running one, which fires', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_ALARM, t, s);
    // A fresh object's window ended long ago, so outside a handler the kick sets that past time exactly (the idle day's
    // case). Here the kick is made while this object's own alarm runs for `running`, as `runAlarm` records it: an alarm
    // that started before its time by the object's clock, so a time set as asked would be earlier than the one running.
    const { running, armed } = await runInDurableObject(stub, async (instance, state) => {
      const at = Date.now() + 500;
      const outcome = await runAlarm(state.storage, { scheduledTime: at }, () => (instance as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s)));
      expect(outcome).toBe('deferred');
      return { running: at, armed: await state.storage.getAlarm() };
    });
    expect(armed).toBeGreaterThan(running);
    // Not forced: the runtime fires it by itself.
    await vi.waitFor(async () => expect(await passesFor(s)).toHaveLength(1), { timeout: 3_000 });
  });

  it('a kick made as the runtime starts its alarm, before the handler, leaves the next alarm set once the pass has run', async () => {
    // The kick, then the alarm read until it shows none (the runtime has started the run), then a second kick at once:
    // where that lands before the handler has begun, the second kick's set must not be the time of the run.
    const scopes: [string, string][] = [];
    let inGap = 0;
    for (let k = 0; k < 40; k += 1) {
      const t = ulid();
      const s = ulid();
      scopes.push([t, s]);
      await runInDurableObject(coalescer(env.KICK_ALARM, t, s), async (instance, state) => {
        const kick = () => (instance as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s), ['waiting']);
        await kick();
        for (let c = 0; c < 3_000 && (await state.storage.getAlarm()) !== null; c += 1) if (c % 20 === 0) await new Promise((r) => setTimeout(r, 0));
        if ((await state.storage.get<{ lastStartedAt: number }>('state'))?.lastStartedAt === 0) inGap += 1;
        await kick();
      });
    }
    expect(inGap).toBeGreaterThan(0);
    const lost: string[] = [];
    for (const [t, s] of scopes) {
      await vi.waitFor(async () => expect((await passesFor(s)).length).toBeGreaterThan(0), { timeout: 3_000 });
      await vi
        .waitFor(async () => {
          const next = (await runInDurableObject(coalescer(env.KICK_ALARM, t, s), (_i, state) => state.storage.getAlarm())) ?? 0;
          expect(next).toBeGreaterThan(Date.now());
        }, { timeout: 1_000 })
        .catch(() => lost.push(s));
    }
    expect(lost).toEqual([]);
  }, 20_000);

  it('a kick that finds an alarm standing well past, never fired, sets it again for now, and the pass runs', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_ALARM, t, s);
    const set = await runInDurableObject(stub, async (instance, state) => {
      // The window ends in a second; the alarm the runtime will not fire stands 40 s back, which an arm took as covering it.
      await state.storage.put('state', { producer: { tenantId: t, scopeId: s }, lastStartedAt: Date.now() - 59_000, dirty: false });
      const getAlarm = state.storage.getAlarm.bind(state.storage);
      state.storage.getAlarm = async () => Date.now() - 40_000;
      try {
        expect(await (instance as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s))).toBe('deferred');
      } finally {
        state.storage.getAlarm = getAlarm;
      }
      return (await state.storage.getAlarm()) ?? 0;
    });
    expect(set).toBeLessThanOrEqual(Date.now() + 1);
    // Nothing else kicks: the alarm set again runs the pass at the window's end.
    await vi.waitFor(async () => expect(await passesFor(s)).toHaveLength(1), { timeout: 3_000 });
  });

  it('an alarm that runs before its window ends, and reads its own time as the alarm standing, still sets the next one', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_ALARM, t, s);
    const next = await runInDurableObject(stub, async (instance, state) => {
      // A kick waits for the window's end, a second away; the run comes early by this object's clock.
      await state.storage.put('state', { producer: { tenantId: t, scopeId: s }, lastStartedAt: Date.now() - 59_000, dirty: true, wants: ['waiting'] });
      const scheduledTime = Date.now() - 5;
      // A read inside the handler answers the time being run as the alarm standing, once. The runtime never answers
      // so by itself (the time being run reads as none); the stand-in holds that the run sets the next one all the same.
      const getAlarm = state.storage.getAlarm.bind(state.storage);
      let once = true;
      state.storage.getAlarm = async (...a: Parameters<typeof getAlarm>) => {
        if (!once) return getAlarm(...a);
        once = false;
        return scheduledTime;
      };
      try {
        await (instance as unknown as { alarm(info: { scheduledTime: number; retryCount: number; isRetry: boolean }): Promise<void> }).alarm({ scheduledTime, retryCount: 0, isRetry: false });
      } finally {
        state.storage.getAlarm = getAlarm;
      }
      return await state.storage.getAlarm();
    });
    expect(next).toBeGreaterThan(Date.now());
    await vi.waitFor(async () => expect(await passesFor(s)).toHaveLength(1), { timeout: 3_000 });
  });

  it('K-69: a pass is asked for the union of what its kicks named, and only that', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_ALARM, t, s);
    const named = (wants: string[]) => (stub as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s), wants);
    expect(await named(['intents'])).toBe('deferred');
    expect(await named(['events'])).toBe('deferred');
    await runDurableObjectAlarm(stub);
    for (let i = 0; i < 400 && (await passesFor(s)).length < 1; i += 1) await new Promise((r) => setTimeout(r, 5));
    // The continuation named `events` alone: the intents asked for once are not run again.
    await windowOver(stub);
    await runDurableObjectAlarm(stub);
    expect(await askedFor(s)).toEqual([`asked:${s}=events,intents`, `asked:${s}=events`]);
  });

  it.each(['leaves work', 'throws'])('K-74: a pass that %s is come back for by the object itself, later each time, until nothing is left', async (how) => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_ALARM, t, s);
    const note = (l: string) => (env.KICK_LOG.get(env.KICK_LOG.idFromName('log')) as unknown as { record(l: string): Promise<void> }).record(l);
    const later = () => runInDurableObject(stub, async (_i, state) => (await state.storage.get<{ later?: { at: number; returns: number } }>('state'))?.later);
    const reach = (n: number) => vi.waitFor(async () => expect(await passesFor(s)).toHaveLength(n));
    if (how === 'throws') await note(`throws:${s}`);
    await (stub as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s), ['waiting']);
    await runDurableObjectAlarm(stub);
    await reach(1);
    const first = (await later())!;
    expect(first.returns).toBe(0);
    // The window's end runs nothing: it arms the alarm for the return.
    await windowOver(stub);
    await runDurableObjectAlarm(stub);
    expect(await passesFor(s)).toHaveLength(1);
    expect((await storageOf(stub)).alarm).toBe(first.at);
    // Nor does another kick bring it forward or start it over: its pass runs, and the return stays.
    await (stub as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s), ['waiting']);
    await runDurableObjectAlarm(stub);
    await reach(2);
    expect(await later()).toEqual(first);

    const returnNow = async () => {
      await runInDurableObject(stub, async (_i, state) => {
        const now = (await state.storage.get<{ later: { at: number } }>('state'))!;
        await state.storage.put('state', { ...now, lastStartedAt: 0, later: { ...now.later, at: Date.now() - 1 } });
      });
      await runDurableObjectAlarm(stub);
    };
    const before = Date.now();
    await returnNow();
    const second = (await later())!;
    expect(second.returns).toBe(1);
    expect(second.at).toBeGreaterThanOrEqual(before + 900_000);

    // A kick for other work does not hold up a return that is due: one pass does both.
    await (stub as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s), ['events']);
    await returnNow();
    expect((await later())!.returns).toBe(2);

    await note(`settled:${s}`);
    await returnNow();
    expect(await askedFor(s)).toEqual(['waiting', 'waiting', 'waiting', 'events,waiting', 'waiting'].map((w) => `asked:${s}=${w}`));
    await windowOver(stub);
    await runDurableObjectAlarm(stub);
    expect(await storageOf(stub)).toEqual({ keys: [], alarm: null });
  });

  it('D-90 (§5): a stored return keeps its time and gains what a later pass names, or reports it keeps', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_ALARM, t, s);
    const note = (l: string) => (env.KICK_LOG.get(env.KICK_LOG.idFromName('log')) as unknown as { record(l: string): Promise<void> }).record(l);
    const later = () => runInDurableObject(stub, async (_i, state) => (await state.storage.get<{ later?: { at: number; wants: string[] } }>('state'))?.later);
    const reach = (n: number) => vi.waitFor(async () => expect(await passesFor(s)).toHaveLength(n));
    const named = (wants: string[]) => (stub as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s), wants);
    await named(['waiting', 'named:a']);
    await runDurableObjectAlarm(stub);
    await reach(1);
    const first = (await later())!;
    expect(first.wants).toEqual(['waiting', 'named:a']);
    await windowOver(stub);
    await named(['waiting', 'named:b']);
    await runDurableObjectAlarm(stub);
    await reach(2);
    expect(await later()).toEqual({ ...first, wants: ['named:a', 'named:b', 'waiting'] });
    await note(`keep:${s}`);
    await windowOver(stub);
    await named(['waiting']);
    await runDurableObjectAlarm(stub);
    await reach(3);
    await vi.waitFor(async () => expect((await later())!.wants).toEqual(['named:a', 'named:b', 'named:kept', 'waiting']));
    await note(`drop:${s}`);
    await windowOver(stub);
    await named(['waiting']);
    await runDurableObjectAlarm(stub);
    await reach(4);
    await vi.waitFor(async () => expect((await later())!.wants).toEqual(['named:b', 'named:kept', 'waiting']));
    expect((await later())!.at).toBe(first.at);
  });

  it('two producers do not coalesce with each other', async () => {
    const t = ulid();
    const [a, b] = [ulid(), ulid()];
    expect(await kick(coalescer(env.KICK_TEST, t, a), t, a)).toBe('ran');
    expect(await kick(coalescer(env.KICK_TEST, t, b), t, b)).toBe('ran');
    expect(await passesFor(a)).toHaveLength(1);
    expect(await passesFor(b)).toHaveLength(1);
  });

  it('a pass that throws does not fail the kick, and keeps its ask: tried again after a window that doubles, until one runs through', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_THROW, t, s);
    const record = (l: string) => (env.KICK_LOG.get(env.KICK_LOG.idFromName('log')) as unknown as { record(l: string): Promise<void> }).record(l);
    const startedAt = async () => runInDurableObject(stub, async (_i, state) => (await state.storage.get<{ lastStartedAt: number }>('state'))!.lastStartedAt);
    const back = (ms: number) =>
      runInDurableObject(stub, async (_i, state) => {
        const st = await state.storage.get<{ lastStartedAt: number }>('state');
        await state.storage.put('state', { ...st!, lastStartedAt: st!.lastStartedAt - ms });
      });
    expect(await (stub as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s), ['events'])).toBe('ran');
    // The ask is stored again, and the next try waits twice the window.
    const first = await startedAt();
    expect((await storageOf(stub)).alarm).toBeGreaterThanOrEqual(first + 120_000);
    await back(61_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await askedFor(s)).toEqual([`asked:${s}=events`]);
    await back(60_000);
    await runDurableObjectAlarm(stub);
    expect(await askedFor(s)).toEqual([`asked:${s}=events`, `asked:${s}=events`]);
    // A second failure in a row: four windows.
    expect((await storageOf(stub)).alarm).toBeGreaterThanOrEqual((await startedAt()) + 240_000);
    await record(`heal:${s}`);
    await back(240_000);
    await runDurableObjectAlarm(stub);
    expect(await passesFor(s)).toHaveLength(1);
    // Ran through: the count is gone, the window is one again, and with nothing asked the object clears.
    await back(61_000);
    await runDurableObjectAlarm(stub);
    expect(await storageOf(stub)).toEqual({ keys: [], alarm: null });
    expect(await askedFor(s)).toHaveLength(3);
  });

  it('a pass that finds the producer held rests with its ask until a kick, or for as long as it said; one that finds it gone leaves nothing', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_THROW, t, s);
    const record = (l: string) => (env.KICK_LOG.get(env.KICK_LOG.idFromName('log')) as unknown as { record(l: string): Promise<void> }).record(`${l}:${s}`);
    const ask = (wants: string[]) => (stub as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s), wants);
    const stored = () => runInDurableObject(stub, async (_i, state) => (await state.storage.get<{ lastStartedAt: number; wants: string[]; dirty: boolean; restsUntil?: number }>('state'))!);
    const back = (ms: number) =>
      runInDurableObject(stub, async (_i, state) => {
        const st = (await state.storage.get<{ lastStartedAt: number; restsUntil?: number }>('state'))!;
        await state.storage.put('state', { ...st, lastStartedAt: st.lastStartedAt - ms, ...(st.restsUntil ? { restsUntil: st.restsUntil - ms } : {}) });
      });
    await record('held');
    await ask(['events', 'waiting']);
    // The pass named what waits; the alarm stands a day on, and one that fires before it runs nothing.
    const rested = await stored();
    expect(rested).toMatchObject({ dirty: true, wants: ['waiting'], restsUntil: rested.lastStartedAt + 86_400_000 });
    expect((await storageOf(stub)).alarm).toBe(rested.restsUntil);
    await back(120_000);
    await runDurableObjectAlarm(stub);
    expect(await askedFor(s)).toHaveLength(1);
    // The day over, it asks again by itself and rests again.
    await back(86_400_000);
    await runDurableObjectAlarm(stub);
    expect(await askedFor(s)).toEqual([`asked:${s}=events,waiting`, `asked:${s}=waiting`]);
    // A kick ends the rest: the kept ask runs with the kick's, at the window's end.
    expect(await ask(['more'])).toBe('rested');
    const kicked = await stored();
    expect(kicked).not.toHaveProperty('restsUntil');
    expect((await storageOf(stub)).alarm).toBe(kicked.lastStartedAt + 60_000);
    await record('back');
    await record('heal');
    await back(60_000);
    await runDurableObjectAlarm(stub);
    expect((await askedFor(s)).at(-1)).toBe(`asked:${s}=more,waiting`);
    expect(await passesFor(s)).toHaveLength(1);
    await record('gone');
    await ask(['events']);
    await back(60_000);
    await runDurableObjectAlarm(stub);
    expect(await storageOf(stub)).toEqual({ keys: [], alarm: null });
  });

  it('a failed pass whose onError hook throws still keeps its ask, its count and the alarm', async () => {
    const t = ulid();
    const s = ulid();
    const stub = coalescer(env.KICK_THROW, t, s);
    // `KICK_HOOK_THROWS` in test/worker.ts.
    const KICK_HOOK_THROWS = Symbol.for('substrat.test.kick-hook-throws');
    (globalThis as Record<symbol, unknown>)[KICK_HOOK_THROWS] = true;
    try {
      await expect(() => (stub as unknown as KickCoalescerDo).kick(tenantId.parse(t), scopeId.parse(s), ['events'])).rejects.toThrow('the hook threw');
    } finally {
      delete (globalThis as Record<symbol, unknown>)[KICK_HOOK_THROWS];
    }
    const kept = await runInDurableObject(stub, async (_i, state) => ({ state: await state.storage.get<{ wants?: string[]; dirty: boolean; failures?: number }>('state'), alarm: await state.storage.getAlarm() }));
    expect(kept.state).toMatchObject({ wants: ['events'], dirty: true, failures: 1 });
    expect(kept.alarm).not.toBeNull();
  });

  it('holds no authority: a kick naming a fork, a preview, or another tenant, runs no edge through the real pass', async () => {
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const u = tenantId.parse(ulid());
    const p = scopeId.parse(ulid());
    await warmControlPlane(env.VE_CONTROL_PLANE);
    const dir = new CloudflareScopeHost({
      scope: env.CRM_SCOPE,
      controlPlane: env.VE_CONTROL_PLANE,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    });
    dir.registerModule(crmExportMod);
    await dir.admin.createTenant(staff, { id: t, slug: `ve-kick-${t.toLowerCase()}`, name: 'Kick' });
    await dir.provisionScope(staff, { tenantId: t, scopeId: p, vertical: CRM_VERTICAL });
    await dir.admin.activateScope(staff, t, p);
    const fork = await dir.snapshotScope(staff, t, p);
    // A CLEAN-ROOM preview: fresh, not forked, so only its kind says it is not the install.
    // (A snapshot preview is also a fork, and the fork rule would refuse it first.)
    const preview = scopeId.parse(ulid());
    await dir.provisionScope(staff, { tenantId: t, scopeId: preview, vertical: CRM_VERTICAL, kind: 'preview' });
    await dir.admin.activateScope(staff, t, preview);
    expect(await dir.admin.getScopeRecord(staff, t, preview)).toMatchObject({ kind: 'preview', forkedFrom: null });
    const lines = async (s: string) => (await log().lines()).filter((l) => l.includes(s));

    await kick(coalescer(env.KICK_REAL, t, fork), t, fork);
    await kick(coalescer(env.KICK_REAL, t, preview), t, preview);
    await kick(coalescer(env.KICK_REAL, u, p), u, p);
    // Each pass ran, and none got as far as asking for a consumer.
    expect(await lines(fork)).toEqual([`pass:${fork}`]);
    expect(await lines(preview)).toEqual([`pass:${preview}`]);
    expect((await lines(p)).filter((l) => l.startsWith('candidates:'))).toEqual([]);

    // The twin: the real producer, under its own tenant, is resolved and its consumers asked for.
    await kick(coalescer(env.KICK_REAL, t, p), t, p);
    expect((await lines(p)).filter((l) => l.startsWith('candidates:'))).toEqual([`candidates:${p}:${CRM_VERTICAL}`]);
  });
});

/**
 * #1705 PR 3 on workerd: a replay's archive, clear and watermark are ONE `transactionSync` in the
 * consumer's Durable Object. A failure injected at the last statement (a trigger refusing the
 * watermark's delete) leaves the journal, the deliveries and the watermark as they were, and
 * nothing in `_substrat_import_replays`. The twin: with the trigger gone, the replay moves.
 */
describe('adapter-cloudflare (workerd): the replay is atomic (#1705 PR 3)', () => {
  it('a failure mid-move leaves nothing half-moved', async () => {
    await warmControlPlane(env.VE_CONTROL_PLANE);
    const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
    const producer = new CloudflareScopeHost({ scope: env.CRM_SCOPE, controlPlane: env.VE_CONTROL_PLANE, secretBox });
    producer.registerModule(crmExportMod);
    const consumer = new CloudflareScopeHost({ scope: env.BOARD_SCOPE, controlPlane: env.VE_CONTROL_PLANE, secretBox });
    consumer.registerModule(boardImportMod);
    const staff = platformActorId.parse(ulid());
    const writer = principalId.parse(ulid());
    const t = tenantId.parse(ulid());
    await producer.admin.createTenant(staff, { id: t, slug: `ve-atomic-${t.toLowerCase()}`, name: 'Atomic' });
    await producer.admin.grantEntitlement(staff, t, 'crm-export');
    await producer.admin.grantEntitlement(staff, t, 'board-import');
    const install = async (host: CloudflareScopeHost, vertical: string) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    const p = await install(producer, CRM_VERTICAL);
    const c = await install(consumer, BOARD_VERTICAL);
    await producer.admin.grant(staff, { principalId: writer, permission: key('customer:write'), node: { tenantId: t, scopeId: p }, grantedBy: writer });
    await (await producer.getScope(writer, t, p)).invoke('crm/create', { name: 'Kept' });
    const hostOf = (s: ScopeId) => (s === p ? producer : consumer);
    await runPlatformSweep(consumer, {
      actor: staff,
      fetch: (async () => new Response('unused')) as FetchLike,
      sweepers: {},
      drainRetries: false,
      gcSnapshots: false,
      reconcileMigrations: false,
      runSchedules: false,
      crossVertical: {
        reach: {
          candidates: (scopes) => scopes.filter((s) => s.tenantId === t),
          importState: (tt, s) => hostOf(s).admin.importState(staff, tt, s),
          readExports: (tt, s, input) => hostOf(s).admin.readExportedEvents(staff, tt, s, input),
          deliver: (tt, s, batch) => hostOf(s).deliverToPeer(tt, s, batch),
        },
      },
    });
    const stub = env.BOARD_SCOPE.get(env.BOARD_SCOPE.idFromName(c));
    const snapshot = () =>
      runInDurableObject(stub, async (_i, state) => {
        const sql = state.storage.sql;
        return {
          imports: sql.exec('SELECT event_id FROM _substrat_imports ORDER BY event_id').toArray(),
          deliveries: sql.exec('SELECT event_id, consumer_module FROM _substrat_deliveries ORDER BY event_id').toArray(),
          cursors: sql.exec('SELECT source_scope_id, cursor FROM _substrat_import_cursors').toArray(),
          replays: sql.exec('SELECT COUNT(*) AS n FROM _substrat_import_replays').toArray()[0],
        };
      });
    const before = await snapshot();
    expect(before.imports).toHaveLength(1);
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.sql.exec(
        `CREATE TRIGGER injected BEFORE DELETE ON _substrat_import_cursors BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`,
      );
    });
    const move = { mode: 'replay', from: CRM_VERTICAL, after: null, acknowledge: 'rerun-handlers', reason: 'atomicity' } as const;
    await expect(consumer.admin.moveImportCursor(staff, t, c, move)).rejects.toThrow(/injected failure/);
    expect(await snapshot()).toEqual(before);
    await runInDurableObject(stub, async (_i, state) => {
      state.storage.sql.exec('DROP TRIGGER injected');
    });
    await expect(consumer.admin.moveImportCursor(staff, t, c, move)).resolves.toMatchObject({ archived: { journal: 1, deliveries: 1 } });
    expect(await snapshot()).toMatchObject({ imports: [], deliveries: [], cursors: [], replays: { n: 2 } });
  });
});

/**
 * #1738 on workerd: what a CP-less scope serves is its `provisioned_for` RECEIPT, written by
 * `applyProjection`, not an inference from role rows. Driven through the vertical's own
 * `/internal/provision` and the host's restore, and read back from the Durable Object's SQL.
 */
describe('adapter-cloudflare (workerd): the served-here gate reads a provisioned_for receipt (#1738)', () => {
  const crm = deployment(env.CRM_SCOPE, crmExportMod, CRM_OWNER);
  const stubOf = (s: ScopeId) => env.CRM_SCOPE.get(env.CRM_SCOPE.idFromName(s));
  const serves = (t: TenantId, s: ScopeId) => crm.hostFor().importStateLocal(t, s);
  const receiptOf = (s: ScopeId) =>
    runInDurableObject(stubOf(s), async (_i, state) =>
      (state.storage.sql.exec(`SELECT value FROM _substrat_meta WHERE key = 'provisioned_for'`).toArray()[0] as { value: string } | undefined)?.value ?? null,
    );
  const sql = (s: ScopeId, q: string, ...params: unknown[]) =>
    runInDurableObject(stubOf(s), async (_i, state) => {
      state.storage.sql.exec(q, ...(params as never[]));
    });
  const stray = (s: ScopeId, t: TenantId) =>
    sql(s, `INSERT OR REPLACE INTO _substrat_roles (tenant_id, role_key, permissions, source, revoked_at) VALUES (?, 'stray', '[]', 'vertical', NULL)`, t);
  const refused = async (p: Promise<unknown>) => errorCodeOf(await p.then(() => undefined, (e: unknown) => e));

  it('a scope serves exactly the tenant its receipt names', async () => {
    const t = tenantId.parse(ulid());
    const u = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await crm.provision(t, s);
    expect(await receiptOf(s)).toBe(t);
    await expect(serves(t, s)).resolves.toHaveProperty('cursors');
    expect(await refused(serves(u, s))).toBe('conflict');
  });

  it('K-3: a stray role row for another tenant does not make the scope serve it', async () => {
    const t = tenantId.parse(ulid());
    const u = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await crm.provision(t, s);
    await stray(s, u);
    // Inference alone would now say yes for `u`; the receipt says no.
    expect(await refused(serves(u, s))).toBe('conflict');
    await expect(serves(t, s)).resolves.toHaveProperty('cursors');
  });

  it('a scope provisioned before the receipt existed falls back to its role rows', async () => {
    const t = tenantId.parse(ulid());
    const u = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await crm.provision(t, s);
    await sql(s, `DELETE FROM _substrat_meta WHERE key = 'provisioned_for'`);
    expect(await receiptOf(s)).toBeNull();
    await expect(serves(t, s)).resolves.toHaveProperty('cursors');
    expect(await refused(serves(u, s))).toBe('conflict');
    // No receipt and no roles is still a scope this deployment never provisioned.
    expect(await refused(serves(t, scopeId.parse(ulid())))).toBe('conflict');
  });

  it('a reconcile writes the receipt for a legacy scope, after which a stray row no longer counts', async () => {
    const t = tenantId.parse(ulid());
    const u = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await crm.provision(t, s);
    await sql(s, `DELETE FROM _substrat_meta WHERE key = 'provisioned_for'`);
    await stray(s, u);
    // Legacy scope, no receipt: the fallback is the old behaviour, stray row and all.
    await expect(serves(u, s)).resolves.toHaveProperty('cursors');
    await crm.hostFor().projectRolesLocal(t, s, [CRM_OWNER]);
    expect(await receiptOf(s)).toBe(t);
    expect(await refused(serves(u, s))).toBe('conflict');
    await expect(serves(t, s)).resolves.toHaveProperty('cursors');
  });

  it('a projection for another tenant is refused, and moves neither the receipt nor the roles', async () => {
    const t = tenantId.parse(ulid());
    const u = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await crm.provision(t, s);
    const roles = () =>
      runInDurableObject(stubOf(s), async (_i, state) =>
        state.storage.sql.exec(`SELECT tenant_id, role_key FROM _substrat_roles ORDER BY tenant_id, role_key`).toArray(),
      );
    const before = await roles();
    const e = await crm.hostFor().projectRolesLocal(u, s, [CRM_OWNER]).then(() => undefined, (x: unknown) => x);
    // The code crosses the Durable Object boundary as data (#113), and the sentence as written.
    expect(errorCodeOf(e)).toBe('conflict');
    expect(String((e as Error).message)).toMatch(/^applyProjection refused: /);
    expect(String((e as Error).message)).toContain(t);
    expect(String((e as Error).message)).toContain(u);
    expect(await receiptOf(s)).toBe(t);
    expect(await roles()).toEqual(before);
    await expect(serves(t, s)).resolves.toHaveProperty('cursors');
    expect(await refused(serves(u, s))).toBe('conflict');
    // The twin: the same tenant re-projects, as a reconcile does.
    await crm.hostFor().projectRolesLocal(t, s, [CRM_OWNER]);
    expect(await receiptOf(s)).toBe(t);
  });

  it('a projection that fails part-way writes no receipt and leaves the prior roles intact', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await crm.provision(t, s);
    // A scope with no receipt yet, so "not written" is observable.
    await sql(s, `DELETE FROM _substrat_meta WHERE key = 'provisioned_for'`);
    const rolesOf = () =>
      runInDurableObject(stubOf(s), async (_i, state) =>
        state.storage.sql.exec(`SELECT tenant_id, role_key, permissions, revoked_at FROM _substrat_roles ORDER BY role_key`).toArray(),
      );
    const live = (rows: unknown[]) => (rows as { role_key: string; revoked_at: string | null }[]).filter((r) => r.revoked_at === null).map((r) => r.role_key);
    const before = await rolesOf();
    expect(before.length).toBeGreaterThan(0);
    const stub = stubOf(s) as unknown as {
      applyProjection(t: string, roles: unknown[], tuples: unknown[]): Promise<unknown>;
    };
    const good = { role_key: 'ok', permissions: '[]', source: 'vertical' };
    // `permissions` is NOT NULL: this insert throws AFTER the roles were tombstoned (#2531) and `ok` inserted.
    const bad = { role_key: 'bad', permissions: null, source: 'vertical' };
    await expect(() => stub.applyProjection(t, [good, bad], [])).rejects.toThrow();
    expect(await receiptOf(s)).toBeNull();
    // Rolled back whole: no tombstone of the prior roles survives the failed unit either.
    expect(await rolesOf()).toEqual(before);
    // The twin: a valid projection commits the receipt and the new roles together; the prior ones
    // it leaves out are kept as tombstones, never live.
    await stub.applyProjection(t, [good], []);
    expect(await receiptOf(s)).toBe(t);
    expect(live(await rolesOf())).toEqual(['ok']);
    expect((await rolesOf()).length).toBe(before.length + 1);
  });

  it('the receipt survives a restore of the same tenant\'s own dump', async () => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await crm.provision(t, s);
    const dump = await crm.hostFor().exportScopeLocal(s);
    expect(JSON.stringify(dump)).toContain('provisioned_for');
    await crm.hostFor().restoreScopeLocal(s, dump);
    // #2016: the import keeps the store's own receipt across the load, so there is no window
    // without one before the repair the route always runs.
    expect(await receiptOf(s)).toBe(t);
    await crm.hostFor().projectRolesLocal(t, s, [CRM_OWNER]);
    expect(await receiptOf(s)).toBe(t);
    await expect(serves(t, s)).resolves.toHaveProperty('cursors');
  });

  it('a dump from another tenant\'s scope carries no receipt over: the store keeps this tenant\'s', async () => {
    const a = tenantId.parse(ulid());
    const b = tenantId.parse(ulid());
    const from = scopeId.parse(ulid());
    const into = scopeId.parse(ulid());
    await crm.provision(a, from);
    await crm.provision(b, into);
    const dump = await crm.hostFor().exportScopeLocal(from);
    await crm.hostFor().restoreScopeLocal(into, dump);
    // After the import alone, the dump's receipt is not there to be believed: the store's own is.
    expect(await receiptOf(into)).toBe(b);
    await crm.hostFor().projectRolesLocal(b, into, [CRM_OWNER]);
    expect(await receiptOf(into)).toBe(b);
    await expect(serves(b, into)).resolves.toHaveProperty('cursors');
    // The dump's roles for `a` came along, and the receipt is what stops them serving `a`.
    expect(await refused(serves(a, into))).toBe('conflict');
  });
});

/**
 * #2029: the producer's export read is authorized by the CONSUMER's peer grants on the producer
 * scope, so it is a peer door too. A producer rewound to before its consumer was switched off has
 * the consumer's grants back live; the rewind holds the consumer, and the read goes through its
 * door: held, it answers every key missing, so the edge pauses and nothing leaves.
 */
describe('#2029 — a producer rewound past its consumer’s switch releases nothing until the switch is back', () => {
  const crm = deployment(env.CRM_SCOPE, crmExportMod, CRM_OWNER);
  const t = tenantId.parse(ulid());
  const read = { consumer: BOARD_VERTICAL, after: null, wants: [{ type: 'crm.customer-created', schemaVersion: 1 }], limit: 10 };

  const rewound = async (switchOff = true): Promise<ScopeId> => {
    const p = scopeId.parse(ulid());
    const owner = await crm.provision(t, p);
    await (await crm.hostFor().getScope(owner, t, p)).invoke('crm/create', { name: 'Exported' });
    const atBookmark = await crm.hostFor().exportScopeLocal(p);
    if (switchOff) await crm.hostFor().peerSwitchLocal(p, BOARD_VERTICAL, 'off');
    await armRewind(env.CRM_SCOPE, p);
    await crm.hostFor().rewindScopeLocal(p, 'bm-before-switch', { force: true });
    await landRewind(env.CRM_SCOPE, p, atBookmark);
    return p;
  };

  it('the read pauses with every key missing, and releases nothing', async () => {
    const p = await rewound();
    const batch = await crm.hostFor().exportedEventsLocal(t, p, read);
    expect(batch.events).toEqual([]);
    expect(batch.paused?.missing.length).toBeGreaterThan(0);
    expect(batch.next).toBeNull();
  });

  it('twin: nothing switched off — the rewound scope releases its event', async () => {
    const p = await rewound(false);
    const batch = await crm.hostFor().exportedEventsLocal(t, p, read);
    expect(batch).toMatchObject({ paused: null });
    expect(batch.events).toHaveLength(1);
  });

  it('ON lifts the hold, and the event is released', async () => {
    const p = await rewound();
    await crm.hostFor().peerSwitchLocal(p, BOARD_VERTICAL, 'on');
    const batch = await crm.hostFor().exportedEventsLocal(t, p, read);
    expect(batch).toMatchObject({ paused: null });
    expect(batch.events).toHaveLength(1);
  });
});

/**
 * #1686: the operator's capability revoke on the SHARED control plane, for a scope a vertical's own
 * deployment serves. The capability directory is in that deployment's ScopeDO, so the revoke has to
 * cross `/internal/capabilities/revoke` (`capabilityDelegation`, as `capabilityDelegationFor` wires
 * it); the admin row stays on the control plane. The shared host's own namespace (CRM_SCOPE) is not
 * the deployment's (SCOPE), so a revoke that skipped the delegation and wrote locally would
 * find nothing and leave the link working, which these cases would see.
 */
describe('the operator’s capability revoke reaches the deployment serving the scope (#1686)', () => {
  // The deployment's ScopeDO class is the contract suite's, which bundles `capMod`: its
  // `cap/share` is a module minting a link share through `ctx.capabilities`.
  const READ = key('cap:read');
  const SHARE_OWNER: RoleDefinition = { key: 'share-owner', permissions: [READ], source: 'vertical' };
  const SHARE_VERTICAL = 'share-vertical';
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const s2 = scopeId.parse(ulid());
  const inAnHour = () => instant.parse(new Date(Date.now() + 3_600_000).toISOString());
  let dep: ReturnType<typeof deployment>;
  let shared: CloudflareScopeHost;
  let owner: PrincipalId;

  const exchange = (scope: ScopeId, secret: string, mode?: 'become') =>
    dep.hostFor().exchangeCapability(t, scope, secret, mode ? { mode } : undefined);
  const recordIn = async (scope: ScopeId, id: string) =>
    (await dep.hostFor().listCapabilitiesLocal(scope, { includeRevoked: true })).entries.find((r) => r.id === id);
  const revokeRows = async () =>
    (await shared.admin.auditLog(staff)).filter((e) => e.action === 'revokeCapability' && e.scopeId === s);
  /** The phases of every revoke operation on one capability, in the order the log holds them. */
  const phasesOf = async (id: string) =>
    (await revokeRows())
      .filter((e) => (e.after as { capabilityId?: string }).capabilityId === id)
      .map((e) => (e.after as { phase: string }).phase);
  /** A shared control plane whose reach into the deployment is `revoke`, for the failure cases. */
  const sharedWith = (revoke: CapabilityDelegation['revoke']) =>
    new CloudflareScopeHost({ scope: env.CRM_SCOPE, controlPlane: env.VE_CONTROL_PLANE, capabilityDelegation: { revoke } });
  const realRevoke: CapabilityDelegation['revoke'] = (a) =>
    dep.client.revokeCapability({ scopeId: a.scopeId, capabilityId: a.capabilityId, actor: a.actor });
  /** Settle the operation's open intent as the scheduled pass would, and answer its phases after. */
  const settle = async (id: string) => {
    const intent = (await revokeRows()).find(
      (e) => (e.after as { capabilityId?: string; phase: string }).capabilityId === id && (e.after as { phase: string }).phase === 'intent',
    )!;
    expect(await shared.admin.settleUnrecordedOutcome(staff, { intentId: intent.id, error: 'no outcome was recorded (test)' })).toBe(true);
    return phasesOf(id);
  };
  const share = async (scope: ScopeId, entityId: string) =>
    (await dep.hostFor().getScope(owner, t, scope)).invoke<MintedCapability>('cap/share', {
      entity: { entityType: 'folder', entityId },
      permissions: [READ],
      label: `share ${entityId}`,
    });

  beforeAll(async () => {
    await warmControlPlane(env.VE_CONTROL_PLANE);
    const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
    dep = deployment(env.SCOPE, capMod, SHARE_OWNER);
    // The shared control plane: its own namespace, and the revoke's reach into the deployment.
    shared = new CloudflareScopeHost({
      scope: env.CRM_SCOPE,
      controlPlane: env.VE_CONTROL_PLANE,
      secretBox,
      capabilityDelegation: {
        revoke: async (a) => {
          if (a.served.vertical !== SHARE_VERTICAL) throw new Error(`no deployment serving scope ${a.scopeId}`);
          return dep.client.revokeCapability({ scopeId: a.scopeId, capabilityId: a.capabilityId, actor: a.actor });
        },
      },
    });
    await shared.admin.createTenant(staff, { id: t, slug: `cap-revoke-${t.toLowerCase()}`, name: 'Capability revoke' });
    for (const scope of [s, s2]) {
      await shared.provisionScope(staff, { tenantId: t, scopeId: scope, vertical: SHARE_VERTICAL });
      await shared.admin.activateScope(staff, t, scope);
    }
    owner = await dep.provision(t, s);
    const owner2 = await dep.provision(t, s2);
    expect(owner2).toBeDefined();
  });

  it('revokes a link share in the deployment: refused at the next exchange, the record names the operator, the admin row is here', async () => {
    const link = await share(s, 'F1');
    const sibling = await share(s, 'F2');
    await shared.admin.revokeCapability(staff, t, s, link.id);

    expect(dep.paths).toContain('/internal/capabilities/revoke');
    expect(await recordIn(s, link.id)).toMatchObject({ revokedBy: { platform: staff } });
    expect(await exchange(s, link.secret)).toBeNull();
    // The twin: the link beside it, never named, still opens.
    expect(await exchange(s, sibling.secret)).toMatchObject({ kind: 'session', capabilityId: sibling.id });
    expect((await recordIn(s, sibling.id))!.revokedAt).toBeNull();

    // The intent, then the outcome, paired by one operation id — the #1666 grammar.
    expect(await phasesOf(link.id)).toEqual(['intent', 'applied']);
    const rows = (await revokeRows()).filter((e) => JSON.stringify(e.after).includes(link.id));
    const row = rows.find((e) => (e.after as { phase: string }).phase === 'applied')!;
    expect(row).toMatchObject({ actor: staff, vertical: SHARE_VERTICAL, after: { capabilityId: link.id, revoked: true } });
    expect(new Set(rows.map((e) => (e.after as { operationId: string }).operationId)).size).toBe(1);
    // `before` is the deployment's record as it stood: live, and carrying neither secret nor hash.
    expect(row.before).toMatchObject({ id: link.id, revokedAt: null });
    expect(JSON.stringify(rows)).not.toContain(link.secret);
  });

  it('revokes a become link too, and a second revoke of it is idempotent', async () => {
    const claim = await dep.hostFor().mintCapabilityLocal(t, s, { principal: owner, expiresAt: inAnHour(), maxUses: 1 }, staff);
    await shared.admin.revokeCapability(staff, t, s, claim.id);
    await shared.admin.revokeCapability(staff, t, s, claim.id);
    expect(await exchange(s, claim.secret, 'become')).toBeNull();
    expect((await recordIn(s, claim.id))!.uses).toBe(0);
    // The twin: an unrevoked become in the same scope exchanges.
    const other = await dep.hostFor().mintCapabilityLocal(t, s, { principal: owner, expiresAt: inAnHour(), maxUses: 1 }, staff);
    expect(await exchange(s, other.secret, 'become')).toMatchObject({ kind: 'principal', capabilityId: other.id });
  });

  it('a capability the scope does not hold is not_found, audited as refused — including one held by ANOTHER scope, which keeps working', async () => {
    const elsewhere = await dep.hostFor().mintCapabilityLocal(t, s2, { principal: owner, expiresAt: inAnHour(), maxUses: 1 }, staff);
    const refused = await shared.admin.revokeCapability(staff, t, s, elsewhere.id).catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('not_found');
    const stranger = ulid();
    const unknown = await shared.admin.revokeCapability(staff, t, s, stranger as never).catch((e: unknown) => e);
    expect(errorCodeOf(unknown)).toBe('not_found');
    // Nothing changed, and the log says so: the intent, settled refused — never applied.
    expect(await phasesOf(elsewhere.id)).toEqual(['intent', 'refused']);
    expect(await phasesOf(stranger)).toEqual(['intent', 'refused']);
    expect((await recordIn(s2, elsewhere.id))!.revokedAt).toBeNull();
    expect(await exchange(s2, elsewhere.secret, 'become')).toMatchObject({ kind: 'principal', capabilityId: elsewhere.id });
  });

  it('another tenant’s name for the scope is refused before the deployment is reached, and the link keeps working', async () => {
    const link = await share(s, 'F5');
    const reached = dep.paths.filter((p) => p === '/internal/capabilities/revoke').length;
    const refused = await shared.admin.revokeCapability(staff, tenantId.parse(ulid()), s, link.id).catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('not_found');
    expect(dep.paths.filter((p) => p === '/internal/capabilities/revoke').length).toBe(reached);
    // Refused before the audit opens: the scope is not this tenant's, so there is nothing to log.
    expect(await phasesOf(link.id)).toEqual([]);
    expect(await exchange(s, link.secret)).toMatchObject({ kind: 'session' });
    // The twin: the right tenant's name revokes the same link.
    await shared.admin.revokeCapability(staff, t, s, link.id);
    expect(await exchange(s, link.secret)).toBeNull();
  });

  it('a deployment built before the route: 501 "redeploy", nothing revoked, audited as refused', async () => {
    const link = await share(s, 'F3');
    const old = sharedWith((a) =>
      new VerticalClient({
        fetch: (async () => new Response('Not Found', { status: 404 })) as typeof fetch,
        platformSecret: PLATFORM_SECRET,
      }).revokeCapability({ scopeId: a.scopeId, capabilityId: a.capabilityId, actor: a.actor }),
    );
    const refused = await old.admin.revokeCapability(staff, t, s, link.id).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ControlPlaneError);
    expect((refused as ControlPlaneError).status).toBe(501);
    expect(String((refused as Error).message)).toMatch(/redeploy the app/);
    expect(await phasesOf(link.id)).toEqual(['intent', 'refused']);
    expect(await exchange(s, link.secret)).toMatchObject({ kind: 'session' });
  });

  // The should-fix of #2152's review: a revoke that LANDED but whose answer was lost must still be
  // on the admin log, and never read as refused (which says the link still opens).
  it('a revoke whose answer is lost: revoked in the deployment, the intent on the log, settled unknown — never refused', async () => {
    const link = await share(s, 'F6');
    const lossy = sharedWith(async (a) => {
      await realRevoke(a);
      throw new ControlPlaneError(502, 'unreachable during capability-revoke: Network connection lost');
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const failed = await lossy.admin.revokeCapability(staff, t, s, link.id).catch((e: unknown) => e);
      expect((failed as ControlPlaneError).status).toBe(502);
      expect(log.mock.calls.map(([m]) => m)).toContain(UNRECORDED_OUTCOME_LOG);
    } finally {
      log.mockRestore();
    }
    expect(await exchange(s, link.secret)).toBeNull();
    expect(await phasesOf(link.id)).toEqual(['intent']);
    expect(await settle(link.id)).toEqual(['intent', 'unknown']);
  });

  // CodeRabbit on #2152: the call to the deployment is held to AUDITED_CALL_DEADLINE_MS, and its 504
  // (VerticalClient's deadline test pins the 504 itself) may have landed, so it must never read as refused.
  it('a revoke past the deadline (504) may have landed: the intent stays open for the settle, which closes it unknown', async () => {
    const link = await share(s, 'F11');
    const late = sharedWith(async (a) => {
      await realRevoke(a);
      throw new ControlPlaneError(504, 'the vertical did not answer capability-revoke within 60 s; it may have stopped part-way');
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(((await late.admin.revokeCapability(staff, t, s, link.id).catch((e: unknown) => e)) as ControlPlaneError).status).toBe(504);
    } finally {
      log.mockRestore();
    }
    expect(await exchange(s, link.secret)).toBeNull();
    expect(await phasesOf(link.id)).toEqual(['intent']);
    expect(await settle(link.id)).toEqual(['intent', 'unknown']);
  });

  it('a REAPED scope is refused conflict before the audit opens or the deployment is reached; the live scope beside it revokes', async () => {
    const gone = scopeId.parse(ulid());
    await shared.provisionScope(staff, { tenantId: t, scopeId: gone, vertical: SHARE_VERTICAL });
    await shared.admin.activateScope(staff, t, gone);
    const goneOwner = await dep.provision(t, gone);
    const link = await (await dep.hostFor().getScope(goneOwner, t, gone)).invoke<MintedCapability>('cap/share', {
      entity: { entityType: 'folder', entityId: 'G1' },
      permissions: [READ],
    });
    await shared.admin.archiveScope(staff, t, gone);
    await shared.admin.reapScope(staff, t, gone, { force: true });
    const reached = dep.paths.filter((p) => p === '/internal/capabilities/revoke').length;
    const refused = await shared.admin.revokeCapability(staff, t, gone, link.id).catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('conflict');
    expect(String((refused as Error).message)).toMatch(/reaped/);
    expect(dep.paths.filter((p) => p === '/internal/capabilities/revoke').length).toBe(reached);
    const goneRows = (await shared.admin.auditLog(staff)).filter((e) => e.action === 'revokeCapability' && e.scopeId === gone);
    expect(goneRows).toEqual([]);
    // The twin: the same call against a live scope reaches the deployment and revokes.
    const live = await share(s, 'G2');
    await shared.admin.revokeCapability(staff, t, s, live.id);
    expect(dep.paths.filter((p) => p === '/internal/capabilities/revoke').length).toBe(reached + 1);
    expect(await exchange(s, live.secret)).toBeNull();
  });

  it('twin: a refusal from the deployment proves nothing changed, and is recorded refused', async () => {
    const link = await share(s, 'F7');
    const refusing = sharedWith(async () => {
      throw new ControlPlaneError(403, 'forbidden');
    });
    expect(((await refusing.admin.revokeCapability(staff, t, s, link.id).catch((e: unknown) => e)) as ControlPlaneError).status).toBe(403);
    expect(await phasesOf(link.id)).toEqual(['intent', 'refused']);
    expect(await exchange(s, link.secret)).toMatchObject({ kind: 'session' });
  });

  it('an answer naming ANOTHER capability is unknown: the intent stays open, and the call says so', async () => {
    const link = await share(s, 'F8');
    const decoy = await share(s, 'F9');
    const confused = sharedWith(async (a) => {
      await realRevoke(a);
      return (await recordIn(s, decoy.id))!;
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const failed = await confused.admin.revokeCapability(staff, t, s, link.id).catch((e: unknown) => e);
      expect(errorCodeOf(failed)).toBe('unavailable');
      expect(String((failed as Error).message)).toMatch(new RegExp(`record of ${decoy.id}`));
    } finally {
      log.mockRestore();
    }
    expect(await phasesOf(link.id)).toEqual(['intent']);
    expect(await settle(link.id)).toEqual(['intent', 'unknown']);
  });

  it('an applied row the admin log refuses: the revoke stands and the call succeeds, its intent settles unknown', async () => {
    const link = await share(s, 'F10');
    const lift = await refuseAdminRows(s, 'applied');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await shared.admin.revokeCapability(staff, t, s, link.id);
      expect(log.mock.calls.some(([m, f]) => m === UNRECORDED_OUTCOME_LOG && (f as { phase: string }).phase === 'applied')).toBe(true);
    } finally {
      log.mockRestore();
      await lift();
    }
    expect(await exchange(s, link.secret)).toBeNull();
    expect(await phasesOf(link.id)).toEqual(['intent']);
    expect(await settle(link.id)).toEqual(['intent', 'unknown']);
  });

  it('with no delegation configured, a hosted scope is refused unavailable rather than revoked in the wrong namespace', async () => {
    const link = await share(s, 'F4');
    const noReach = new CloudflareScopeHost({
      scope: env.CRM_SCOPE,
      controlPlane: env.VE_CONTROL_PLANE,
      // Any delegation stands the host up as the shared control plane; this one is never called.
      importCursorDelegation: {
        move: async () => {
          throw new Error('not reached');
        },
      },
    });
    const refused = await noReach.admin.revokeCapability(staff, t, s, link.id).catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('unavailable');
    expect(await exchange(s, link.secret)).toMatchObject({ kind: 'session' });
  });
});

/**
 * #4586: staff's revoke of a per-entity grant on the SHARED control plane, for a scope an app's own
 * deployment serves. The tuple is in that deployment's ScopeDO (SCOPE); the shared host's namespace
 * (CRM_SCOPE) holds only a placeholder, where a tombstone would take nothing and answer
 * `changed: false` while the person kept the access. So the revoke crosses
 * `/internal/entity-grants/revoke` (`entityGrantDelegation`), and the admin rows stay here.
 */
describe('staff’s revoke of a per-entity grant reaches the deployment serving the scope (#4586)', () => {
  const READ = key('crate:read');
  const SHARE_OWNER: RoleDefinition = { key: 'share-owner', permissions: [READ], source: 'vertical' };
  const VERTICAL = 'grant-vertical';
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  let dep: ReturnType<typeof deployment>;
  let shared: CloudflareScopeHost;

  const PATH = '/internal/entity-grants/revoke';
  const crate = (id: string) => ({ entityType: 'crate', entityId: id });
  const tuples = (ns: DurableObjectNamespace) => (sql: string) =>
    runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) => state.storage.sql.exec(sql).toArray());
  /** Grant `who` the key on a crate, in the deployment's own ScopeDO, as the app's `ctx.grant` would. */
  const seed = (who: PrincipalId, id: string) =>
    tuples(env.SCOPE)(`INSERT INTO _substrat_tuples (subject, relation, object) VALUES ('principal:${who}', 'granted:${READ}', 'crate:${id}')`);
  /** Whether the deployment still holds it live. */
  const live = async (who: PrincipalId, id: string) =>
    (await tuples(env.SCOPE)(
      `SELECT 1 FROM _substrat_tuples WHERE subject = 'principal:${who}' AND relation = 'granted:${READ}' AND object = 'crate:${id}' AND revoked_at IS NULL`,
    )).length > 0;
  const revoke = (host: CloudflareScopeHost, who: PrincipalId, id: string) =>
    host.admin.revokeEntityGrant(staff, { principalId: who, permission: READ, node: { tenantId: t, scopeId: s }, entity: crate(id) });
  /** Every row of the revokes naming `who`, paired by operation id: a settle's row names only that. */
  const phasesOf = async (who: PrincipalId) => {
    const rows = await shared.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'revokeEntityGrant' });
    const ops = new Set(rows.filter((e) => (e.after as { principalId?: string }).principalId === who).map((e) => (e.after as { operationId: string }).operationId));
    return rows.filter((e) => ops.has((e.after as { operationId: string }).operationId)).map((e) => (e.after as { phase: string }).phase);
  };
  const sharedWith = (delegation: CloudflareScopeHostOptions['entityGrantDelegation']) =>
    new CloudflareScopeHost({ scope: env.CRM_SCOPE, controlPlane: env.VE_CONTROL_PLANE, ...(delegation ? { entityGrantDelegation: delegation } : {}) });
  const reach: EntityGrantDelegation['revoke'] = ({ served: _served, ...a }) => dep.client.revokeEntityGrant(a);

  beforeAll(async () => {
    await warmControlPlane(env.VE_CONTROL_PLANE);
    dep = deployment(env.SCOPE, capMod, SHARE_OWNER);
    shared = sharedWith({
      revoke: async (a) => {
        if (a.served.vertical !== VERTICAL) throw new Error(`no deployment serving scope ${a.scopeId}`);
        return reach(a);
      },
    });
    await shared.admin.createTenant(staff, { id: t, slug: `grant-revoke-${t.toLowerCase()}`, name: 'Grant revoke' });
    await shared.provisionScope(staff, { tenantId: t, scopeId: s, vertical: VERTICAL });
    await shared.admin.activateScope(staff, t, s);
    await dep.provision(t, s);
  });

  it('reached: the deployment tombstones the grant, a repeat changes nothing, and both are on this side’s log', async () => {
    const who = principalId.parse(ulid());
    await seed(who, 'c1');
    await seed(who, 'c2');
    expect(await revoke(shared, who, 'c1')).toEqual({ changed: true });
    expect(dep.paths).toContain(PATH);
    expect(await live(who, 'c1')).toBe(false);
    expect(await live(who, 'c2')).toBe(true);
    expect(await revoke(shared, who, 'c1')).toEqual({ changed: false });
    expect(await phasesOf(who)).toEqual(['intent', 'applied', 'intent', 'refused']);
    const applied = (await shared.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'revokeEntityGrant' }))
      .find((e) => (e.before as { principalId?: string }).principalId === who && (e.after as { phase: string }).phase === 'applied')!;
    expect(applied).toMatchObject({ actor: staff, vertical: VERTICAL, after: { changed: true } });
  });

  it('an app built before the route: unavailable, asks for a new push, nothing revoked, audited refused', async () => {
    const who = principalId.parse(ulid());
    await seed(who, 'c3');
    const old = sharedWith({
      revoke: ({ served: _served, ...a }) =>
        new VerticalClient({
          fetch: (async () => new Response('Not Found', { status: 404 })) as typeof fetch,
          platformSecret: PLATFORM_SECRET,
        }).revokeEntityGrant(a),
    });
    const refused = await revoke(old, who, 'c3').catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('unavailable');
    expect(String((refused as Error).message)).toMatch(/push the app again/);
    expect(await phasesOf(who)).toEqual(['intent', 'refused']);
    expect(await live(who, 'c3')).toBe(true);
  });

  it('a deployment that does not answer: the intent stays open and settles unknown, never a silent no-op', async () => {
    const who = principalId.parse(ulid());
    await seed(who, 'c4');
    const lossy = sharedWith({
      revoke: async () => {
        throw new ControlPlaneError(502, 'unreachable during entity-grant-revoke: Network connection lost');
      },
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const failed = await revoke(lossy, who, 'c4').catch((e: unknown) => e);
      expect((failed as ControlPlaneError).status).toBe(502);
      expect(log.mock.calls.map(([m]) => m)).toContain(UNRECORDED_OUTCOME_LOG);
    } finally {
      log.mockRestore();
    }
    expect(await phasesOf(who)).toEqual(['intent']);
    const intent = (await shared.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'revokeEntityGrant' }))
      .find((e) => (e.before as { principalId?: string }).principalId === who)!;
    expect(await shared.admin.settleUnrecordedOutcome(staff, { intentId: intent.id, error: 'no outcome was recorded (test)' })).toBe(true);
    expect(await phasesOf(who)).toEqual(['intent', 'unknown']);
  });
});

/**
 * #4586: staff's revoke of a per-entity grant on the SHARED control plane (any delegation set), for
 * a scope bound to an app. The app's tuples are in its own deployment; this host's namespace holds a
 * module-less placeholder, where a tombstone would match nothing and answer `changed: false` while
 * the person kept the access. A shared control plane with no reach into the app's deployment
 * (`entityGrantDelegation` unset) refuses `unavailable` before anything is written, through the
 * host and through the staff route alike.
 */
describe('staff’s revoke of a per-entity grant with no reach into the app refuses (#4586)', () => {
  const READ = key('crate:read');
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const who = principalId.parse(ulid());
  const entity = { entityType: 'crate', entityId: 'c1' };
  let shared: CloudflareScopeHost;

  beforeAll(async () => {
    await warmControlPlane(env.VE_CONTROL_PLANE);
    // A delegation set is what makes this host the shared control plane.
    shared = new CloudflareScopeHost({
      scope: env.CRM_SCOPE,
      controlPlane: env.VE_CONTROL_PLANE,
      capabilityDelegation: { revoke: async () => { throw new Error('not this verb'); } },
    });
    await shared.admin.createTenant(staff, { id: t, slug: `grant-revoke-${t.toLowerCase()}`, name: 'Grant revoke' });
    await shared.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'grant-vertical' });
    await shared.admin.activateScope(staff, t, s);
  });

  it('the host and the staff route both refuse unavailable, never changed:false, and nothing is logged', async () => {
    const refused = await shared.admin
      .revokeEntityGrant(staff, { principalId: who, permission: READ, node: { tenantId: t, scopeId: s }, entity })
      .catch((e: unknown) => e);
    expect(errorCodeOf(refused)).toBe('unavailable');
    expect(String((refused as Error).message)).toMatch(/served by the 'grant-vertical' deployment.*Nothing was revoked/);

    const api = createControlPlaneApi({ host: shared, authenticate: UNSAFE_devPlatformActorAuth() });
    const res = await api.request(`/tenants/${t}/scopes/${s}/entity-grants`, {
      method: 'DELETE',
      headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
      body: JSON.stringify({ principalId: who, permission: READ, entity }),
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).not.toEqual({ changed: false });
    expect(body).toMatchObject({ code: 'unavailable' });
    expect(await shared.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'revokeEntityGrant' })).toEqual([]);
  });
});
