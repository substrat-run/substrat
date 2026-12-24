import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ENVIRONMENT_CONTRACT_BINDINGS_WAIT, previewScopeSlug, resolveScopeRecord, ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { readRelaySubscribers } from '../src/relay-subscribers.js';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * K-74: the directory's answer to a sending broker's `subscribers`, over a real directory and stored
 * manifests. The edge is each install's running version's `registry.imports`; its receiver policy is
 * that version's `importDelivery`, outside the registry.
 */

const staff = platformActorId.parse(ulid());
const tenant = tenantId.parse(ulid());
const otherTenant = tenantId.parse(ulid());
const caller = scopeId.parse(ulid());
const TYPE = 'shop.order-paid';
const PRODUCER = 'acme/shop';
const imports = (type: string) => [{ from: PRODUCER, type, schemaVersion: 1, declaredBy: ['@test/m'] }];

const manifest = (extra: { imports?: object[]; importDelivery?: unknown }) =>
  JSON.stringify({
    version: '1.0.0',
    entry: 'worker.js',
    compatibilityDate: '2025-01-01',
    doClasses: ['ScopeDO'],
    bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
    digests: { manifest: 'm', permission: 'p', migration: 'g' },
    registry: { permissions: [], roles: [], entityGrants: [], ...(extra.imports ? { imports: extra.imports } : {}) },
    ...(extra.importDelivery !== undefined ? { importDelivery: extra.importDelivery } : {}),
  });

/** One app per case, each installed once in `tenant` on a version whose manifest is `extra`. */
const APPS: [string, Parameters<typeof manifest>[0]][] = [
  ['acme/billing', { imports: imports(TYPE), importDelivery: [{ from: PRODUCER, type: TYPE, delivery: { attempts: 3, ordered: true } }] }],
  ['acme/crm', { imports: [...imports(TYPE), ...imports('shop.item-viewed')] }],
  ['acme/ledger', { imports: imports(TYPE), importDelivery: {} }],
  ['acme/stock', { imports: imports('shop.item-viewed') }],
  ['acme/notes', {}],
];

const dir = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')) as unknown as DurableObjectStub<ControlPlaneDO>;

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  for (const id of [tenant, otherTenant]) await host.admin.createTenant(staff, { id, slug: `sub-${id.toLowerCase()}`, name: 'Subscribers' });
  // The read is the directory's alone: its scope, tenant and version rows. So each scope is written
  // there, through the directory's own provision, and its object is never created: provisioning six
  // was nearly all of this hook's time (#3954 timed out on it).
  const plant = async (scope: string, vertical: string) => {
    const record = resolveScopeRecord({ tenantId: tenant, scopeId: scopeId.parse(scope), vertical });
    await dir().provisionScope(tenant, scope, record, new Date().toISOString());
    await host.admin.activateScope(staff, tenant, scopeId.parse(scope));
  };
  await plant(caller, PRODUCER);
  for (const [slug, extra] of APPS) {
    const version = ulid();
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: tenant });
    await host.admin.publishVersion(staff, {
      id: version,
      verticalSlug: slug,
      version: '1.0.0',
      manifestDigest: `m-${version}`,
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: `d-${version.toLowerCase()}`,
      manifestJson: manifest(extra),
    });
    const install = scopeId.parse(ulid());
    await plant(install, slug);
    await host.admin.bindScopeVersion(staff, tenant, install, version);
  }
});

it('answers each install importing the type from the caller, with the policy its running version declares', async () => {
  expect(await dir().relaySubscribers(tenant, caller, PRODUCER, TYPE)).toEqual({
    caller: { state: 'ok', status: 'active' },
    subscribers: [
      { app: 'acme/billing', delivery: { attempts: 3, ordered: true } },
      { app: 'acme/crm' },
      // A policy that cannot be read is said so, and the app is still a subscriber.
      { app: 'acme/ledger', unreadable: true },
    ],
    // Everything each imports from the caller, for the number of the event it was due before this one.
    types: { 'acme/billing': [TYPE], 'acme/crm': [TYPE, 'shop.item-viewed'], 'acme/ledger': [TYPE] },
  });
});

it('lists nobody for a caller the directory does not hold to that app in that tenant', async () => {
  expect((await dir().relaySubscribers(otherTenant, caller, PRODUCER, TYPE)).subscribers).toEqual([]);
  expect((await dir().relaySubscribers(tenant, caller, 'acme/crm', TYPE)).caller.state).toBe('unknown');
});

