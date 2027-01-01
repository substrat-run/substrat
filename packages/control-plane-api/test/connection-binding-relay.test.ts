import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { runPlatformSweep, ulid, webCryptoSecretBox, type ConnectionBinder, type ConnectorSweeper, type ScopeHost } from '@substrat-run/kernel';
import {
  connectionId,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  verticalConnectorBinding,
  verticalConnectorBindingKey,
  type Connection,
  type ConnectionId,
  type ScopeId,
} from '@substrat-run/contracts';
import { bindPlanimaScope, listPlanimaBindings, unbindPlanimaScope } from '@substrat-run/connector-planima';
import { bindFortnoxScope, listFortnoxBindings, unbindFortnoxScope } from '@substrat-run/connector-fortnox';
import {
  ConnectionRelayError,
  bindingChangeRefusal,
  connectionBindingOptions,
  relayConnectionBind,
  relayConnectionBindings,
  relayConnectionEntityBind,
  relayConnectionCheckout,
  relayConnectionRevoke,
  relayConnectionSync,
  relayConnectionUnbind,
  relayConnectionUpsert,
  verticalConnectorInspector,
  type ConnectionBindingRelayOptions,
  type ConnectionSyncRelayOptions,
  type PaymentCheckout,
  type ScopeSync,
  type ScopeSyncResult,
  type VerticalConnectorDeps,
} from '../src/index.js';
import { connectionBindingDoor } from '../src/first-party-connections.js';
import { heldVersion } from './held-manifest.js';

/**
 * #2732: a vertical whose spaces each connect one folder of a file source. Each space (a scope)
 * makes its own connection through the upsert relay, binds it to itself with its own options
 * through the on-request landing its running version declares, and unbinds it again. Two scopes of
 * one vertical in one tenant; Planima's own binder stands in for the file source's, built the way
 * the control plane's `connectionBindersFor` builds it.
 */
