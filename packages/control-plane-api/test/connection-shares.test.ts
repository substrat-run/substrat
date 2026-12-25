import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox, type ConnectionBinder, type ScopeHost } from '@substrat-run/kernel';
import {
  connectionId,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type Connection,
  type ConnectionId,
  type ScopeId,
} from '@substrat-run/contracts';
import { bindPlanimaScope, listPlanimaBindings, unbindPlanimaScope } from '@substrat-run/connector-planima';
import {
  ConnectionRelayError,
  SERVICE_TOKEN_HEADER,
  connectionBindingOptions,
  createControlPlaneApi,
  mintTenantToken,
  tenantTokenAuth,
  readConnectionShares,
  relayConnectionBind,
  relayConnectionBindings,
  relayConnectionUnbind,
  shareConnectionScope,
  unshareConnectionScope,
  type ConnectionBindingRelayOptions,
} from '../src/index.js';
import { connectionBindingDoor } from '../src/first-party-connections.js';
import { heldVersion } from './held-manifest.js';

/**
 * #4823: one account, connected once by the tenant, used by the scopes its holder names and by no
 * other. The tenant's connection carries a list of scopes; a scope on it binds the connection
 * through its on-request landing with its own options, exactly as it binds its own (#2732), and a
 * scope off it is answered as if the connection did not exist.
 */