it("answers a named environment's caller only for a router that asks, with the apps whose pair of it imports the type (D-83, #3530)", async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const t = tenantId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `envsub-${t.toLowerCase()}`, name: 'Edges' });
  const plantIn = async (vertical: string, extra: { kind?: string; slug?: string } = {}) => {
    const s = scopeId.parse(ulid());
    await dir().provisionScope(t, s, resolveScopeRecord({ tenantId: t, scopeId: s, vertical, ...extra }), new Date().toISOString());
    await host.admin.activateScope(staff, t, s);
    return s;
  };
  const environment = async (vertical: string, name: string) => {
    const s = await plantIn(vertical, { kind: 'preview', slug: previewScopeSlug(vertical, name) });
    await host.admin.defineEnvironment(staff, { tenantId: t, vertical, name });
    return s;
  };
  const bound = async (slug: string, scope: string, extra: Parameters<typeof manifest>[0]) => {
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: slug, version: `1.0.${version.toLowerCase()}`, manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `d-${version.toLowerCase()}`, manifestJson: manifest(extra),
    });
    await host.admin.bindScopeVersion(staff, t, scopeId.parse(scope), version);
  };
  // shop's staging calls. billing's production and staging import; crm's staging imports and its qa does
  // not, and shop's staging is paired with crm's qa.
  const shopStaging = await environment(PRODUCER, 'staging');
  await bound('acme/billing', await plantIn('acme/billing'), { imports: imports(TYPE) });
  await bound('acme/billing', await environment('acme/billing', 'staging'), { imports: imports(TYPE) });
  await bound('acme/crm', await environment('acme/crm', 'staging'), { imports: imports(TYPE) });
  await bound('acme/crm', await environment('acme/crm', 'qa'), {});
  const staging = { tenantId: t, vertical: PRODUCER, name: 'staging' };
  await host.admin.setEnvironmentPeerPair(staff, staging, 'acme/crm', 'qa');

  const nobody = { caller: { state: 'not-primary', status: 'active' }, subscribers: [], types: {} };
  // #3491: an environment given no connections of its own runs no broker, so even a router that asks is
  // answered as for every preview: nobody (`connectionReachIn`).
  expect(await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE, { environments: true })).toEqual(nobody);
  await host.admin.setEnvironmentEffects(staff, staging, 'own-connections');
  // A router that does not ask is answered as for every preview: nobody.
  expect(await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE)).toEqual(nobody);
  // Asked: billing's staging, and not crm, whose pair is its qa; never billing's production.
  expect(await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE, { environments: true })).toEqual({
    caller: { state: 'ok', status: 'active' },
    subscribers: [{ app: 'acme/billing' }],
    types: { 'acme/billing': [TYPE] },
  });
  // Paired by name again, crm's staging is its pair, and imports.
  await host.admin.setEnvironmentPeerPair(staff, staging, 'acme/crm', null);
  expect((await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE, { environments: true })).subscribers).toEqual([{ app: 'acme/billing' }, { app: 'acme/crm' }]);
  // Taken back to none, with whatever its broker still owes: nobody again.
  await host.admin.setEnvironmentEffects(staff, staging, 'none');
  expect(await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE, { environments: true })).toEqual(nobody);
});

it('answers an install bound to the caller for a contract, which takes the type as a member it uses, with the member beside the list (D-89)', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const t = tenantId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `usesub-${t.toLowerCase()}`, name: 'Uses' });
  const ORDERS = '@acme/shop.orders@1';
  const event = { payload: { type: 'object' } };
  const installed = async (vertical: string, model: unknown, extra: Parameters<typeof manifest>[0] = {}) => {
    const s = scopeId.parse(ulid());
    await dir().provisionScope(t, s, resolveScopeRecord({ tenantId: t, scopeId: s, vertical }), new Date().toISOString());
    await host.admin.activateScope(staff, t, s);
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: vertical, version: `1.0.${version.toLowerCase()}`, manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `d-${version.toLowerCase()}`, manifestJson: JSON.stringify({ ...JSON.parse(manifest(extra)), model }),
    });
    await host.admin.bindScopeVersion(staff, t, s, version);
    return s;
  };
  await host.admin.registerVertical(staff, { slug: PRODUCER, name: PRODUCER, source: 'cli', ownerTenant: t });
  // The offer: two members, each a type of the caller's.
  const shop = await installed(PRODUCER, { offers: { [ORDERS]: { events: { 'order-paid': { type: TYPE, ...event }, 'item-viewed': { type: 'shop.item-viewed', ...event } } } } });
  // billing uses order-paid, stock only item-viewed, crm is not bound, and ledger's model does not parse.
  const uses = (members: string[]) => ({ uses: { [ORDERS]: { events: Object.fromEntries(members.map((m) => [m, event])) } } });
  const billing = await installed('acme/billing', uses(['order-paid', 'item-viewed']));
  const stock = await installed('acme/stock', uses(['item-viewed']));
  await installed('acme/crm', uses(['order-paid']));
  const ledger = await installed('acme/ledger', { uses: { [ORDERS]: 5 } });
  for (const s of [billing, stock, ledger]) await host.admin.setPeerBinding(staff, t, s, PRODUCER, shop, [ORDERS]);

  expect(await dir().relaySubscribers(t, shop, PRODUCER, TYPE)).toEqual({
    caller: { state: 'ok', status: 'active' },
    subscribers: [{ app: 'acme/billing' }, { app: 'acme/ledger', unreadable: true }],
    types: { 'acme/billing': ['shop.item-viewed', TYPE] },
    offered: {
      'acme/billing': [
        { type: 'shop.item-viewed', contract: ORDERS, event: 'item-viewed' },
        { type: TYPE, contract: ORDERS, event: 'order-paid' },
      ],
    },
  });

  for (const slug of ['acme/second', 'acme/mixed']) {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t });
  }
  // The relay reaches the first install. The second install cannot subscribe it.
  await installed('acme/second', uses(['order-paid']));
  const second = await installed('acme/second', uses(['order-paid']));
  await host.admin.setPeerBinding(staff, t, second, PRODUCER, shop, [ORDERS]);
  expect((await dir().relaySubscribers(t, shop, PRODUCER, TYPE)).subscribers.map((s) => s.app)).not.toContain('acme/second');

  const mixed = await installed('acme/mixed', uses(['item-viewed']), {
    imports: imports(TYPE), importDelivery: [{ from: PRODUCER, type: TYPE, delivery: { attempts: 3, ordered: true } }],
  });
  await host.admin.setPeerBinding(staff, t, mixed, PRODUCER, shop, [ORDERS]);
  const paid = await dir().relaySubscribers(t, shop, PRODUCER, TYPE);
  const viewed = await dir().relaySubscribers(t, shop, PRODUCER, 'shop.item-viewed');
  expect(paid.subscribers).toContainEqual({ app: 'acme/mixed', delivery: { attempts: 3, ordered: true } });
  expect(paid.types?.['acme/mixed']).toEqual([TYPE, 'shop.item-viewed']);
  expect(viewed.types?.['acme/mixed']).toEqual(paid.types?.['acme/mixed']);
});