describe('a scope binds its own connection through the relay (#2732)', () => {
  const SLUG = 'acme-drive';
  const LAND = permissionKey.parse('plan:record');
  const INGEST = permissionKey.parse('plan:ingest');
  const relayActor = platformActorId.parse(ulid());
  const person = principalId.parse(ulid());

  let dir: string;
  let host: SqliteScopeHost;
  let t: ReturnType<typeof tenantId.parse>;
  let a: ScopeId;
  let b: ScopeId;

  const binder: ConnectionBinder = {
    list: (h, row) => listPlanimaBindings(connectionBindingDoor(h, row.id).state),
    bind: (h, row, target) => bindPlanimaScope(connectionBindingDoor(h, row.id), target as Parameters<typeof bindPlanimaScope>[1]),
    bindBeforeGrant: (h, row, target) => bindPlanimaScope(connectionBindingDoor(h, row.id), { ...(target as Parameters<typeof bindPlanimaScope>[1]), grantPreflighted: true }),
    options: (raw, current) => {
      const schema = connectionBindingOptions('planima');
      return schema.parse({ ...(current ? schema.strip().parse(current) : {}), ...(raw ?? {}) });
    },
    unbind: (h, row, s) => unbindPlanimaScope(connectionBindingDoor(h, row.id).state, s),
  };
  const landings = (proven = true, with_: ConnectionBinder = binder): ConnectionBindingRelayOptions => ({
    proven,
    landings: { read: (slug, versionId) => host.versionConnectionLandings(slug, versionId), binders: { planima: with_ } },
  });
  /** The bindings read's options: Planima's stored bindings, as its inspector lists them. */
  const statusOf = (proven = true) => ({ proven, bindings: (h: ScopeHost, row: Connection) => listPlanimaBindings(connectionBindingDoor(h, row.id).state) });
  const statusOfA = () => relayConnectionBindings(host, relayActor, { tenantId: t, scopeId: a }, statusOf()).then((r) => r.bindings);

  /** A version of the vertical declaring the landing in `mode`, holding `key`, and every scope given it. */
  const runs = async (mode: 'on-request' | 'every-install', key = LAND, options?: Record<string, unknown>, provider = 'planima') => {
    const id = ulid();
    await host.admin.publishVersion(relayActor, await heldVersion({
      id, verticalSlug: SLUG, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      manifestJson: JSON.stringify({
        registry: {
          permissions: [LAND, INGEST].map((k) => ({ key: k, description: 'land a plan', declaredBy: ['@acme/drive'] })),
          roles: [],
          entityGrants: [],
          connections: [{ provider, operation: 'drive/land', permission: key, ...(mode === 'on-request' ? { bind: mode } : {}), ...(options ? { options } : {}), declaredBy: ['@acme/drive'] }],
        },
      }),
    }));
    await host.admin.admitVersion(relayActor, id);
    for (const s of [a, b]) await host.admin.bindScopeVersion(relayActor, t, s, id);
  };

  /** A scope's own connection, as the upsert relay makes one. */
  const own = async (s: ScopeId, provider = 'planima'): Promise<ConnectionId> => {
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(relayActor, { id, tenantId: t, vertical: SLUG, provider, label: 'own', secret: { token: `tok-${s}` }, ownerScopeId: s });
    return id;
  };
  const bindBody = (s: ScopeId, conn: ConnectionId, options: Record<string, unknown> = { horizonYears: 10 }) => ({ tenantId: t, scopeId: s, connectionId: conn, options, boundBy: person });
  const holds = async (s: ScopeId, conn: ConnectionId) => (await host.connectionGrantsInScope(t, s)).some((g) => g.connectionId === conn && g.permission === LAND);
  const refusal = (p: Promise<unknown>) => p.then(() => 200, (e: unknown) => (e instanceof ConnectionRelayError ? e.status : e));

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connection-binding-relay-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    t = tenantId.parse(ulid());
    a = scopeId.parse(ulid());
    b = scopeId.parse(ulid());
    await host.admin.createTenant(relayActor, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(relayActor, { slug: SLUG, name: 'Acme Drive', source: 'builtin' });
    for (const s of [a, b]) {
      await host.provisionScope(relayActor, { tenantId: t, scopeId: s, vertical: SLUG });
      await host.admin.activateScope(relayActor, t, s);
    }
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("binds a scope's own connection to that scope alone, with its options, and audits who asked", async () => {
    await runs('on-request');
    const conn = await own(a);

    const bound = await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());

    expect(bound).toMatchObject({ connectionId: conn, scopeId: a, options: expect.objectContaining({ horizonYears: 10 }) });
    expect(await holds(a, conn)).toBe(true);
    expect(await holds(b, conn)).toBe(false);
    expect((await listPlanimaBindings(connectionBindingDoor(host, conn).state)).map((x) => [x.scopeId, x.operation, x.permission])).toEqual([[a, 'drive/land', LAND]]);
    // Not swept yet: the status read lists it with neither time.
    expect(await statusOfA()).toEqual([expect.objectContaining({ connectionId: conn, boundAt: bound.boundAt, lastSyncedAt: null, lastError: null })]);
    const row = (await host.admin.auditLog(relayActor, { tenantId: t })).find((e) => e.action === 'bindConnectionScope');
    expect(row?.after).toMatchObject({ connectionId: conn, requestedBy: person, phase: 'applied' });
  });

  it("refuses an unproven caller, another scope's or the tenant's connection, a landing that is not on request, and options the connector refuses", async () => {
    await runs('on-request');
    const ofA = await own(a);
    const tenants = connectionId.parse(ulid());
    await host.admin.createConnection(relayActor, { id: tenants, tenantId: t, vertical: SLUG, provider: 'planima', label: 'tenant', secret: { token: 'tok' } });

    expect(await refusal(relayConnectionBind(host, relayActor, bindBody(a, ofA), landings(false)))).toBe(403);
    expect(await refusal(relayConnectionBind(host, relayActor, bindBody(b, ofA), landings()))).toBe(404);
    expect(await refusal(relayConnectionBind(host, relayActor, bindBody(a, tenants), landings()))).toBe(404);
    expect(await refusal(relayConnectionBind(host, relayActor, bindBody(a, ofA, { horizonYears: 'fifty' }), landings()))).toBe(422);
    await runs('every-install');
    expect(await refusal(relayConnectionBind(host, relayActor, bindBody(a, ofA), landings()))).toBe(409);
    // Nothing above granted or bound anything.
    expect(await holds(a, ofA)).toBe(false);
    expect(await listPlanimaBindings(connectionBindingDoor(host, ofA).state)).toEqual([]);
  });

  it("takes back the key it granted when the connector's own bind refuses, as a vertical-defined connector does", async () => {
    await runs('on-request');
    const conn = await own(a);
    // The vertical-defined binder's shape: no staged bind, options merged, validated inside `bind`.
    const refusing: ConnectionBinder = {
      list: binder.list,
      options: (raw, current) => ({ ...current, ...raw }),
      bind: async () => {
        throw new Error('no such folder');
      },
      unbind: binder.unbind!,
    };

    expect(await refusal(relayConnectionBind(host, relayActor, bindBody(a, conn), landings(true, refusing)))).toBe(422);
    expect(await holds(a, conn)).toBe(false);
  });

  it('keeps the standing grants the connection was made with across an unbind and a rebind', async () => {
    await runs('on-request');
    const { connectionId: conn } = await relayConnectionUpsert(
      host,
      relayActor,
      { tenantId: t, scopeId: a, provider: 'planima', secret: { token: 'a' }, grants: [INGEST], createdBy: person, owner: 'scope' },
      { scopeOwned: { proven: true, scopeOwnable: () => true, readLandings: (slug, versionId) => host.versionConnectionLandings(slug, versionId) } },
    );
    const keys = async () => (await host.connectionGrantsInScope(t, a)).filter((g) => g.connectionId === conn).map((g) => g.permission).sort();
    const id = connectionId.parse(conn);

    await relayConnectionBind(host, relayActor, bindBody(a, id), landings());
    await relayConnectionUnbind(host, relayActor, { tenantId: t, scopeId: a, connectionId: id, unboundBy: person }, landings());
    expect(await keys()).toEqual([INGEST]);
    await relayConnectionBind(host, relayActor, bindBody(a, id), landings());
    expect(await keys()).toEqual([INGEST, LAND].sort());
  });

  it('a refused bind takes back a key a refused bind before it left, once taking it back works again, fresh or on a rebind', async () => {
    await runs('on-request');
    // The vertical-defined binder's shape: no staged bind, options merged, validated inside `bind`.
    const refusing: ConnectionBinder = {
      list: binder.list,
      options: (raw, current) => ({ ...current, ...raw }),
      bind: async () => {
        throw new Error('no such folder');
      },
      unbind: binder.unbind!,
    };
    // The host as the relay sees it, with its `failAt`-th revoke failing.
    let revokes = 0;
    let failAt = 1;
    const flaky = new Proxy(host, {
      get(target, prop) {
        if (prop === 'admin') {
          return new Proxy(target.admin, {
            get(admin, key) {
              const v = Reflect.get(admin, key);
              if (key === 'revokeFromConnection') {
                return async (...args: Parameters<typeof target.admin.revokeFromConnection>) => {
                  revokes += 1;
                  if (revokes === failAt) throw new Error('the scope did not answer');
                  return target.admin.revokeFromConnection(...args);
                };
              }
              return typeof v === 'function' ? v.bind(admin) : v;
            },
          });
        }
        const v = Reflect.get(target, prop);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const holdsKey = async (conn: ConnectionId, key: string) =>
      (await host.connectionGrantsInScope(t, a)).some((g) => g.connectionId === conn && g.permission === key);
    const bindRefused = (conn: ConnectionId) => relayConnectionBind(flaky, relayActor, bindBody(a, conn), landings(true, refusing));

    // A fresh bind: its cleanup revoke (the first) fails, and the retry clears the key.
    const fresh = await own(a);
    expect(await bindRefused(fresh).catch((e: unknown) => e)).toMatchObject({ status: 503, message: expect.stringContaining('no such folder') });
    expect(await holdsKey(fresh, LAND)).toBe(true);
    expect(await refusal(bindRefused(fresh))).toBe(422);
    expect(await holdsKey(fresh, LAND)).toBe(false);

    // A rebind under a changed key: bound under LAND, then the version lands with INGEST. The old key
    // goes first; the cleanup revoke of the new one (the second revoke) fails; the retry clears it,
    // although the scope's binding still records the old key.
    await relayConnectionBind(host, relayActor, bindBody(a, fresh), landings());
    await runs('on-request', INGEST);
    revokes = 0;
    failAt = 2;
    expect(await bindRefused(fresh).catch((e: unknown) => e)).toMatchObject({ status: 503, message: expect.stringContaining('no such folder') });
    expect(await holdsKey(fresh, INGEST)).toBe(true);
    expect(await refusal(bindRefused(fresh))).toBe(422);
    expect([await holdsKey(fresh, INGEST), await holdsKey(fresh, LAND)]).toEqual([false, false]);
  });

  it("keeps a declared option the binding holds through a rebind that omits it, even with a binder that does not merge what it holds", async () => {
    await runs('on-request', LAND, { horizonYears: 5 });
    const conn = await own(a);
    const declarationOnly: ConnectionBinder = { ...binder, options: (raw) => connectionBindingOptions('planima').parse(raw ?? {}) };
    await relayConnectionBind(host, relayActor, bindBody(a, conn, { horizonYears: 8 }), landings(true, declarationOnly));

    await relayConnectionBind(host, relayActor, bindBody(a, conn, {}), landings(true, declarationOnly));

    expect((await listPlanimaBindings(connectionBindingDoor(host, conn).state))[0]).toMatchObject({ horizonYears: 8 });
  });

  it('rebinds a Fortnox invoice landing the declaration names, keeping its kind and the scope\'s own first pass', async () => {
    // The control plane's Fortnox binder: a missing kind means `ledger`, and a change of kind is refused.
    const fortnox: ConnectionBinder = {
      list: (h, row) => listFortnoxBindings(connectionBindingDoor(h, row.id).state),
      bind: (h, row, target) => bindFortnoxScope(connectionBindingDoor(h, row.id), { ...(target as Parameters<typeof bindFortnoxScope>[1]), connectionId: row.id }),
      bindBeforeGrant: (h, row, target) => bindFortnoxScope(connectionBindingDoor(h, row.id), { ...(target as Parameters<typeof bindFortnoxScope>[1]), connectionId: row.id, grantPreflighted: true }),
      options: (raw, current) => {
        const parsed = connectionBindingOptions('fortnox').parse(raw ?? {}) as { kind?: string; firstPass?: 'all' | number };
        const refusal = bindingChangeRefusal('fortnox', current as { kind?: string } | undefined, parsed);
        if (refusal) throw new Error(refusal);
        return { kind: parsed.kind, firstPass: parsed.firstPass ?? (current as { firstPass?: 'all' | number } | undefined)?.firstPass };
      },
      unbind: (h, row, s) => unbindFortnoxScope(connectionBindingDoor(h, row.id).state, s),
    };
    const relay: ConnectionBindingRelayOptions = {
      proven: true,
      landings: { read: (slug, versionId) => host.versionConnectionLandings(slug, versionId), binders: { fortnox } },
    };
    await runs('on-request', LAND, { kind: 'supplier-invoice' }, 'fortnox');
    const conn = await own(a, 'fortnox');
    await relayConnectionBind(host, relayActor, bindBody(a, conn, { firstPass: 'all' }), relay);

    await relayConnectionBind(host, relayActor, bindBody(a, conn, {}), relay);

    expect(await listFortnoxBindings(connectionBindingDoor(host, conn).state)).toEqual([expect.objectContaining({ kind: 'supplier-invoice', firstPass: 'all' })]);
  });

  // #4857: an entity in the scope-wide bind's body is refused, never dropped. A control plane from
  // before the entity strips what it does not know and binds on the whole scope, so a narrowed bind
  // has a route of its own (`relayConnectionEntityBind`), which such a control plane answers 404.
  it('refuses a scope-wide bind that names an entity, and grants nothing (#4857)', async () => {
    await runs('on-request');
    const conn = await own(a);
    const refused = await relayConnectionBind(host, relayActor, { ...bindBody(a, conn), entity: { entityType: 'folder', entityId: 'inbox' } }, landings())
      .then(() => null, (e: unknown) => e as ConnectionRelayError);
    expect(refused).toBeInstanceOf(ConnectionRelayError);
    expect(refused!.status).toBe(400);
    expect(refused!.message).toContain('/internal/connections/bind-entity');
    expect(await holds(a, conn)).toBe(false);
  });

  it('grants the landing key on the one entity the entity bind names, and a scope-wide rebind moves it to the scope (#4857)', async () => {
    await runs('on-request');
    const conn = await own(a);
    const folder = { entityType: 'folder', entityId: 'inbox' };
    const targets = async () =>
      (await host.connectionGrantsInScope(t, a)).filter((g) => g.connectionId === conn).map((g) => [g.permission, g.entity ?? 'scope']);

    await relayConnectionEntityBind(host, relayActor, { ...bindBody(a, conn), entity: folder }, landings());
    expect(await targets()).toEqual([[LAND, folder]]);

    await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());
    expect(await targets()).toEqual([[LAND, 'scope']]);
  });

  it("takes the previous key back on a rebind under a landing whose key changed, so an unbind then leaves nothing", async () => {
    await runs('on-request');
    const conn = await own(a);
    await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());
    await runs('on-request', INGEST);

    await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());

    const keys = async () => (await host.connectionGrantsInScope(t, a)).filter((g) => g.connectionId === conn).map((g) => g.permission);
    expect(await keys()).toEqual([INGEST]);
    expect((await listPlanimaBindings(connectionBindingDoor(host, conn).state)).map((x) => x.permission)).toEqual([INGEST]);
    await relayConnectionUnbind(host, relayActor, { tenantId: t, scopeId: a, connectionId: conn, unboundBy: person }, landings());
    expect(await keys()).toEqual([]);
  });

  it('unbinds what the scope holds after its version changed the landing, its key and its mode', async () => {
    await runs('on-request');
    const conn = await own(a);
    await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());
    await runs('every-install', INGEST);

    await relayConnectionUnbind(host, relayActor, { tenantId: t, scopeId: a, connectionId: conn, unboundBy: person }, landings());

    expect(await holds(a, conn)).toBe(false);
    expect(await listPlanimaBindings(connectionBindingDoor(host, conn).state)).toEqual([]);
  });

  it('unbinds: the binding and the key go, a second unbind is the same answer, and who asked is on the revoke', async () => {
    await runs('on-request');
    const conn = await own(a);
    await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());
    const unbind = () => relayConnectionUnbind(host, relayActor, { tenantId: t, scopeId: a, connectionId: conn, unboundBy: person }, landings());

    expect(await unbind()).toEqual({ connectionId: conn, scopeId: a, unbound: true });
    expect(await unbind()).toEqual({ connectionId: conn, scopeId: a, unbound: true });
    expect(await holds(a, conn)).toBe(false);
    expect(await listPlanimaBindings(connectionBindingDoor(host, conn).state)).toEqual([]);
    expect(await statusOfA()).toEqual([]);
    // The connection itself stays the scope's, and binding again resumes, with a status of its own:
    // a failure before the rebind is not this binding's.
    const rebound = await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());
    expect(await holds(a, conn)).toBe(true);
    await host.admin.recordSweepRun({
      kind: 'connector', unit: conn, outcome: 'failed', tenantId: t, connectionId: conn, error: 'before the rebind',
      at: new Date(Date.parse(rebound.boundAt) - 60_000).toISOString(),
    });
    expect(await statusOfA()).toEqual([expect.objectContaining({ connectionId: conn, lastSyncedAt: null, lastError: null })]);
    const revokes = (await host.admin.auditLog(relayActor, { tenantId: t })).filter((e) => e.action === 'revokeFromConnection');
    expect(revokes.map((e) => e.before)).toEqual([expect.objectContaining({ connectionId: conn, revokedBy: person })]);
  });

  it("reads its own binding back with its sweep status in the platform's words, and nothing of another scope's or the tenant's", async () => {
    await runs('on-request');
    const conn = await own(a);
    await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());
    // Bound to a as well, by the tenant's connection and b's own; neither is a's to read.
    const tenants = connectionId.parse(ulid());
    await host.admin.createConnection(relayActor, { id: tenants, tenantId: t, vertical: SLUG, provider: 'planima', label: 'tenant', secret: { token: 'tok' } });
    await host.admin.grantToConnection(relayActor, { connectionId: tenants, permission: LAND, node: { tenantId: t, scopeId: a }, grantedBy: relayActor });
    await bindPlanimaScope(connectionBindingDoor(host, tenants), { tenantId: t, scopeId: a, vertical: SLUG, operation: 'drive/land', permission: LAND });
    await relayConnectionBind(host, relayActor, bindBody(b, await own(b)), landings());

    // One pass the provider fails with its own words, then one that syncs and moves the cursor.
    const RAW = 'provider says: folder /private/payroll is locked';
    const pass = (sweeper: ConnectorSweeper) => {
      const recorded: Promise<unknown>[] = [];
      return runPlatformSweep(host, {
        actor: relayActor,
        fetch,
        sweepers: { planima: sweeper },
        drainRetries: false,
        recordSweepRun: (e) => void recorded.push(host.admin.recordSweepRun(e)),
        recordFailure: () => {},
        connectionLandings: { read: (slug, versionId) => host.versionConnectionLandings(slug, versionId), binders: { planima: binder } },
      }).then(() => Promise.all(recorded));
    };
    await pass(async () => {
      throw new Error(RAW);
    });
    await pass(async (h, id) => {
      for (const x of await listPlanimaBindings(connectionBindingDoor(h, id).state)) {
        await h.admin.putConnectorState(id, `planima:binding:${x.scopeId}`, { ...x, lastSync: { syncedAt: x.boundAt, contentHash: 'h', facilities: 1, actions: 1 } });
      }
      return { found: 1, failed: [] };
    });

    const bindings = await statusOfA();
    expect(bindings).toEqual([{
      connectionId: conn,
      provider: 'planima',
      status: 'active',
      options: { organizationId: null, currency: 'SEK', window: null, horizonYears: 10 },
      boundAt: expect.any(String),
      lastSyncedAt: expect.any(String),
      lastError: { at: expect.any(String), message: expect.stringContaining('the sweep did not complete (reference ') },
    }]);
    expect(JSON.stringify(bindings)).not.toContain('payroll');
    expect(await refusal(relayConnectionBindings(host, relayActor, { tenantId: t, scopeId: a }, statusOf(false)))).toBe(403);
  });

  /**
   * #4828 point 6: a scope reads its own live connections, bound or not, so a credential an earlier
   * disconnect left can be found and revoked from the app. Five fields, never the secret.
   */
  describe("a scope reads its own connections (#4828)", () => {
    const ownOf = (s: ScopeId, opts = statusOf()) =>
      relayConnectionBindings(host, relayActor, { tenantId: t, scopeId: s, connections: true }, opts).then((r) => r.connections);

    it('lists its own live connections, bound and unbound, with five fields and nothing of the secret', async () => {
      await runs('on-request');
      const bound = await own(a);
      await relayConnectionBind(host, relayActor, bindBody(a, bound), landings());
      const unbound = await own(a, 'acme.files');

      const listed = await ownOf(a);
      expect([...(listed ?? [])].sort((x, y) => x.connectionId.localeCompare(y.connectionId))).toEqual(
        [
          { connectionId: bound, provider: 'planima', label: 'own', createdAt: expect.any(String), bound: true },
          { connectionId: unbound, provider: 'acme.files', label: 'own', createdAt: expect.any(String), bound: false },
        ].sort((x, y) => x.connectionId.localeCompare(y.connectionId)),
      );
      expect(JSON.stringify(listed)).not.toContain(`tok-${a}`);
      // Not asked for, not answered: a client parsing the answer strictly is not handed the field.
      expect(await relayConnectionBindings(host, relayActor, { tenantId: t, scopeId: a }, statusOf())).not.toHaveProperty('connections');
    });

    it("leaves out another scope's, the tenant's (even bound here), another tenant's and a revoked one, and refuses an unproven caller, a preview and a malformed ask", async () => {
      await runs('on-request');
      const gone = await own(a);
      await host.admin.revokeConnection(relayActor, gone);
      const mine = await own(a);
      await own(b);
      const tenants = connectionId.parse(ulid());
      await host.admin.createConnection(relayActor, { id: tenants, tenantId: t, vertical: SLUG, provider: 'planima', label: 'tenant', secret: { token: 'tok' } });
      await host.admin.grantToConnection(relayActor, { connectionId: tenants, permission: LAND, node: { tenantId: t, scopeId: a }, grantedBy: relayActor });
      await bindPlanimaScope(connectionBindingDoor(host, tenants), { tenantId: t, scopeId: a, vertical: SLUG, operation: 'drive/land', permission: LAND });
      // Another tenant's connection, of the same vertical, naming this scope as its owner.
      const other = tenantId.parse(ulid());
      await host.admin.createTenant(relayActor, { id: other, slug: 'other', name: 'Other' });
      await host.admin.createConnection(relayActor, { id: connectionId.parse(ulid()), tenantId: other, vertical: SLUG, provider: 'planima', label: 'other', secret: { token: 'tok' }, ownerScopeId: a });

      expect((await ownOf(a))?.map((c) => c.connectionId)).toEqual([mine]);
      // Even asked with health, which lists the tenant's binding, the connections stay the scope's own.
      const both = await relayConnectionBindings(host, relayActor, { tenantId: t, scopeId: a, health: true, connections: true }, statusOf());
      expect(both.connections?.map((c) => c.connectionId)).toEqual([mine]);

      const asPreview = new Proxy(host, {
        get(target, prop) {
          if (prop === 'admin') {
            return new Proxy(target.admin, {
              get(admin, key) {
                if (key === 'getScopeRecord') {
                  return async (...args: Parameters<typeof host.admin.getScopeRecord>) => {
                    const record = await admin.getScopeRecord(...args);
                    return record && { ...record, kind: 'preview' };
                  };
                }
                const v = Reflect.get(admin, key);
                return typeof v === 'function' ? v.bind(admin) : v;
              },
            });
          }
          const v = Reflect.get(target, prop);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
      const ask = { tenantId: t, scopeId: a, connections: true };
      expect(await refusal(relayConnectionBindings(host, relayActor, ask, statusOf(false)))).toBe(403);
      expect(await refusal(relayConnectionBindings(asPreview, relayActor, ask, statusOf()))).toBe(403);
      expect(await refusal(relayConnectionBindings(host, relayActor, { ...ask, connections: false }, statusOf()))).toBe(400);
      // A scope of another tenant named with this tenant's id reads nothing of this one.
      expect(await refusal(relayConnectionBindings(host, relayActor, { tenantId: other, scopeId: a, connections: true }, statusOf()))).toBe(404);
    });
  });

  it("lists a vertical connector's binding with the options its own bind stored, through the inspector the control plane reads", async () => {
    // The only kind a scope owns in production: a vertical-defined provider, bound by its connector.
    const conn = connectionId.parse(ulid());
    await host.admin.createConnection(relayActor, { id: conn, tenantId: t, vertical: SLUG, provider: 'acme.files', label: 'own', secret: { token: 't' }, ownerScopeId: a });
    const stored = { scopeId: a, operation: 'drive/land', permission: LAND, options: { folder: 'f-1', folderId: 'id-1' }, declared: { folder: 'f-1' }, boundAt: new Date().toISOString() };
    await host.admin.putConnectorState(conn, verticalConnectorBindingKey(a), verticalConnectorBinding.parse(stored));
    const unused = () => {
      throw new Error('a bindings read calls no connector');
    };
    const deps: VerticalConnectorDeps = { host, actor: relayActor, resolve: unused, call: unused, now: () => new Date().toISOString() };

    const { bindings } = await relayConnectionBindings(host, relayActor, { tenantId: t, scopeId: a }, {
      proven: true,
      bindings: (h, row) => verticalConnectorInspector(deps, row.provider, { tenantId: row.tenantId, vertical: row.vertical, scopeId: null }).bindings(h, row),
    });

    expect(bindings).toEqual([expect.objectContaining({ connectionId: conn, provider: 'acme.files', options: { folder: 'f-1', folderId: 'id-1' }, boundAt: stored.boundAt })]);
  });

  describe('sync now (#2672)', () => {
    /** The tenant's connection and a's own, both bound to a; b's own bound to b. */
    const boundWorld = async () => {
      await runs('on-request');
      const tenants = connectionId.parse(ulid());
      await host.admin.createConnection(relayActor, { id: tenants, tenantId: t, vertical: SLUG, provider: 'planima', label: 'tenant', secret: { token: 'tok' } });
      await host.admin.grantToConnection(relayActor, { connectionId: tenants, permission: LAND, node: { tenantId: t, scopeId: a }, grantedBy: relayActor });
      await bindPlanimaScope(connectionBindingDoor(host, tenants), { tenantId: t, scopeId: a, vertical: SLUG, operation: 'drive/land', permission: LAND });
      const ofA = await own(a);
      await relayConnectionBind(host, relayActor, bindBody(a, ofA), landings());
      await relayConnectionBind(host, relayActor, bindBody(b, await own(b)), landings());
      return { tenants, ofA };
    };
    const polled: [ConnectionId, ScopeId][] = [];
    const syncing = (sync: ScopeSync, proven = true): ConnectionSyncRelayOptions => ({
      ...landings(proven),
      syncScope: (provider) => (provider === 'planima' || provider === 'fortnox' ? sync : undefined),
    });
    const recording = (outcome: ScopeSyncResult): ScopeSync => async (_h, row, s) => {
      polled.push([row.id, s]);
      return outcome;
    };
    const syncA = (options: ConnectionSyncRelayOptions, provider = 'planima') => relayConnectionSync(host, relayActor, { tenantId: t, scopeId: a, provider }, options);
    beforeEach(() => {
      polled.length = 0;
    });

    it("polls every binding of the scope, the tenant's and its own, records each, and refuses a second ask inside a minute", async () => {
      const { tenants, ofA } = await boundWorld();
      const options = syncing(recording({ outcome: 'landed', pending: true, errors: [] }));
      // Just now on the shared connection: the platform's pass and another scope's poll. Neither is a's.
      await host.admin.recordSweepRun({ kind: 'connector', unit: tenants, outcome: 'ok', tenantId: t, connectionId: tenants });
      await host.admin.recordSweepRun({ kind: 'connector', unit: tenants, outcome: 'ok', tenantId: t, scopeId: b, connectionId: tenants });

      const { bindings } = await syncA(options);

      expect(polled.map(([c, s]) => [c, s]).sort()).toEqual([[tenants, a], [ofA, a]].sort());
      expect(bindings.map((x) => [x.connectionId, x.outcome, x.pending]).sort()).toEqual([[tenants, 'landed', true], [ofA, 'landed', true]].sort());
      const rows = await host.admin.listSweepRuns(relayActor, { kind: 'connector', scopeId: a });
      expect(rows.map((r) => [r.unit, r.outcome, r.operation]).sort()).toEqual([[tenants, 'ok', 'sync.connector:planima'], [ofA, 'ok', 'sync.connector:planima']].sort());
      // The scope's own binding reads the poll as its last sync.
      expect((await statusOfA()).find((x) => x.connectionId === ofA)?.lastSyncedAt).toBe(bindings.find((x) => x.connectionId === ofA)?.at);

      expect(await refusal(syncA(options))).toBe(429);
      expect(polled).toHaveLength(2);
    });

    it("answers a failed poll with the connector's own cause and a reference, and files the provider's words on staff's row alone (#3235: the scope's row in the platform's words)", async () => {
      const { ofA } = await boundWorld();
      const RAW = 'provider says: company 0000000000 is locked';
      const SAID = 'supplier invoice 1 has a value this connector cannot read in Credit';

      const { bindings } = await syncA(syncing(recording({ outcome: 'failed', pending: false, errors: [RAW], said: [SAID] })));

      expect(bindings).toEqual(expect.arrayContaining([expect.objectContaining({ connectionId: ofA, outcome: 'failed', error: expect.stringMatching(new RegExp(`^the binding did not land: ${SAID} \\(reference \\w+\\)$`)) })]));
      expect(JSON.stringify(bindings)).not.toContain('0000000000');
      const failed = bindings.find((x) => x.connectionId === ofA)!;
      const reference = /reference (\w+)/.exec(failed.error!)![1];
      const rows = await host.admin.listOpsFailures(relayActor, { reference });
      // #3235: a pair. The scope's tenant row says what the answer said, with the scope, so the
      // app's Failures view and fleet health count it; the provider's words are staff's row alone.
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ tenantId: null, message: expect.stringContaining(RAW) }),
          expect.objectContaining({ scopeId: a, message: failed.error }),
        ]),
      );
      expect(rows).toHaveLength(2);
      const tenantRow = rows.find((r) => r.tenantId !== null)!;
      expect(tenantRow.message).not.toContain('0000000000');
      // The tenant-readable sweep row says exactly what the answer did.
      const [row] = await host.admin.listSweepRuns(relayActor, { kind: 'connector', unit: ofA, scopeId: a, limit: 1 });
      expect([row?.outcome, row?.error]).toEqual(['failed', failed.error]);
    });

    it('answers a poll that waits for a person with what to do, tells it on the connection, and files no failure', async () => {
      const { ofA } = await boundWorld();
      const { bindings } = await syncA(syncing(recording({ outcome: 'failed', pending: false, errors: ['PLANTED provider words'], waitsForPerson: 'approval-needed' })));

      const said = bindings.find((x) => x.connectionId === ofA)!;
      expect(said).toMatchObject({ outcome: 'failed', error: expect.stringMatching(/^waits for a person to approve the access at the provider, since /) });
      const stored = (await host.admin.listConnections(relayActor, { tenantId: t, ownerScopeId: a })).find((c) => c.id === ofA)!;
      expect(stored).toMatchObject({ status: 'error', lastError: said.error });
      const [run] = await host.admin.listSweepRuns(relayActor, { kind: 'connector', unit: ofA, scopeId: a, limit: 1 });
      expect([run?.outcome, run?.error]).toEqual(['skipped', said.error]);
      expect(await host.admin.listOpsFailures(relayActor, {})).toEqual([]);
    });

    it('polls only the binding a connection id names, on its own minute, and refuses alike one the scope cannot poll (#4856)', async () => {
      const { tenants, ofA } = await boundWorld();
      const options = syncing(recording({ outcome: 'unchanged', pending: false, errors: [] }));
      const syncOne = (connection: string, provider = 'planima') =>
        relayConnectionSync(host, relayActor, { tenantId: t, scopeId: a, provider, connectionId: connection }, options);
      // The tenant's binding on a was polled just now, which refuses a poll of the provider as a whole.
      await host.admin.recordSweepRun({ kind: 'connector', unit: tenants, outcome: 'ok', tenantId: t, scopeId: a, connectionId: tenants });
      expect(await refusal(syncA(options))).toBe(429);

      const { bindings } = await syncOne(ofA);

      expect(polled).toEqual([[ofA, a]]);
      expect(bindings.map((x) => [x.connectionId, x.outcome])).toEqual([[ofA, 'unchanged']]);
      expect(await refusal(syncOne(ofA))).toBe(429);
      expect(await refusal(syncOne(tenants))).toBe(429);

      // Unknown, revoked, unbound, another scope's, or of another provider: one answer, and nothing polled.
      const account = async (s: ScopeId) => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(relayActor, { id, tenantId: t, vertical: SLUG, provider: 'planima', label: 'own', externalAccountRef: `account-${id}`, secret: { token: 'tok' }, ownerScopeId: s });
        return id;
      };
      const unbound = await account(a);
      const revoked = await account(a);
      await relayConnectionBind(host, relayActor, bindBody(a, revoked), landings());
      await host.admin.revokeConnection(relayActor, revoked);
      const [ofB] = (await host.admin.listConnections(relayActor, { tenantId: t, ownerScopeId: b })).map((c) => c.id);
      const answers = await Promise.all(
        [syncOne(ulid()), syncOne(unbound), syncOne(revoked), syncOne(ofB!), syncOne(ofA, 'fortnox')].map((p) =>
          p.then(() => null, (e: unknown) => (e instanceof ConnectionRelayError ? [e.status, e.message] : e)),
        ),
      );
      expect(new Set(answers.map((x) => JSON.stringify(x)))).toEqual(new Set([JSON.stringify([404, 'unknown connection'])]));
      expect(polled).toEqual([[ofA, a]]);
    });

    it('refuses an unproven caller and a provider with no scope poll, and answers a provider the scope has no binding of with none', async () => {
      await boundWorld();
      const options = syncing(recording({ outcome: 'unchanged', pending: false, errors: [] }));

      expect(await refusal(syncA(syncing(recording({ outcome: 'unchanged', pending: false, errors: [] }), false)))).toBe(403);
      expect(await refusal(syncA(options, 'scrive'))).toBe(501);
      expect(await syncA(options, 'fortnox')).toEqual({ bindings: [] });
      expect(polled).toEqual([]);

      // A binding another poll holds: answered in progress, nothing recorded, so asking again is not refused.
      const busy = await syncA(syncing(recording({ outcome: 'in-progress', pending: false, errors: [] })));
      expect(busy.bindings.map((x) => x.outcome)).toEqual(['in-progress', 'in-progress']);
      expect(await host.admin.listSweepRuns(relayActor, { kind: 'connector', scopeId: a })).toEqual([]);
    });
  });

  describe('checkout (#3189)', () => {
    const asked: [ConnectionId, ScopeId, string][] = [];
    const checkout: PaymentCheckout = async (_h, row, s, request) => {
      asked.push([row.id, s, request.reference]);
      return { connectionId: row.id, checkoutId: 'cs_test_1', url: 'https://checkout.example.com/cs_test_1', expiresAt: '2026-11-15T11:00:00.000Z' as never, live: false };
    };
    const paying = (proven = true) => ({ ...landings(proven), checkout: (provider: string) => (provider === 'planima' || provider === 'fortnox' ? checkout : undefined) });
    const order = (s: ScopeId, provider = 'planima') => ({
      tenantId: t,
      scopeId: s,
      provider,
      reference: 'order-17',
      currency: 'SEK',
      lines: [{ name: 'Mug', quantity: 1, unitAmount: '99.50' }],
      successUrl: 'https://shop.example.com/paid',
      cancelUrl: 'https://shop.example.com/cart',
    });
    beforeEach(() => {
      asked.length = 0;
    });

    it('opens the checkout through the one connection bound to the scope, and never guesses between two', async () => {
      await runs('on-request');
      const ofA = await own(a);
      await relayConnectionBind(host, relayActor, bindBody(a, ofA), landings());

      expect(await relayConnectionCheckout(host, relayActor, order(a), paying())).toMatchObject({ connectionId: ofA, checkoutId: 'cs_test_1', live: false });
      expect(asked).toEqual([[ofA, a, 'order-17']]);

      // The tenant's connection bound to the same scope: which account takes the money is the vertical's to say.
      const tenants = connectionId.parse(ulid());
      await host.admin.createConnection(relayActor, { id: tenants, tenantId: t, vertical: SLUG, provider: 'planima', label: 'tenant', secret: { token: 'tok' } });
      await host.admin.grantToConnection(relayActor, { connectionId: tenants, permission: LAND, node: { tenantId: t, scopeId: a }, grantedBy: relayActor });
      await bindPlanimaScope(connectionBindingDoor(host, tenants), { tenantId: t, scopeId: a, vertical: SLUG, operation: 'drive/land', permission: LAND });
      expect(await refusal(relayConnectionCheckout(host, relayActor, order(a), paying()))).toBe(409);
      expect(asked).toHaveLength(1);
    });

    it('refuses an unproven caller, a provider that takes no payments, a scope with nothing bound, a malformed order, and an archived scope', async () => {
      await runs('on-request');
      await relayConnectionBind(host, relayActor, bindBody(a, await own(a)), landings());

      expect(await refusal(relayConnectionCheckout(host, relayActor, order(a), paying(false)))).toBe(403);
      expect(await refusal(relayConnectionCheckout(host, relayActor, order(a, 'scrive'), paying()))).toBe(501);
      expect(await refusal(relayConnectionCheckout(host, relayActor, order(a, 'fortnox'), paying()))).toBe(409);
      expect(await refusal(relayConnectionCheckout(host, relayActor, order(b), paying()))).toBe(409);
      expect(await refusal(relayConnectionCheckout(host, relayActor, { ...order(a), lines: [] }, paying()))).toBe(400);
      // Still bound, but no longer serving: an archived install charges nobody.
      await host.admin.archiveScope(relayActor, t, a);
      expect(await refusal(relayConnectionCheckout(host, relayActor, order(a), paying()))).toBe(409);
      expect(asked).toEqual([]);
    });
  });

  it("makes each scope's own connection on one account through the upsert, refused where it cannot be the scope's", async () => {
    await runs('on-request');
    const upsert = (s: ScopeId, token: string, held: { proven?: boolean; ownable?: boolean } = {}) =>
      relayConnectionUpsert(host, relayActor, { tenantId: t, scopeId: s, provider: 'planima', secret: { token }, createdBy: person, owner: 'scope' }, {
        scopeOwned: {
          proven: held.proven ?? true,
          scopeOwnable: () => held.ownable ?? true,
          readLandings: (slug, versionId) => host.versionConnectionLandings(slug, versionId),
        },
      });

    const ofA = await upsert(a, 'a');
    const ofB = await upsert(b, 'b');
    const rotatedA = await upsert(a, 'a2');
    expect([ofA.created, ofB.created, rotatedA.created]).toEqual([true, true, false]);
    expect(rotatedA.connectionId).toBe(ofA.connectionId);
    expect(ofB.connectionId).not.toBe(ofA.connectionId);
    expect((await host.admin.openConnection(t, SLUG, 'planima', undefined, a))?.secret).toEqual({ token: 'a2' });

    expect(await refusal(upsert(a, 'x', { proven: false }))).toBe(403);
    expect(await refusal(upsert(a, 'x', { ownable: false }))).toBe(409);
    await runs('every-install');
    expect(await refusal(upsert(a, 'x'))).toBe(409);
  });

  /**
   * #4828: a scope ends its own connection. The relay unbinds it first (the landing key, then the
   * binding), then revokes it, which deletes the sealed credential and the connector's state.
   */
  describe('a scope revokes its own connection (#4828)', () => {
    const revokeBody = (s: ScopeId, conn: ConnectionId) => ({ tenantId: t, scopeId: s, connectionId: conn, revokedBy: person });
    /** The sealed credential's row, read where the adapter keeps it. */
    const sealed = (conn: ConnectionId) =>
      (host as unknown as { directory: { prepare(sql: string): { all(...a: unknown[]): unknown[] } } }).directory
        .prepare('SELECT connection_id FROM _substrat_connection_secrets WHERE connection_id = ?')
        .all(conn);
    const statusOf = async (conn: ConnectionId) =>
      (await host.admin.listConnections(relayActor, { tenantId: t, includeRevoked: true })).find((c) => c.id === conn)?.status;
    const revokesAudited = async (conn: ConnectionId) =>
      (await host.admin.auditLog(relayActor, { tenantId: t })).filter((e) => e.action === 'revokeConnection' && (e.after as { id?: string } | null)?.id === conn);
    /** The host as the relay sees it, with some of its admin's methods replaced. */
    const withAdmin = (over: Partial<Record<keyof typeof host.admin, (...args: never[]) => unknown>>) =>
      new Proxy(host, {
        get(target, prop) {
          if (prop === 'admin') {
            return new Proxy(target.admin, {
              get(admin, key) {
                const replaced = (over as Record<PropertyKey, unknown>)[key];
                if (replaced) return replaced;
                const v = Reflect.get(admin, key);
                return typeof v === 'function' ? v.bind(admin) : v;
              },
            });
          }
          const v = Reflect.get(target, prop);
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });

    it('unbinds, then deletes the credential and the connector state; the row and its audit entry stay without the secret', async () => {
      await runs('on-request');
      const { connectionId: made } = await relayConnectionUpsert(
        host,
        relayActor,
        { tenantId: t, scopeId: a, provider: 'planima', secret: { token: 'secret-canary-a' }, grants: [INGEST], createdBy: person, owner: 'scope' },
        { scopeOwned: { proven: true, scopeOwnable: () => true, readLandings: (slug, versionId) => host.versionConnectionLandings(slug, versionId) } },
      );
      const conn = connectionId.parse(made);
      await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());
      expect([sealed(conn).length, await holds(a, conn)]).toEqual([1, true]);

      expect(await relayConnectionRevoke(host, relayActor, revokeBody(a, conn), landings())).toEqual({ connectionId: conn, scopeId: a, revoked: true });

      expect(await statusOf(conn)).toBe('revoked');
      expect(sealed(conn)).toEqual([]);
      // The binding was the connector's state, and the landing key went before it.
      expect(await host.admin.listConnectorState(conn)).toEqual([]);
      // Nothing the connection held stays in the scope: neither the landing key nor a standing grant.
      expect((await host.connectionGrantsInScope(t, a)).filter((g) => g.connectionId === conn)).toEqual([]);
      expect(await host.admin.openConnection(t, SLUG, 'planima', undefined, a)).toBeUndefined();
      // The revoke is audited, and no audit row holds the credential.
      // The person who asked is named beside the relay actor that effected it.
      expect(await revokesAudited(conn)).toEqual([expect.objectContaining({ after: expect.objectContaining({ id: conn, status: 'revoked', revokedBy: person }) })]);
      expect(JSON.stringify(await host.admin.auditLog(relayActor, { tenantId: t }))).not.toContain('secret-canary-a');
    });

    it("refuses an unproven caller, a preview, and another scope's, the tenant's or an unknown connection alike, and changes nothing", async () => {
      await runs('on-request');
      const ofA = await own(a);
      const revokedTenants = connectionId.parse(ulid());
      await host.admin.createConnection(relayActor, { id: revokedTenants, tenantId: t, vertical: SLUG, provider: 'planima', label: 'gone', secret: { token: 'tok' } });
      await host.admin.revokeConnection(relayActor, revokedTenants);
      const tenants = connectionId.parse(ulid());
      await host.admin.createConnection(relayActor, { id: tenants, tenantId: t, vertical: SLUG, provider: 'planima', label: 'tenant', secret: { token: 'tok' } });
      const asPreview = withAdmin({
        getScopeRecord: (async (...args: Parameters<typeof host.admin.getScopeRecord>) => {
          const record = await host.admin.getScopeRecord(...args);
          return record && { ...record, kind: 'preview' };
        }) as never,
      });
      const refused = (p: Promise<unknown>) => p.then(() => 'revoked', (e: unknown) => (e instanceof ConnectionRelayError ? [e.status, e.message] : e));
      const unknown = [404, 'unknown connection'];

      expect(await refused(relayConnectionRevoke(host, relayActor, revokeBody(a, ofA), landings(false)))).toEqual([403, expect.any(String)]);
      expect(await refused(relayConnectionRevoke(asPreview, relayActor, revokeBody(a, ofA), landings()))).toEqual([403, expect.any(String)]);
      // Another scope's, the tenant's (live or revoked) and one that does not exist answer the same, so
      // a scope learns nothing about which ids exist.
      expect(await refused(relayConnectionRevoke(host, relayActor, revokeBody(b, ofA), landings()))).toEqual(unknown);
      expect(await refused(relayConnectionRevoke(host, relayActor, revokeBody(a, tenants), landings()))).toEqual(unknown);
      expect(await refused(relayConnectionRevoke(host, relayActor, revokeBody(a, revokedTenants), landings()))).toEqual(unknown);
      expect(await refused(relayConnectionRevoke(host, relayActor, revokeBody(a, connectionId.parse(ulid())), landings()))).toEqual(unknown);
      // A body that does not parse is refused before anything is read.
      expect(await refused(relayConnectionRevoke(host, relayActor, { ...revokeBody(a, ofA), revokedBy: '' }, landings()))).toEqual([400, expect.any(String)]);

      expect([await statusOf(ofA), await statusOf(tenants), sealed(ofA).length, sealed(tenants).length]).toEqual(['active', 'active', 1, 1]);
    });

    it('revokes through a binder that cannot unbind: the key goes, the credential goes, and the binding left is recorded', async () => {
      await runs('on-request');
      const conn = await own(a);
      await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());
      const { unbind: _none, ...cannotUnbind } = binder;

      expect(await relayConnectionRevoke(host, relayActor, revokeBody(a, conn), landings(true, cannotUnbind))).toEqual({ connectionId: conn, scopeId: a, revoked: true });

      expect([await statusOf(conn), sealed(conn).length, await holds(a, conn)]).toEqual(['revoked', 0, false]);
      const left = (await host.admin.auditLog(relayActor, { tenantId: t })).filter((e) => e.action === 'bindConnectionScope');
      expect(left.map((e) => e.after)).toContainEqual(
        expect.objectContaining({ phase: 'failed', removed: true, connectionId: conn, permission: LAND, requestedBy: person, error: expect.stringContaining('not unbound') }),
      );
    });

    it('answers revoked again for a repeat, and audits the revoke once', async () => {
      await runs('on-request');
      const conn = await own(a);
      await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());
      await relayConnectionRevoke(host, relayActor, revokeBody(a, conn), landings());
      expect(await relayConnectionRevoke(host, relayActor, revokeBody(a, conn), landings())).toEqual({ connectionId: conn, scopeId: a, revoked: true });
      expect(await revokesAudited(conn)).toHaveLength(1);
    });

    it('reports a failure as one, never as revoked, and a repeat finishes what a failure left', async () => {
      await runs('on-request');
      const conn = await own(a);
      await relayConnectionBind(host, relayActor, bindBody(a, conn), landings());

      // The revoke throws after the unbind: the call fails, the credential stays, and a repeat
      // (with nothing left to unbind) finishes it.
      const throwing = withAdmin({ revokeConnection: (async () => { throw new Error('the directory did not answer'); }) as never });
      await expect(relayConnectionRevoke(throwing, relayActor, revokeBody(a, conn), landings())).rejects.toThrow('the directory did not answer');
      expect([await statusOf(conn), sealed(conn).length, await holds(a, conn)]).toEqual(['active', 1, false]);

      // A revoke that answers but leaves the connection live is not taken at its word.
      const silent = withAdmin({ revokeConnection: (async () => undefined) as never });
      expect(await relayConnectionRevoke(silent, relayActor, revokeBody(a, conn), landings()).catch((e: unknown) => e)).toMatchObject({ status: 503 });
      expect(sealed(conn)).toHaveLength(1);

      expect(await relayConnectionRevoke(host, relayActor, revokeBody(a, conn), landings())).toMatchObject({ revoked: true });
      expect(sealed(conn)).toEqual([]);
    });

    it('connecting the same account again makes a new connection that binds and works', async () => {
      await runs('on-request');
      const upsert = () =>
        relayConnectionUpsert(host, relayActor, { tenantId: t, scopeId: a, provider: 'planima', secret: { token: 'same-account' }, createdBy: person, owner: 'scope' }, {
          scopeOwned: { proven: true, scopeOwnable: () => true, readLandings: (slug, versionId) => host.versionConnectionLandings(slug, versionId) },
        });
      const first = connectionId.parse((await upsert()).connectionId);
      await relayConnectionBind(host, relayActor, bindBody(a, first), landings());
      await relayConnectionRevoke(host, relayActor, revokeBody(a, first), landings());

      const again = await upsert();
      expect(again).toMatchObject({ created: true });
      expect(again.connectionId).not.toBe(first);
      const second = connectionId.parse(again.connectionId);
      await relayConnectionBind(host, relayActor, bindBody(a, second), landings());
      expect(await holds(a, second)).toBe(true);
      expect((await host.admin.openConnection(t, SLUG, 'planima', undefined, a))?.secret).toEqual({ token: 'same-account' });
    });
  });
});