describe('a tenant connection shared with named scopes (#4823)', () => {
  const SLUG = 'acme-drive';
  const LAND = permissionKey.parse('plan:record');
  const relayActor = platformActorId.parse(ulid());
  const holder = principalId.parse(ulid());
  const colleague = principalId.parse(ulid());

  let dir: string;
  let host: SqliteScopeHost;
  let t: ReturnType<typeof tenantId.parse>;
  let a: ScopeId;
  let b: ScopeId;
  let c: ScopeId;
  let conn: ConnectionId;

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
  const relay = (): ConnectionBindingRelayOptions => ({
    proven: true,
    landings: { read: (slug, versionId) => host.versionConnectionLandings(slug, versionId), binders: { planima: binder } },
  });
  const bindBody = (s: ScopeId, horizonYears = 10) => ({ tenantId: t, scopeId: s, connectionId: conn, options: { horizonYears }, boundBy: colleague });
  const holds = async (s: ScopeId) => (await host.connectionGrantsInScope(t, s)).some((g) => g.connectionId === conn && g.permission === LAND);
  const bound = async () => (await listPlanimaBindings(connectionBindingDoor(host, conn).state)).map((x) => [x.scopeId, x.horizonYears]).sort();
  const status = (p: Promise<unknown>) => p.then(() => 200, (e: unknown) => (e instanceof ConnectionRelayError ? e.status : e));
  const share = (s: ScopeId, sharedBy: string = holder) => shareConnectionScope(host, relayActor, { tenantId: t, connectionId: conn, scopeId: s, sharedBy });
  const unshare = (s: ScopeId) => unshareConnectionScope(host, relayActor, { tenantId: t, connectionId: conn, scopeId: s, unsharedBy: colleague }, relay());
  const seen = (s: ScopeId) =>
    relayConnectionBindings(host, relayActor, { tenantId: t, scopeId: s, connections: true }, {
      proven: true,
      bindings: (h: ScopeHost, row: Connection) => listPlanimaBindings(connectionBindingDoor(h, row.id).state),
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connection-shares-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    t = tenantId.parse(ulid());
    [a, b, c] = [scopeId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
    await host.admin.createTenant(relayActor, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(relayActor, { slug: SLUG, name: 'Acme Drive', source: 'builtin' });
    for (const s of [a, b, c]) {
      await host.provisionScope(relayActor, { tenantId: t, scopeId: s, vertical: SLUG });
      await host.admin.activateScope(relayActor, t, s);
    }
    const id = ulid();
    await host.admin.publishVersion(relayActor, await heldVersion({
      id, verticalSlug: SLUG, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      manifestJson: JSON.stringify({
        registry: {
          permissions: [{ key: LAND, description: 'land a plan', declaredBy: ['@acme/drive'] }],
          roles: [],
          entityGrants: [],
          connections: [{ provider: 'planima', operation: 'drive/land', permission: LAND, bind: 'on-request', declaredBy: ['@acme/drive'] }],
        },
      }),
    }));
    await host.admin.admitVersion(relayActor, id);
    for (const s of [a, b, c]) await host.admin.bindScopeVersion(relayActor, t, s, id);
    conn = connectionId.parse(ulid());
    await host.admin.createConnection(relayActor, { id: conn, tenantId: t, vertical: SLUG, provider: 'planima', label: 'Shared account', secret: { token: 'v1' }, createdBy: holder });
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('binds into each named scope with its own options, and a scope off the list cannot list, bind or infer it', async () => {
    // Never implicit: before any share, the tenant's connection is no scope's to bind or see.
    expect(await status(relayConnectionBind(host, relayActor, bindBody(a), relay()))).toBe(404);
    expect((await seen(a)).shared).toEqual([]);

    await share(a);
    await share(b);
    await relayConnectionBind(host, relayActor, bindBody(a, 3), relay());
    await relayConnectionBind(host, relayActor, bindBody(b, 7), relay());

    expect(await bound()).toEqual([[a, 3], [b, 7]].sort());
    expect([await holds(a), await holds(b), await holds(c)]).toEqual([true, true, false]);
    // A scope on the list sees the connection's label and status, never which other scope uses it.
    const forA = await seen(a);
    expect(forA.shared).toEqual([{ connectionId: conn, provider: 'planima', label: 'Shared account', status: 'active', bound: true }]);
    expect(JSON.stringify(forA)).not.toContain(b);
    // A scope off it is answered exactly as for an id that does not exist.
    expect(await status(relayConnectionBind(host, relayActor, bindBody(c), relay()))).toBe(404);
    expect(await status(relayConnectionUnbind(host, relayActor, { tenantId: t, scopeId: c, connectionId: conn, unboundBy: colleague }, relay()))).toBe(404);
    expect((await seen(c)).shared).toEqual([]);

    // One rotation reaches both: there is one credential, and both bindings keep their options.
    await host.admin.updateConnectionSecret(relayActor, conn, { token: 'v2' });
    expect((await host.admin.openConnection(t, SLUG, 'planima'))?.secret).toEqual({ token: 'v2' });
    expect(await bound()).toEqual([[a, 3], [b, 7]].sort());

    const audit = (await host.admin.auditLog(relayActor, { tenantId: t })).filter((e) => e.action === 'shareConnectionScope');
    expect(audit.map((e) => [e.scopeId, e.after])).toEqual(
      expect.arrayContaining([
        [a, expect.objectContaining({ connectionId: conn, shared: true, requestedBy: holder })],
        [b, expect.objectContaining({ connectionId: conn, shared: true, requestedBy: holder })],
      ]),
    );
  });

  it('removing a scope ends its use at once: its key and binding go, the other scope keeps both', async () => {
    await share(a);
    await share(b);
    await relayConnectionBind(host, relayActor, bindBody(a), relay());
    await relayConnectionBind(host, relayActor, bindBody(b), relay());

    expect(await unshare(a)).toMatchObject({ connectionId: conn, scopes: [expect.objectContaining({ scopeId: b, sharedBy: holder })] });

    expect([await holds(a), await holds(b)]).toEqual([false, true]);
    expect((await bound()).map(([s]) => s)).toEqual([b]);
    expect(await status(relayConnectionBind(host, relayActor, bindBody(a), relay()))).toBe(404);
    expect((await seen(a)).shared).toEqual([]);
    // Idempotent: a second removal changes nothing and still answers the list.
    expect((await unshare(a)).scopes.map((s) => s.scopeId)).toEqual([b]);
    const removed = (await host.admin.auditLog(relayActor, { tenantId: t })).filter((e) => e.action === 'shareConnectionScope' && e.scopeId === a);
    expect(removed.map((e) => e.after)).toContainEqual(expect.objectContaining({ shared: false, requestedBy: colleague }));
  });

  it("is offered only by the person who connected it, only for the tenant's own connection, only to a scope of its app", async () => {
    expect(await status(share(a, colleague))).toBe(403);
    const ownOfA = connectionId.parse(ulid());
    await host.admin.createConnection(relayActor, { id: ownOfA, tenantId: t, vertical: SLUG, provider: 'planima', label: 'own', secret: { token: 'o' }, ownerScopeId: a, createdBy: holder });
    expect(await status(shareConnectionScope(host, relayActor, { tenantId: t, connectionId: ownOfA, scopeId: b, sharedBy: holder }))).toBe(409);
    expect(await status(share(scopeId.parse(ulid())))).toBe(404);
    expect((await readConnectionShares(host, relayActor, { tenantId: t, connectionId: conn })).scopes).toEqual([]);
  });

  it("is changed over the tenant's own credential, as the dashboard calls it, and by no other tenant's", async () => {
    const plane = createControlPlaneApi({
      host,
      authenticate: async () => null,
      authenticateTenantService: tenantTokenAuth('tenant-secret', relayActor),
      tenantTokenSecret: 'tenant-secret',
      connectionLandings: relay().landings,
    });
    const call = async (method: string, path: string, of = t, body?: unknown) =>
      plane.request(`/tenants/${t}/connections/${conn}/shares${path}`, {
        method,
        headers: { [SERVICE_TOKEN_HEADER]: await mintTenantToken('tenant-secret', { tenantId: of }), 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });

    expect((await call('PUT', `/${a}`, t, { sharedBy: holder })).status).toBe(200);
    expect(await (await call('GET', '')).json()).toMatchObject({ connectionId: conn, scopes: [{ scopeId: a, sharedBy: holder }] });
    await relayConnectionBind(host, relayActor, bindBody(a), relay());
    const off = await call('DELETE', `/${a}?unsharedBy=${colleague}`);
    expect(await off.json()).toEqual({ connectionId: conn, scopes: [], unbound: true });
    expect(await holds(a)).toBe(false);

    const other = tenantId.parse(ulid());
    await host.admin.createTenant(relayActor, { id: other, slug: 'other', name: 'Other' });
    expect((await call('PUT', `/${a}`, other, { sharedBy: holder })).status).toBe(403);
  });
});