it("answers a named environment's caller with the same-paired environments bound to it for a contract, never an install (D-83, D-89)", async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const t = tenantId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `envuse-${t.toLowerCase()}`, name: 'Environment uses' });
  const ORDERS = '@env-shop/orders@1';
  const [SHOP, BILLING, CRM] = ['env-shop', 'env-billing', 'env-crm'];
  const event = { payload: { type: 'object' } };
  const uses = { uses: { [ORDERS]: { events: { 'order-paid': event } } } };
  const plantIn = async (vertical: string, model: unknown, extra: { kind?: string; slug?: string } = {}) => {
    const s = scopeId.parse(ulid());
    await dir().provisionScope(t, s, resolveScopeRecord({ tenantId: t, scopeId: s, vertical, ...extra }), new Date().toISOString());
    await host.admin.activateScope(staff, t, s);
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: vertical, version: `1.0.${version.toLowerCase()}`, manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `d-${version.toLowerCase()}`, manifestJson: JSON.stringify({ ...JSON.parse(manifest({})), model }),
    });
    await host.admin.bindScopeVersion(staff, t, s, version);
    return s;
  };
  const environment = async (vertical: string, name: string, model: unknown) => {
    const s = await plantIn(vertical, model, { kind: 'preview', slug: previewScopeSlug(vertical, name) });
    await host.admin.defineEnvironment(staff, { tenantId: t, vertical, name });
    return s;
  };
  for (const slug of [SHOP, BILLING, CRM]) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t });
  const offers = { offers: { [ORDERS]: { events: { 'order-paid': { type: TYPE, ...event } } } } };
  const shop = await plantIn(SHOP, offers);
  const shopStaging = await environment(SHOP, 'staging', offers);
  // Both installs are bound to shop's for the contract and use the type. billing's staging uses it too;
  // crm's staging runs a version that does not, so crm's production use must never stand in for it.
  for (const app of [BILLING, CRM]) await host.admin.setPeerBinding(staff, t, await plantIn(app, uses), SHOP, shop, [ORDERS]);
  await environment(BILLING, 'staging', uses);
  await environment(CRM, 'staging', {});
  const staging = { tenantId: t, vertical: SHOP, name: 'staging' };
  await host.admin.setEnvironmentEffects(staff, staging, 'own-connections');

  // Off (this pool sets no RECONCILE_OWNER, as production today): nothing would take a binding production
  // let go back from the environment, so the directory binds it for no contract, and says why.
  expect(await dir().relaySubscribers(t, shopStaging, SHOP, TYPE, { environments: true })).toEqual({
    caller: { state: 'ok', status: 'active' },
    subscribers: [],
    types: {},
    note: ENVIRONMENT_CONTRACT_BINDINGS_WAIT,
  });
  // On: the same directory's rows, read as a tenant whose reconciles run from its alarm.
  const read = (opts: { environments?: boolean; environmentBindings?: boolean }) =>
    runInDurableObject(dir(), (_i, state) => readRelaySubscribers(state.storage.sql, t, shopStaging, SHOP, TYPE, opts));
  expect(await read({ environments: true, environmentBindings: true })).toEqual({
    caller: { state: 'ok', status: 'active' },
    subscribers: [{ app: BILLING }],
    types: { [BILLING]: [TYPE] },
    offered: { [BILLING]: [{ type: TYPE, contract: ORDERS, event: 'order-paid' }] },
  });
  // A router that does not ask is answered as for every preview: nobody.
  expect(await dir().relaySubscribers(t, shopStaging, SHOP, TYPE)).toEqual({ caller: { state: 'not-primary', status: 'active' }, subscribers: [], types: {} });
});
