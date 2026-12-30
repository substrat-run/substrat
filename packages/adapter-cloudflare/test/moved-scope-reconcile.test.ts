/**
 * A moved scope is reconciled at its new script. A scope that moves to another script of its app is copied
 * first and routed second, so what the platform changes in between lands in the copy it leaves. The write that
 * changes the route clears the scope's reconcile receipt, and the move reconciles the new copy at once; the
 * scheduled reconcile finds it due whatever became of that.
 *
 * Driven over what is deployed: the control-plane API and its directory, the real `VerticalClient`, an app's
 * mounted `/internal/*` surface, and one Durable Object namespace per script (`MovedFromScopeDO`,
 * `MovedToScopeDO`). The scope is adopted at the version it already runs, the move no version change announces.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  permissionKey, platformActorId, principalId, scopeId, tenantId,
  type ConnectionId, type PrincipalId, type Scope, type ScopeId, type TenantId,
} from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CONNECTION_REVOCATIONS_MAX, MOVED_RECONCILE_MS, retryScopeScriptCopies, resendConnectionRevocations, createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, VerticalClient } from '@substrat-run/control-plane-api';
import { heldVersion, scheduleMod } from '@substrat-run/contract-tests';
import { mountPlatformSurface, type PlatformSurfaceDeps } from '@substrat-run/vertical-host';
import { DELIVERY_MODE_KEY, DELIVERY_HANDOFF_KEY } from '../src/delivery-handoff.js';
import { PURGE_ALARM_KEY, SCOPE_SERVED_KEY } from '../src/scope-do.js';
import { SCOPE_WAKE_KEY } from '../src/scope-wake.js';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';
import { cadenceDueHost, movedAsks } from './worker.js';

const SECRET = 'moved-scope-platform-secret';
const PROVIDER = `oidc:moved-${ulid().toLowerCase()}`;
const SCHED = scheduleMod.manifest.id;
const staff = platformActorId.parse(ulid());
const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
const KEY = permissionKey.parse('due:write');
const READ = permissionKey.parse('due:read');
type Env = { CADENCE_DUE_SCOPE: DurableObjectNamespace };

/** The two copies of a scope, by the script they are in. */
const FROM = env.MOVED_FROM_SCOPE;
const TO = env.MOVED_TO_SCOPE;
const stub = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s));
const rows = (ns: DurableObjectNamespace, s: ScopeId, q: string, ...params: unknown[]) =>
  runInDurableObject(stub(ns, s), (_i, state) => state.storage.sql.exec(q, ...params).toArray());
const stored = <T>(ns: DurableObjectNamespace, s: ScopeId, key: string) => runInDurableObject(stub(ns, s), (_i, state) => state.storage.get<T>(key));

/**
 * Fire one copy's own alarm with every schedule it holds long due, and say which of them it ran. The state rows
 * travel with the copy, so what the copy it left ran is made old here first.
 */
