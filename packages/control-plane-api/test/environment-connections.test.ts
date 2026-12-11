import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  INERT_SCOPE_REASON,
  previewScopeSlug,
  runConnectorSweep,
  ulid,
  webCryptoSecretBox,
  type ConnectionBinder,
  type ConnectorSweeper,
} from '@substrat-run/kernel';
import { connectionId, permissionKey, platformActorId, principalId, scopeId, tenantId, type ConnectionId, type EnvironmentEffects, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { bindPlanimaScope, listPlanimaBindings, unbindPlanimaScope } from '@substrat-run/connector-planima';
import {
  ConnectionRelayError,
  ConnectUrlRelayError,
  ENVIRONMENT_OWN_CONNECTIONS_REFUSAL,
  PREVIEW_CONNECTIONS_REFUSAL,
  connectionBindingOptions,
  readScopeConnectionChoice,
  relayConnectUrl,
  relayConnectionBind,
  relayConnectionBindings,
  relayConnectionCheckout,
  relayConnectionSync,
  relayConnectionUpsert,
  type ConnectionBindingRelayOptions,
  type PaymentCheckout,
  type ScopeSync,
} from '../src/index.js';
import { connectionBindingDoor } from '../src/first-party-connections.js';
import { heldVersion } from './held-manifest.js';

/**
 * D-83, #3530 step 6: an environment other than production causes no outside effects unless a person
 * gives it connections of its own, and it never inherits production's. Every door a connection is
 * made, bound, polled, charged through or swept by is held here against a real directory: an install
 * of an app, and a named environment beside it over a pinned preview forked from that install. The
 * tenant's connections are production's; an environment's own is owned by its scope.
 */
describe("an environment's own connections, and never production's (#3530 step 6)", () => {
  const SLUG = 'acme-drive';
  const ENV = 'sandbox';
  const LAND = permissionKey.parse('plan:record');
  const actor = platformActorId.parse(ulid());
  const person = principalId.parse(ulid());

  let dir: string;
  let host: SqliteScopeHost;
  let t: TenantId;
  let install: ScopeId;
  let env: ScopeId;

  const binder: ConnectionBinder = {
    list: (h, row) => listPlanimaBindings(connectionBindingDoor(h, row.id).state),
    bind: (h, row, target) => bindPlanimaScope(connectionBindingDoor(h, row.id), target as Parameters<typeof bindPlanimaScope>[1]),
    bindBeforeGrant: (h, row, target) =>
      bindPlanimaScope(connectionBindingDoor(h, row.id), { ...(target as Parameters<typeof bindPlanimaScope>[1]), grantPreflighted: true }),
    options: (raw, current) => {
      const schema = connectionBindingOptions('planima');
      return schema.parse({ ...(current ? schema.strip().parse(current) : {}), ...(raw ?? {}) });
    },
    unbind: (h, row, s) => unbindPlanimaScope(connectionBindingDoor(h, row.id).state, s),
  };
  const landings = (): ConnectionBindingRelayOptions => ({
    proven: true,
    landings: { read: (slug, versionId) => host.versionConnectionLandings(slug, versionId), binders: { planima: binder } },
  });
  const upsertOptions = () => ({
    scopeOwned: { proven: true, scopeOwnable: (p: string) => p === 'planima', readLandings: landings().landings.read },
  });
  const connectOptions = () => ({
    connectOrigin: 'https://app.substrat.net',
    connectState: { connectStateKey: 'connect-state-key-of-its-own-32-chars' },
    flows: { planima: { startPath: '/api/integrations/planima/connect' } },
    scopeOwned: upsertOptions().scopeOwned,
  });
  const upsert = (s: ScopeId, owner?: 'scope') =>
    relayConnectionUpsert(
      host,
      actor,
      { tenantId: t, scopeId: s, provider: 'planima', label: owner ? 'sandbox' : 'production', secret: { token: `tok-${s}-${owner ?? 'tenant'}` }, grants: [], createdBy: person, ...(owner ? { owner } : {}) },
      upsertOptions(),
    );
  const connectUrl = (s: ScopeId, owner?: 'scope') =>
    relayConnectUrl(host, actor, { tenantId: t, scopeId: s, provider: 'planima', createdBy: person, ...(owner ? { owner } : {}) }, connectOptions());
  const bind = (s: ScopeId, conn: ConnectionId) =>
    relayConnectionBind(host, actor, { tenantId: t, scopeId: s, connectionId: conn, options: { horizonYears: 10 }, boundBy: person }, landings());
  const asked: [ConnectionId, ScopeId][] = [];
  const checkout: PaymentCheckout = async (_h, row, s) => {
    asked.push([row.id, s]);
    return { connectionId: row.id, checkoutId: 'cs_1', url: 'https://checkout.example.com/cs_1', expiresAt: '2026-12-01T11:00:00.000Z' as never, live: false };
  };
  const charge = (s: ScopeId) =>
    relayConnectionCheckout(
      host,
      actor,
      { tenantId: t, scopeId: s, provider: 'planima', reference: 'order-1', currency: 'SEK', lines: [{ name: 'Mug', quantity: 1, unitAmount: '99.50' }], successUrl: 'https://shop.example.com/paid', cancelUrl: 'https://shop.example.com/cart' },
      { ...landings(), checkout: () => checkout },
    );
  const polled: [ConnectionId, ScopeId][] = [];
  const sync: ScopeSync = async (_h, row, s) => {
    polled.push([row.id, s]);
    return { outcome: 'unchanged', pending: false } as never;
  };
  const poll = (s: ScopeId) => relayConnectionSync(host, actor, { tenantId: t, scopeId: s, provider: 'planima' }, { ...landings(), syncScope: () => sync });
  const listed = (s: ScopeId) =>
    relayConnectionBindings(host, actor, { tenantId: t, scopeId: s, health: true }, { proven: true, bindings: (h, row) => listPlanimaBindings(connectionBindingDoor(h, row.id).state) });
  /** The status a door refused with, and its message; 200 when it answered. */
  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => [200, ''],
      (e: unknown) => (e instanceof ConnectionRelayError || e instanceof ConnectUrlRelayError ? [e.status, e.message] : [0, String(e)]),
    );
  const choose = (value: EnvironmentEffects) => host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: ENV }, value);

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'environment-connections-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    t = tenantId.parse(ulid());
    install = scopeId.parse(ulid());
    env = scopeId.parse(ulid());
    asked.length = 0;
    polled.length = 0;
    await host.admin.createTenant(actor, { id: t, slug: `acme-${t.slice(-6).toLowerCase()}`, name: 'Acme' });
    await host.admin.registerVertical(actor, { slug: SLUG, name: 'Acme Drive', source: 'builtin' });
    // An install provisioned the way one is today, and a named environment over a pinned preview
    // forked from it, the way `preview create --tag sandbox --ttl none` and `environment add` make one.
    await host.provisionScope(actor, { tenantId: t, scopeId: install, vertical: SLUG });
    await host.provisionScope(actor, {
      tenantId: t, scopeId: env, vertical: SLUG, kind: 'preview', slug: previewScopeSlug(SLUG, ENV), forkedFrom: install, forkedAt: new Date().toISOString(),
    });
    for (const s of [install, env]) await host.admin.activateScope(actor, t, s);
    await host.admin.defineEnvironment(actor, { tenantId: t, vertical: SLUG, name: ENV });
    // A version landing Planima on request, run by both scopes.
    const id = ulid();
    await host.admin.publishVersion(actor, await heldVersion({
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
    await host.admin.admitVersion(actor, id);
    for (const s of [install, env]) await host.admin.bindScopeVersion(actor, t, s, id);
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses an environment nobody gave connections at every door, as every preview, while the install is answered', async () => {
    // A connection of the environment's own, as only a planted row could make one now.
    const planted = connectionId.parse(ulid());
    await host.admin.createConnection(actor, { id: planted, tenantId: t, vertical: SLUG, provider: 'planima', label: 'planted', secret: { token: 'x' }, ownerScopeId: env });

    const refused = [403, PREVIEW_CONNECTIONS_REFUSAL];
    expect(await refusal(upsert(env, 'scope'))).toEqual(refused);
    expect(await refusal(upsert(env))).toEqual(refused);
    expect(await refusal(connectUrl(env, 'scope'))).toEqual(refused);
    expect(await refusal(bind(env, planted))).toEqual(refused);
    expect(await refusal(listed(env))).toEqual(refused);
    expect(await refusal(poll(env))).toEqual(refused);
    expect(await refusal(charge(env))).toEqual(refused);
    expect(asked).toEqual([]);
    expect(polled).toEqual([]);

    // The install, beside it, is answered as today.
    expect((await upsert(install)).created).toBe(true);
    expect(await refusal(connectUrl(install))).toEqual([200, '']);
  });

  it("given its own, makes, binds, polls and charges through its own alone, never production's; the choice is the owner's to read", async () => {
    // Production's connection, made by the install, and bound on the environment's scope too, as no
    // door would bind it: a fall-back to it at any door below would be seen.
    const production = (await upsert(install)).connectionId;
    await binder.bindBeforeGrant!(host, (await host.admin.listConnections(actor, { tenantId: t, ownerScopeId: null }))[0]!, {
      tenantId: t, scopeId: env, vertical: SLUG, operation: 'drive/land', permission: LAND,
    });

    expect(await choose('own-connections')).toEqual({ changed: true, before: 'none' });

    // Never the tenant's: neither made nor rotated nor consented to from the environment.
    const notTheTenants = [403, ENVIRONMENT_OWN_CONNECTIONS_REFUSAL];
    expect(await refusal(upsert(env))).toEqual(notTheTenants);
    expect(await refusal(connectUrl(env))).toEqual(notTheTenants);
    // Its own: a consent round may start, and a credential is stored as the scope's own.
    expect(await refusal(connectUrl(env, 'scope'))).toEqual([200, '']);
    const made = await upsert(env, 'scope');
    expect(made.created).toBe(true);
    const sandbox = made.connectionId;
    expect((await host.admin.listConnections(actor, { tenantId: t })).map((c) => [c.id, c.ownerScopeId]).sort()).toEqual(
      [[production, null], [sandbox, env]].sort(),
    );
    // The production credential was not rotated by anything above.
    expect((await host.admin.openConnection(t, SLUG, 'planima'))?.secret).toEqual({ token: `tok-${install}-tenant` });

    // Bound on its own scope alone; production's connection is not its to bind.
    await bind(env, sandbox);
    const holds = async (s: ScopeId, conn: ConnectionId) => (await host.connectionGrantsInScope(t, s)).some((g) => g.connectionId === conn && g.permission === LAND);
    expect([await holds(env, sandbox), await holds(install, sandbox)]).toEqual([true, false]);
    expect(await refusal(bind(env, production))).toEqual([404, 'unknown connection']);

    // Listed, polled and charged through its own alone, though production's is bound there too.
    expect((await listed(env)).bindings.map((b) => b.connectionId)).toEqual([sandbox]);
    await poll(env);
    expect(polled).toEqual([[sandbox, env]]);
    expect(await charge(env)).toMatchObject({ connectionId: sandbox });
    expect(asked).toEqual([[sandbox, env]]);
    // Choosing among the tenant's connections is production's alone.
    expect(await refusal(readScopeConnectionChoice(host, actor, { tenantId: t, scopeId: env, provider: 'planima' }, { landings: landings().landings })))
      .toEqual([403, PREVIEW_CONNECTIONS_REFUSAL]);

    // The install's doors are unchanged: it rotates production's connection as before.
    expect((await upsert(install)).connectionId).toBe(production);
  });

  it('sweeps its own connection only while it has the choice: taken back, the connection stays and nothing reaches it', async () => {
    const production = (await upsert(install)).connectionId;
    await choose('own-connections');
    const sandbox = (await upsert(env, 'scope')).connectionId;
    await bind(env, sandbox);

    const swept: string[] = [];
    const sweeper: ConnectorSweeper = async (_h, id) => {
      swept.push(id);
      return { found: 1, failed: [] };
    };
    const runs: { unit: string; outcome: string; error?: string | null }[] = [];
    const sweep = () =>
      runConnectorSweep(host, { actor, sweepers: { planima: sweeper }, recordSweepRun: (r) => void runs.push({ unit: r.unit, outcome: r.outcome, error: r.error ?? null }) });

    await sweep();
    expect(swept.sort()).toEqual([production, sandbox].sort());

    // Taken back: inert again. Its connection stays, bound, and no door and no sweep reaches it.
    expect(await choose('none')).toEqual({ changed: true, before: 'own-connections' });
    swept.length = 0;
    runs.length = 0;
    const report = await sweep();
    expect(swept).toEqual([production]);
    expect(report.connectionsSkipped).toBe(1);
    expect(runs.find((r) => r.unit === sandbox)).toEqual({ unit: sandbox, outcome: 'skipped', error: INERT_SCOPE_REASON });
    expect((await host.admin.listConnections(actor, { tenantId: t, ownerScopeId: env })).map((c) => c.id)).toEqual([sandbox]);
    expect(await refusal(bind(env, sandbox))).toEqual([403, PREVIEW_CONNECTIONS_REFUSAL]);
    expect(await refusal(charge(env))).toEqual([403, PREVIEW_CONNECTIONS_REFUSAL]);

    // The name taken off the preview has the same effect as the choice taken back.
    await choose('own-connections');
    await host.admin.removeEnvironment(actor, { tenantId: t, vertical: SLUG, name: ENV });
    swept.length = 0;
    await sweep();
    expect(swept).toEqual([production]);
  });

  it('answering from recordings, stores a credential without asking the provider about it, and starts no consent round (D-93 Q4)', async () => {
    await choose('recorded-connections');
    // The provider's own check, its account and its half of the credential: none of them is asked here.
    const asks = () => {
      throw new Error('the provider was asked');
    };
    const options = { ...upsertOptions(), probeCandidate: asks, prepareCandidate: () => asks, accountFromProbe: () => true };
    const to = (s: ScopeId) => relayConnectionUpsert(host, actor, { tenantId: t, scopeId: s, provider: 'planima', secret: { token: 'any' }, grants: [], createdBy: person, owner: 'scope' }, options);
    const made = await to(env);
    expect(made.created).toBe(true);
    expect((await host.admin.openConnection(t, SLUG, 'planima', undefined, env, { recorded: true }))?.secret).toEqual({ token: 'any' });
    // Given again, the same connection is rotated, and the install's own is still checked.
    expect(await to(env)).toMatchObject({ connectionId: made.connectionId, created: false });
    await expect(to(install)).rejects.toThrow('the provider was asked');

    // Nobody asks whose account a credential is: naming none rotates the one there is, and picks none of two.
    const named = async (externalAccountRef?: string) =>
      relayConnectionUpsert(host, actor, { tenantId: t, scopeId: env, provider: 'woocommerce', secret: { key: externalAccountRef ?? 'none' }, grants: [], createdBy: person, owner: 'scope', ...(externalAccountRef ? { externalAccountRef } : {}) },
        { ...options, scopeOwned: { ...options.scopeOwned, scopeOwnable: () => false, environmentOwnable: () => true }, prepareOffline: () => async (candidate, previous) => ({ secret: { ...candidate, kept: previous?.['key'] ?? 'nothing' } }) });
    const shop = await named('shop.example.com');
    expect(await named()).toMatchObject({ connectionId: shop.connectionId, created: false });
    // What the connector needs before its first call is made here, shown the credential it replaces.
    expect((await host.admin.openConnection(t, SLUG, 'woocommerce', 'shop.example.com', env, { recorded: true }))?.secret).toEqual({ key: 'none', kept: 'shop.example.com' });
    await named('other.example.com');
    expect(await refusal(named())).toEqual([409, expect.stringContaining('name externalAccountRef')]);

    expect(await refusal(connectUrl(env, 'scope'))).toEqual([409, expect.stringContaining('starts no consent round')]);
    expect(await refusal(connectUrl(install))).toEqual([200, '']);
    expect(await refusal(upsert(env))).toEqual([403, ENVIRONMENT_OWN_CONNECTIONS_REFUSAL]);
  });
});