const LONG_AGO = '2020-01-01T00:00:00.000Z';
const ranByAlarm = async (ns: DurableObjectNamespace, s: ScopeId) => {
  await rows(ns, s, `UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, LONG_AGO);
  await runDurableObjectAlarm(stub(ns, s));
  return (await rows(ns, s, `SELECT schedule_op FROM _substrat_schedule_state WHERE kind = 'schedule' AND last_run_at <> ? ORDER BY schedule_op`, LONG_AGO)).map((r) => r['schedule_op']);
};

/** As `ranByAlarm`, whatever the copy decided earlier about when it is next to look. */
const ranWhenDue = async (ns: DurableObjectNamespace, s: ScopeId) => {
  await runInDurableObject(stub(ns, s), async (_i, state) => {
    const at = await state.storage.get<Record<string, unknown>>(PURGE_ALARM_KEY);
    if (!at) return;
    const { notBefore: _notBefore, metAt: _metAt, ...rest } = at;
    await state.storage.put(PURGE_ALARM_KEY, rest);
    if (await state.storage.getAlarm() !== null) await state.storage.setAlarm(Date.now() + 365 * 86_400_000);
  });
  return ranByAlarm(ns, s);
};

/** The truths a reconcile carries, as one copy of the scope holds them. */
const holds = async (ns: DurableObjectNamespace, s: ScopeId, connection: ConnectionId) => {
  const grants = await rows(ns, s, `SELECT relation, object FROM _substrat_tuples WHERE subject = ? AND revoked_at IS NULL ORDER BY relation, object`, `connection:${connection}`);
  return {
    links: (await rows(ns, s, 'SELECT external_id FROM _substrat_identity_links ORDER BY external_id')).map((r) => r['external_id']),
    entitlements: (await rows(ns, s, 'SELECT entitlement_key FROM _substrat_entitlements ORDER BY entitlement_key')).map((r) => r['entitlement_key']),
    sealing: (await rows(ns, s, 'SELECT provider FROM _substrat_connection_keys ORDER BY provider')).map((r) => r['provider']),
    scopeWide: grants.filter((g) => g['object'] === `scope:${s}`).map((g) => String(g['relation']).replace('granted:', '')),
    onEntity: grants.filter((g) => g['object'] !== `scope:${s}`).map((g) => g['object']),
    schedules: (await cadenceDueHost(ns).systemGrantsStatusLocal(s)).find((m) => m.moduleId === SCHED)?.schedules,
  };
};

type AppKind = 'keeps-an-owner' | 'unclaimed-seat' | 'no-owner-record';

describe('a moved scope is reconciled at its new script', () => {
  const slug = `moved-${ulid().toLowerCase()}`;
  const live = `${slug}-live`;
  const versionId = ulid();
  /** The next version, which a scope that is bound to it runs in that version's own script. */
  const nextVersionId = ulid();
  /** A version's own script, as a push names it. */
  const scriptOf = (id: string) => `${slug}-${id.toLowerCase()}`;
  const pushed = scriptOf(versionId);
  const home = tenantId.parse(ulid());
  const owners = new Map<string, PrincipalId>();
  const kinds = new Map<string, AppKind>();
  let dir: CloudflareScopeHost;
  let api: ReturnType<typeof createControlPlaneApi>;
  /** How long a move waits for its reconcile: the default, but in the one test about it. */
  let waitMs: number | undefined;

  /** Whether the scripts can seal their store for a move. */
  let seals = false;

  /** What runs as one request reaches a script, by route: before the app sees it, or once it has answered. */
  type Step = (path: string, ref: string, s: ScopeId | undefined) => Promise<void>;
  const steps: { before?: Step; after?: Step; late?: Step } = {};
  /** Every request a script was sent, in order. */
  const sent: { path: string; ref: string; scopeId?: string }[] = [];

  const surface = (kind: AppKind) => {
    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface(app, {
      platformSecret: () => SECRET,
      hostFor: (e: Env) => cadenceDueHost(e.CADENCE_DUE_SCOPE),
      roles: [{ key: 'boss', permissions: [KEY, READ], source: 'vertical' }],
      ownerRoleKey: 'boss',
      ...(kind === 'no-owner-record' ? {} : { resolveOwner: async (_e: Env, r: { scopeId: ScopeId }) => (kinds.get(r.scopeId) === 'unclaimed-seat' ? null : owners.get(r.scopeId) ?? null) }),
    } satisfies PlatformSurfaceDeps<Env>);
    return app;
  };
  const apps = { record: surface('keeps-an-owner'), none: surface('no-owner-record') };

  /** The scope a request is about: its body's, else its query's. */
  const scopeOf = async (req: Request) => {
    const body = req.method === 'POST' ? ((await req.clone().json().catch(() => null)) as { scopeId?: ScopeId } | null) : null;
    return body?.scopeId ?? (new URL(req.url).searchParams.get('scopeId') as ScopeId | null) ?? undefined;
  };
  const clientFor = (ref: string): VerticalClient =>
    new VerticalClient({
      platformSecret: SECRET,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        const path = new URL(req.url).pathname;
        const s = await scopeOf(req);
        sent.push({ path, ref, ...(s ? { scopeId: s } : {}) });
        await steps.before?.(path, ref, s);
        // Scripts that cannot seal, so a removal can still land after the move's last look at the copy it leaves.
        if (path === '/internal/move-seal' && !seals) return new Response(null, { status: 404 });
        const app = s && kinds.get(s) === 'no-owner-record' ? apps.none : apps.record;
        const res = await app.fetch(req, { CADENCE_DUE_SCOPE: ref === pushed ? FROM : TO });
        await steps.after?.(path, ref, s);
        await steps.late?.(path, ref, s);
        return res;
      }) as typeof fetch,
    });
  /** The script a scope's requests reach, by the ladder every platform call climbs. */
  const refOf = (scope: Pick<Scope, 'servingRef' | 'verticalVersionId'>) => scope.servingRef ?? scriptOf(scope.verticalVersionId!);
  const serving = async (t: TenantId, s: ScopeId) => clientFor(refOf((await dir.admin.getScopeRecord(staff, t, s))!));

  beforeAll(async () => {
    await warmControlPlane(env.PC_CONTROL_PLANE);
    dir = new CloudflareScopeHost({
      scope: env.PC_SCOPE, controlPlane: env.PC_CONTROL_PLANE, secretBox,
      connectorDelegation: {
        invoke: async () => undefined, uploadAttachment: async () => { throw new Error('not used'); }, openAttachment: async () => null,
        grants: async (a) => (await serving(a.tenantId, a.scopeId)).connectorGrants(a),
        grant: async ({ entity, vertical: _vertical, ...a }) => {
          const client = await serving(a.tenantId, a.scopeId);
          await (entity ? client.connectorEntityGrant({ ...a, entity }) : client.connectorGrant(a));
        },
        revoke: async (a) => (await serving(a.tenantId, a.scopeId)).connectorRevoke(a),
      },
      systemSwitchDelegation: {
        switch: async (a) => (await serving(a.tenantId, a.scopeId)).systemSwitch(a),
        status: async (a) => (await serving(a.tenantId, a.scopeId)).systemGrantsStatus(a),
        fenceSupported: async (a) => (await serving(a.tenantId, a.scopeId)).switchFence(a),
      },
      lifecycleDelegation: { deliver: async (a) => (await serving(a.tenantId, a.scopeId)).setLifecycle(a) },
    });
    await dir.admin.registerIdentityPool(staff, { provider: PROVIDER, topology: 'central', tenantId: null });
    await dir.admin.createTenant(staff, { id: home, slug: `home-${home.toLowerCase()}`, name: 'Home' });
    await dir.admin.registerVertical(staff, { slug, name: 'Moved', source: 'cli', ownerTenant: home });
    for (const [id, version, deploymentRef] of [[versionId, '1.0.0', pushed], [nextVersionId, '1.0.1', scriptOf(nextVersionId)]] as const) await dir.admin.publishVersion(staff, await heldVersion({
      id, verticalSlug: slug, version, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef,
      manifestJson: JSON.stringify({
        version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: 'm', permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [] },
      }),
    }));
    await dir.admin.setVerticalServing(staff, slug, { ref: live, versionId, doClasses: [], migrationTag: 't1' });
    api = createControlPlaneApi({
      host: dir,
      authenticate: UNSAFE_devPlatformActorAuth(),
      platformBaseDomains: ['global.substrat.run'],
      provisionRetryDelaysMs: [1],
      get movedReconcileMs() { return waitMs; },
      resolveVerticalVersion: async (_slug: string, id: string) => clientFor(scriptOf(id)),
      resolveVerticalRef: async (ref: string) => clientFor(ref),
    });
  });
  afterAll(async () => dir.close());

  /** A scope of a tenant of its own, provisioned and reconciled in the script it will leave, with every kind of truth in it. */
  const install = async (kind: AppKind = 'keeps-an-owner') => {
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const owner = principalId.parse(ulid());
    const person = principalId.parse(ulid());
    kinds.set(s, 'keeps-an-owner');
    owners.set(s, owner);
    await dir.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Acme' });
    await dir.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await dir.admin.activateScope(staff, t, s);
    await dir.admin.bindScopeVersion(staff, t, s, versionId);
    await dir.admin.setScopeServingRef(staff, t, s, null);
    await dir.admin.linkIdentity(staff, { provider: PROVIDER, externalId: 'sub-1', principal: person, tenantId: t });
    await dir.admin.grantEntitlement(staff, t, 'sched');
    await dir.admin.grantEntitlement(staff, t, 'due');
    const connection = ulid() as ConnectionId;
    await dir.admin.createConnection(staff, { id: connection, tenantId: t, vertical: slug, provider: 'signer', label: 'Signer', secret: { token: 'x' } });
    await clientFor(pushed).provisionInstance({ tenantId: t, scopeId: s, owner, slug: 'acme', name: 'Acme' } as Parameters<VerticalClient['provisionInstance']>[0]);
    for (const grant of [{ permission: KEY }, { permission: READ, entity: { entityType: 'doc', entityId: 'd1' } }]) {
      await dir.admin.grantToConnection(staff, { connectionId: connection, node: { tenantId: t, scopeId: s }, grantedBy: staff, ...grant } as Parameters<typeof dir.admin.grantToConnection>[1]);
    }
    const node = { tenantId: t, scopeId: s };
    expect(await reconcile(node)).toBe(200);
    kinds.set(s, kind);
    expect(await holds(FROM, s, connection)).toMatchObject({ entitlements: ['due', 'sched'], scopeWide: [KEY], onEntity: ['doc:d1'], schedules: 'on' });
    return { t, s, node, owner, person, connection };
  };
  const reconcile = async (n: { tenantId: TenantId; scopeId: ScopeId }) =>
    (await api.request(`/tenants/${n.tenantId}/scopes/${n.scopeId}/provision`, { method: 'POST', headers: auth, body: '{}' })).status;
  const adopt = (n: { tenantId: TenantId; scopeId: ScopeId }) =>
    api.request(`/tenants/${n.tenantId}/scopes/${n.scopeId}/adopt-serving`, { method: 'POST', headers: auth });
  /**
   * Move the scope, with `change` run just before the route changes: after the move's last look at the copy it leaves,
   * since a change before that look has the scope copied again, with the change in it.
   */
  const moveWith = async (n: { tenantId: TenantId; scopeId: ScopeId }, change?: () => Promise<unknown>) => {
    let ran = false;
    const bind = dir.admin.bindScopeVersion.bind(dir.admin);
    const spy = vi.spyOn(dir.admin, 'bindScopeVersion').mockImplementation(async (...args) => {
      if (!ran && args[2] === n.scopeId && args[4]?.servingRef === live) {
        ran = true;
        expect((await dir.admin.getScopeRecord(staff, n.tenantId, n.scopeId))?.servingRef ?? null).toBeNull();
        await change?.();
      }
      return bind(...args);
    });
    try {
      const res = await adopt(n);
      expect(res.status, await res.clone().text()).toBe(200);
    } finally {
      spy.mockRestore();
    }
    expect(ran).toBe(true);
    expect((await dir.admin.getScopeRecord(staff, n.tenantId, n.scopeId))?.servingRef).toBe(live);
  };
  type Installed = Awaited<ReturnType<typeof install>>;
  /** Every removal of a kind the reconcile answers for, made the way the platform makes it. */
  const removeAll = async ({ t, s, node, person, connection }: Installed) => {
    await dir.admin.unlinkIdentity(staff, t, person);
    await dir.admin.revokeEntitlement(staff, t, 'due');
    for (const permission of [KEY, READ]) await dir.admin.revokeFromConnection(staff, { connectionId: connection, permission, node, revokedBy: staff });
    await dir.admin.revokeFromSystem(staff, { moduleId: SCHED, node: { tenantId: t, scopeId: s }, reason: 'stop it' });
  };

  it('takes off the new copy what was removed after the copy was made', async () => {
    const at = await install();
    const before = await holds(FROM, at.s, at.connection);
    expect(before).toMatchObject({ links: ['sub-1'], sealing: ['signer'] });
    await moveWith(at.node, () => removeAll(at));
    expect(await holds(TO, at.s, at.connection)).toEqual({ ...before, links: [], entitlements: ['sched'], scopeWide: [], onEntity: [], schedules: 'off' });
    // And the move wrote the receipt of that reconcile, for the script the scope is at now.
    expect((await dir.admin.getScopeRecord(staff, at.t, at.s))?.provisionedVersionId).toBe(versionId);
  });

  it('copies the scope again when a key is taken back after its copy was loaded, and that copy lacks the key', async () => {
    const at = await install();
    let copies = 0;
    steps.after = async (path, ref, s) => {
      if (s !== at.s || ref !== live || !path.startsWith('/internal/restore')) return;
      copies += 1;
      if (copies > 1) return;
      expect(await holds(TO, at.s, at.connection)).toMatchObject({ scopeWide: [KEY] });
      await dir.admin.revokeFromConnection(staff, { connectionId: at.connection, permission: KEY, node: at.node, revokedBy: staff });
    };
    try {
      // Read before the route changes, so it is the copy that lacks it and not the reconcile after the move that took it off.
      await moveWith(at.node, async () => expect(await holds(TO, at.s, at.connection)).toMatchObject({ scopeWide: [], onEntity: ['doc:d1'] }));
    } finally {
      delete steps.after;
    }
    expect(copies).toBeGreaterThan(1);
  });

  it('refuses a removal while a sealed copy is left, to be sent again, and it lands on the new copy', async () => {
    const at = await install();
    const take = () => dir.admin.revokeFromConnection(staff, { connectionId: at.connection, permission: KEY, node: at.node, revokedBy: staff });
    seals = true;
    try {
      await moveWith(at.node, async () => {
        await expect(take()).rejects.toMatchObject({ status: 503, message: expect.stringContaining('send it again') });
      });
    } finally {
      seals = false;
    }
    await take();
    expect(await holds(TO, at.s, at.connection)).toMatchObject({ scopeWide: [], onEntity: ['doc:d1'] });
  });

  it('runs a due schedule in the new copy alone after a sealed move, and moves back over the old one', async () => {
    const at = await install();
    const ticks = async (ns: DurableObjectNamespace) => (await rows(ns, at.s, 'SELECT COUNT(*) AS n FROM sched_ticks'))[0]!['n'];
    expect(await ranWhenDue(FROM, at.s)).not.toEqual([]);
    const before = await ticks(FROM);
    seals = true;
    try {
      await moveWith(at.node);
      // Before any clean-up has looked at the old copy.
      expect([await ranWhenDue(FROM, at.s), await ticks(FROM)]).toEqual([[], before]);
      expect(await ranWhenDue(TO, at.s)).not.toEqual([]);
      await retryScopeScriptCopies({ admin: dir.admin, actor: staff, resolveRef: async (ref) => clientFor(ref) });
      expect((await dir.admin.listScopeScriptCopies(staff, { tenantId: at.t, scopeId: at.s })).map((c) => c.state)).toEqual(['done', 'done']);
      expect(await dir.admin.listOpsFailures(staff, { scopeId: at.s })).toEqual([]);
      // Another app of the tenant, served from the script the scope left.
      const back = `back-${ulid().toLowerCase()}`;
      const id = ulid();
      await dir.admin.registerVertical(staff, { slug: back, name: 'Back', source: 'cli', ownerTenant: home });
      await dir.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: back, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${back}-${id.toLowerCase()}`,
        manifestJson: JSON.stringify({
          version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'],
          bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
          digests: { manifest: 'm', permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [] },
        }),
      }));
      await dir.admin.setVerticalServing(staff, back, { ref: pushed, versionId: id, doClasses: [], migrationTag: 't1' });
      const moved = await api.request(`/tenants/${at.t}/scopes/${at.s}/rebind-vertical`, { method: 'POST', headers: auth, body: JSON.stringify({ vertical: back }) });
      expect(moved.status, await moved.clone().text()).toBe(200);
      expect(await ranWhenDue(FROM, at.s)).not.toEqual([]);
    } finally {
      seals = false;
    }
  });

  it('takes off a withdrawn connection\'s sealing key and every grant it had', async () => {
    const at = await install();
    await moveWith(at.node, () => dir.admin.revokeConnection(staff, at.connection));
    expect(await holds(TO, at.s, at.connection)).toMatchObject({ sealing: [], scopeWide: [], onEntity: [] });
  });

  it('holds the same after one reconcile when the removals come just after the route changed', async () => {
    const at = await install();
    await moveWith(at.node);
    expect(await holds(TO, at.s, at.connection)).toMatchObject({ links: ['sub-1'], scopeWide: [KEY], schedules: 'on' });
    await removeAll(at);
    expect(await reconcile(at.node)).toBe(200);
    expect(await holds(TO, at.s, at.connection)).toMatchObject({ links: [], entitlements: ['sched'], scopeWide: [], onEntity: [], schedules: 'off' });
  });

  it('a move whose own reconcile fails leaves the scope due, and the next reconcile takes the removals off', async () => {
    const at = await install();
    const receipt = async () => (await dir.admin.getScopeRecord(staff, at.t, at.s))?.provisionedVersionId ?? null;
    expect(await receipt()).toBe(versionId);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    steps.before = async (path, ref, s) => {
      if (s === at.s && ref === live && path === '/internal/reconcile') throw new Error('the script did not answer');
    };
    try {
      // A switch call would clear the receipt by itself, so none is made here.
      await moveWith(at.node, async () => {
        await dir.admin.unlinkIdentity(staff, at.t, at.person);
        await dir.admin.revokeFromConnection(staff, { connectionId: at.connection, permission: KEY, node: at.node, revokedBy: staff });
        expect(await receipt()).toBe(versionId);
      });
    } finally {
      delete steps.before;
    }
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('not reconciled within its move'), expect.objectContaining({ scopeId: at.s }));
    warned.mockRestore();
    // The app kept the reconcile from landing, and the connection key comes off all the same.
    expect(await holds(TO, at.s, at.connection)).toMatchObject({ links: ['sub-1'], scopeWide: [], onEntity: ['doc:d1'] });
    // The receipt the scope held at this very version went with the route, so the scheduled reconcile finds it due.
    expect(await receipt()).toBeNull();
    expect(await reconcile(at.node)).toBe(200);
    expect(await holds(TO, at.s, at.connection)).toMatchObject({ links: [], scopeWide: [] });
    expect(await receipt()).toBe(versionId);
  });

  it.each([['holds the scope\'s work', true], ['was set before a mark held anything', false]] as const)(
    'a mark left on the live copy that %s goes with the next reconcile, which asks nothing more once it is gone', async (_what, holds) => {
      const at = await install();
      const host = cadenceDueHost(FROM);
      await dir.admin.recordScopeScriptCopy(staff, at.t, at.s, pushed, ulid(), { role: 'source' });
      const [copy] = await dir.admin.listScopeScriptCopies(staff, { tenantId: at.t, scopeId: at.s });
      await dir.admin.settleScopeScriptCopy(staff, at.t, at.s, pushed, copy!.moveId, 'kept');
      expect(await host.wipeCarriedLocal(at.s, 'another-stamp', { to: live, at: LONG_AGO }, { protectIfChanged: true })).toBe(false);
      if (!holds) await runInDurableObject(stub(FROM, at.s), (_i, state) => state.storage.kv.put(SCOPE_SERVED_KEY, at.t));
      expect(await host.lifecycleHeld(at.s)).toBe(holds);
      expect(await reconcile(at.node)).toBe(200);
      expect([await host.keptCopyLocal(at.s), await host.lifecycleHeld(at.s)]).toEqual([null, false]);
      expect(await runInDurableObject(stub(FROM, at.s), (_i, state) => state.storage.kv.get(SCOPE_SERVED_KEY))).toBe(at.t);
      expect((await dir.admin.listScopeScriptCopies(staff, { tenantId: at.t, scopeId: at.s })).map((c) => c.state)).toEqual(['done']);
      const released = async () => (await dir.admin.auditLog(staff, { tenantId: at.t, action: 'resolveKeptCopy' })).length;
      expect(await released()).toBe(1);
      expect(await dir.admin.listOpsFailures(staff, { scopeId: at.s })).toEqual([]);
      sent.length = 0;
      expect(await reconcile(at.node)).toBe(200);
      expect([sent.filter((r) => r.path.startsWith('/internal/kept-copy')), await released()]).toEqual([[], 1]);
    });

  it('answers the same for a scope carried onto another version\'s own script', async () => {
    const at = await install();
    const before = await holds(FROM, at.s, at.connection);
    // A carry refuses a source that changed since its export, so what can be missed is what is removed after its last look at it.
    let loaded = false;
    let changed = false;
    steps.after = async (path, ref, s) => {
      if (s !== at.s || changed) return;
      if (ref !== pushed && path.startsWith('/internal/restore')) loaded = true;
      else if (loaded && ref === pushed && path === '/internal/load-marker') {
        changed = true;
        await removeAll(at);
      }
    };
    try {
      const res = await api.request(`/tenants/${at.t}/scopes/${at.s}/version`, { method: 'POST', headers: auth, body: JSON.stringify({ versionId: nextVersionId }) });
      expect(res.status, await res.clone().text()).toBe(200);
    } finally {
      delete steps.after;
    }
    expect(changed).toBe(true);
    expect(refOf((await dir.admin.getScopeRecord(staff, at.t, at.s))!)).not.toBe(pushed);
    expect(await holds(TO, at.s, at.connection)).toEqual({ ...before, links: [], entitlements: ['sched'], scopeWide: [], onEntity: [], schedules: 'off' });
  });

  it('a connection key taken back while the route changes is taken off both copies', async () => {
    const at = await install();
    // The revoke reaches the copy the scope leaves, the whole move runs, and only then is the removal recorded:
    // the move's own reconcile read the grant as live.
    let moved = false;
    steps.after = async (path, ref, s) => {
      if (moved || s !== at.s || path !== '/internal/connector-revoke') return;
      moved = true;
      expect(ref).toBe(pushed);
      expect((await adopt(at.node)).status).toBe(200);
      // The dump was taken after this revoke, so put the key back as a dump taken before it would hold it.
      await clientFor(live).connectorGrant({ connectionId: at.connection, scopeId: at.s, permission: KEY, tenantId: at.t });
    };
    try {
      await dir.admin.revokeFromConnection(staff, { connectionId: at.connection, permission: KEY, node: at.node, revokedBy: staff });
    } finally {
      delete steps.after;
    }
    expect(moved).toBe(true);
    expect(await holds(TO, at.s, at.connection)).toMatchObject({ scopeWide: [] });
  });

  // A grant is recorded first and delivered second, and a removal sent to the new copy can land on either side of it.
  for (const when of ['before', 'after'] as const) {
    it(`a connection key given again ${when} its removal reaches the new copy stays given`, async () => {
      const at = await install();
      let given = 0;
      const giveAgain: Step = async (path, ref, s) => {
        if (given > 0 || s !== at.s || ref !== live || path !== '/internal/connector-revoke') return;
        given += 1;
        for (const grant of [{ permission: KEY }, { permission: READ, entity: { entityType: 'doc', entityId: 'd1' } }]) {
          await dir.admin.grantToConnection(staff, { connectionId: at.connection, node: at.node, grantedBy: staff, ...grant } as Parameters<typeof dir.admin.grantToConnection>[1]);
        }
      };
      const take = async () => {
        for (const permission of [KEY, READ]) await dir.admin.revokeFromConnection(staff, { connectionId: at.connection, permission, node: at.node, revokedBy: staff });
      };
      try {
        await moveWith(at.node, async () => {
          await take();
          steps[when === 'before' ? 'before' : 'late'] = giveAgain;
        });
      } finally {
        delete steps.before;
        delete steps.late;
      }
      expect(given).toBe(1);
      expect(await holds(TO, at.s, at.connection)).toMatchObject({ scopeWide: [KEY], onEntity: ['doc:d1'] });
    });
  }

  // The key is given again as its removal is sent, so the removal takes it off and it has to be delivered once more.
  it.each([
    ['stays given when that delivery fails once', async () => { throw new Error('no answer'); }, [KEY]],
    ['is taken off when it is taken back during that delivery', async (at: Installed) => {
      await dir.admin.revokeFromConnection(staff, { connectionId: at.connection, permission: KEY, node: at.node, revokedBy: staff });
    }, []],
  ] as const)('a connection key delivered again %s', async (_name, during, left) => {
    const at = await install();
    const grant = { connectionId: at.connection, permission: KEY, node: at.node };
    let stage: 'removal' | 'giving' | 'delivery' | 'done' = 'removal';
    try {
      await moveWith(at.node, async () => {
        await dir.admin.revokeFromConnection(staff, { ...grant, revokedBy: staff });
        steps.before = async (path, ref, s) => {
          if (s !== at.s || ref !== live) return;
          if (stage === 'removal' && path === '/internal/connector-revoke') {
            stage = 'giving';
            await dir.admin.grantToConnection(staff, { ...grant, grantedBy: staff });
            stage = 'delivery';
          } else if (stage === 'delivery' && path === '/internal/connector-grant') {
            stage = 'done';
            await during(at);
          }
        };
      });
    } finally {
      delete steps.before;
    }
    expect(stage).toBe('done');
    expect(await holds(TO, at.s, at.connection)).toMatchObject({ scopeWide: left });
  });

  it('a connection key given again while a reconcile runs stays given', async () => {
    const at = await install();
    const grant = { connectionId: at.connection, permission: KEY, node: at.node };
    await dir.admin.revokeFromConnection(staff, { ...grant, revokedBy: staff });
    let given = false;
    const revokes = () => sent.filter((r) => r.scopeId === at.s && r.path === '/internal/connector-revoke').length;
    const before = revokes();
    // After the removals were read, and before the copy says what it holds.
    steps.before = async (path, _ref, s) => {
      if (given || s !== at.s || !path.startsWith('/internal/connector-grants')) return;
      given = true;
      await dir.admin.grantToConnection(staff, { ...grant, grantedBy: staff });
    };
    try {
      expect(await reconcile(at.node)).toBe(200);
    } finally {
      delete steps.before;
    }
    expect(given).toBe(true);
    expect(revokes()).toBe(before); // never taken off: the record is read after the copy
    expect(await holds(FROM, at.s, at.connection)).toMatchObject({ scopeWide: [KEY] });
  });

  it('a connection key given again while its removal is sent to the copy the scope moved to stays given', async () => {
    const at = await install();
    let moved = false;
    let given = false;
    steps.after = async (path, ref, s) => {
      if (moved || s !== at.s || path !== '/internal/connector-revoke') return;
      moved = true;
      expect((await adopt(at.node)).status).toBe(200);
      steps.before = async (p, r, on) => {
        if (given || on !== at.s || r !== live || p !== '/internal/connector-revoke') return;
        given = true;
        await dir.admin.grantToConnection(staff, { connectionId: at.connection, node: at.node, grantedBy: staff, permission: KEY } as Parameters<typeof dir.admin.grantToConnection>[1]);
      };
    };
    try {
      await dir.admin.revokeFromConnection(staff, { connectionId: at.connection, permission: KEY, node: at.node, revokedBy: staff });
    } finally {
      delete steps.after;
      delete steps.before;
    }
    expect(given).toBe(true);
    expect(await holds(TO, at.s, at.connection)).toMatchObject({ scopeWide: [KEY] });
  });

  it('sends at most its cap of removals, says that more are owed, and the next one sends the rest', async () => {
    const at = await install();
    await moveWith(at.node);
    const client = clientFor(live);
    // Taken back in the directory alone: both keys are still held by the copy.
    const held = [KEY, READ];
    const admin = { listConnectionGrants: async (_a: unknown, _t: unknown, opts?: { takenBackOn?: ScopeId }) => (opts?.takenBackOn ? held.map((permission) => ({ connectionId: at.connection, permission })) : []) } as unknown as Parameters<typeof resendConnectionRevocations>[0];
    const once = () => resendConnectionRevocations(admin, staff, at.node, client, 1);
    await expect(once()).rejects.toThrow('1 more connection grants taken back');
    expect((await client.connectorGrants(at.node)).length).toBe(1);
    await once();
    expect(await client.connectorGrants(at.node)).toEqual([]);
    expect(CONNECTION_REVOCATIONS_MAX).toBe(100);
  });

  it('a move does not wait for a new copy that does not answer: the scope is left due', async () => {
    const at = await install();
    let answer = () => {};
    const hung = new Promise<void>((done) => { answer = done; });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    steps.before = async (path, ref, s) => { if (s === at.s && ref === live && path === '/internal/reconcile') await hung; };
    waitMs = 300;
    try {
      await moveWith(at.node);
      expect((await dir.admin.getScopeRecord(staff, at.t, at.s))?.provisionedVersionId ?? null).toBeNull();
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('not reconciled within its move'), expect.objectContaining({ scopeId: at.s }));
    } finally {
      waitMs = undefined;
      delete steps.before;
      answer();
      warned.mockRestore();
    }
    expect(MOVED_RECONCILE_MS).toBe(10_000);
  });

  it('the time one request has for its reconciles is not spent by the moves between them', async () => {
    const nodes = await Promise.all([0, 1].map(async () => {
      const s = scopeId.parse(ulid());
      owners.set(s, principalId.parse(ulid()));
      await dir.provisionScope(staff, { tenantId: home, scopeId: s, vertical: slug });
      await dir.admin.activateScope(staff, home, s);
      await dir.admin.bindScopeVersion(staff, home, s, versionId);
      await dir.admin.setScopeServingRef(staff, home, s, null);
      await clientFor(pushed).provisionInstance({ tenantId: home, scopeId: s, owner: owners.get(s)!, slug: `h-${s.toLowerCase()}`, name: 'Home' } as Parameters<VerticalClient['provisionInstance']>[0]);
      return { tenantId: home, scopeId: s };
    }));
    waitMs = 1_500;
    // Scopes, not loads: a new scope runs its first schedules by itself, and one that does so while it moves is copied again.
    const loaded = new Set<string>();
    // The second scope's load alone takes longer than all the time there is for reconciles.
    steps.before = async (path, ref, s) => {
      if (ref !== live || !s || !path.startsWith('/internal/restore') || loaded.has(s)) return;
      loaded.add(s);
      if (loaded.size === 2) await new Promise((go) => setTimeout(go, 1_600));
    };
    try {
      const res = await api.request(`/verticals/${slug}/adopt-serving`, { method: 'POST', headers: auth, body: '{}' });
      expect(res.status, await res.clone().text()).toBe(200);
    } finally {
      waitMs = undefined;
      delete steps.before;
    }
    expect(loaded.size).toBe(2);
    for (const n of nodes) expect((await dir.admin.getScopeRecord(staff, home, n.scopeId))?.provisionedVersionId).toBe(versionId);
  });

  it('a scope suspended while it moves is held in the new copy before that copy\'s own work is armed', async () => {
    const at = await install();
    sent.length = 0;
    await moveWith(at.node, () => dir.admin.suspendScope(staff, at.t, at.s));
    const atNew = sent.filter((r) => r.scopeId === at.s && r.ref === live).map((r) => r.path);
    expect(atNew.indexOf('/internal/lifecycle')).toBeGreaterThan(-1);
    expect(atNew.indexOf('/internal/lifecycle')).toBeLessThan(atNew.indexOf('/internal/reconcile'));
    expect(await cadenceDueHost(TO).lifecycleHeld(at.s)).toBe(true);
    expect(await ranByAlarm(TO, at.s)).toEqual([]);
  });

  it('a scope resumed while it moves runs in the new copy, whatever the copy was read holding', async () => {
    const at = await install();
    await dir.admin.suspendScope(staff, at.t, at.s);
    await moveWith(at.node, () => dir.admin.unsuspendScope(staff, at.t, at.s));
    expect(await rows(TO, at.s, `SELECT 1 FROM _substrat_meta WHERE key = 'scope_lifecycle'`)).toHaveLength(1);
    expect(await cadenceDueHost(TO).lifecycleHeld(at.s)).toBe(false);
    expect(await ranByAlarm(TO, at.s)).toContain('sched/tick');
  });

  it('gives the copy a scope is adopted into, at the version it already runs, its schedules, wake, mode and marks', async () => {
    const at = await install();
    // Work that waits: an event no drain has taken, in the rows the move carries.
    await vi.waitFor(async () => expect((await rows(FROM, at.s, 'SELECT id FROM _substrat_outbox WHERE drained_at IS NULL')).length).toBeGreaterThan(0), { timeout: 10_000, interval: 50 });
    movedAsks().length = 0;
    let armedByLoad: unknown[] = [];
    await moveWith(at.node, async () => {
      armedByLoad = [await stored(TO, at.s, DELIVERY_MODE_KEY), await stored(TO, at.s, DELIVERY_HANDOFF_KEY), await stored(TO, at.s, SCOPE_WAKE_KEY), await stored(TO, at.s, PURGE_ALARM_KEY)];
    });
    // The load brings the rows and none of these.
    expect(armedByLoad).toEqual([undefined, undefined, undefined, undefined]);
    expect(await stored(TO, at.s, PURGE_ALARM_KEY)).toMatchObject({ schedules: true, passDefers: true });
    expect(await stored(TO, at.s, SCOPE_WAKE_KEY)).toMatchObject({ scopeId: at.s });
    // The wake asks when its look is due (events wait minutes): brought forward, it asks once and hears the mode.
    await runInDurableObject(stub(TO, at.s), async (instance, state) => {
      const wake = (await state.storage.get<{ due: Record<string, number> }>(SCOPE_WAKE_KEY))!;
      await state.storage.put(SCOPE_WAKE_KEY, { ...wake, due: Object.fromEntries(Object.keys(wake.due).map((k) => [k, Date.now() - 1])) });
      await (instance as unknown as { runScopeWake(): Promise<void> }).runScopeWake();
    });
    expect(movedAsks().filter((a) => a.scopeId === at.s).length).toBeGreaterThan(0);
    expect(await stored(TO, at.s, DELIVERY_MODE_KEY)).toMatchObject({ mode: 'live' });
    expect(await stored(TO, at.s, DELIVERY_HANDOFF_KEY)).toMatchObject({ scopeId: at.s });
    // Last, since a schedule that runs commits work of its own, which arms a wake.
    expect(await ranByAlarm(TO, at.s)).toContain('sched/tick');
  });

  it('gives the new copy the app\'s own roles, whatever an earlier projection left in the old one', async () => {
    const at = await install();
    // A role projection that never landed: the old copy still holds the key its app took off the role.
    await rows(FROM, at.s, `UPDATE _substrat_roles SET permissions = ? WHERE role_key = 'boss'`, JSON.stringify([KEY, READ, 'due:fire']));
    await moveWith(at.node);
    const [role] = await rows(TO, at.s, `SELECT permissions FROM _substrat_roles WHERE role_key = 'boss'`);
    expect(JSON.parse(String(role!['permissions'])).sort()).toEqual([READ, KEY].sort());
  });

  describe('an app whose reconcile carries less tells staff', () => {
    const told = async (s: ScopeId) => (await dir.admin.listOpsFailures(staff, { order: 'desc', limit: 50 })).filter((f) => f.operation === 'scope.move' && f.scopeId === s);

    it('an app that keeps no owner of record: everything but the identity links and the sealing keys', async () => {
      const at = await install('no-owner-record');
      const before = await holds(FROM, at.s, at.connection);
      await moveWith(at.node, () => removeAll(at));
      expect(await holds(TO, at.s, at.connection)).toEqual({ ...before, entitlements: ['sched'], scopeWide: [], onEntity: [], schedules: 'off' });
      expect(await told(at.s)).toMatchObject([{ stage: 'reconcile', status: 409, tenantId: null, message: expect.stringContaining('not the identity links or the connection sealing keys') }]);
    });

    it('an app whose record names no owner yet: the connection keys and the switches alone', async () => {
      const at = await install('unclaimed-seat');
      const before = await holds(FROM, at.s, at.connection);
      await moveWith(at.node, () => removeAll(at));
      expect(await holds(TO, at.s, at.connection)).toEqual({ ...before, scopeWide: [], onEntity: [], schedules: 'off' });
      expect(await told(at.s)).toMatchObject([{ stage: 'reconcile', status: 409, tenantId: null, message: expect.stringContaining('refused the reconcile') }]);
      expect((await dir.admin.getScopeRecord(staff, at.t, at.s))?.provisionedVersionId ?? null).toBeNull();
    });

    it('and an app that carries everything tells nothing', async () => {
      const at = await install();
      await moveWith(at.node, () => removeAll(at));
      expect(await told(at.s)).toEqual([]);
    });
  });
});
