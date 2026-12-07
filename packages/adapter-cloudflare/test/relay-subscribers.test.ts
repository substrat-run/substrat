import { env } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { previewScopeSlug, resolveScopeRecord, ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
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
  ['acme/crm', { imports: imports(TYPE) }],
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
      id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g',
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

  // A router that does not ask is answered as for every preview: nobody.
  expect(await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE)).toEqual({ caller: { state: 'not-primary', status: 'active' }, subscribers: [] });
  // Asked: billing's staging, and not crm, whose pair is its qa; never billing's production.
  expect(await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE, { environments: true })).toEqual({
    caller: { state: 'ok', status: 'active' },
    subscribers: [{ app: 'acme/billing' }],
  });
  // Paired by name again, crm's staging is its pair, and imports.
  await host.admin.setEnvironmentPeerPair(staff, staging, 'acme/crm', null);
  expect((await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE, { environments: true })).subscribers).toEqual([{ app: 'acme/billing' }, { app: 'acme/crm' }]);
});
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
  const importing = async (slug: string, scope: string) => {
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: slug, version: '1.0.0', manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `d-${version.toLowerCase()}`, manifestJson: manifest({ imports: imports(TYPE) }),
    });
    await host.admin.bindScopeVersion(staff, t, scopeId.parse(scope), version);
  };
  // shop's staging calls. billing's production and staging both import; crm's qa imports, and so does its
  // staging, but shop's staging is paired with crm's qa.
  const shopStaging = await environment(PRODUCER, 'staging');
  await importing('acme/billing', await plantIn('acme/billing'));
  await importing('acme/billing', await environment('acme/billing', 'staging'));
  await importing('acme/crm', await environment('acme/crm', 'qa'));
  await importing('acme/crm', await environment('acme/crm', 'staging'));
  await host.admin.setEnvironmentPeerPair(staff, { tenantId: t, vertical: PRODUCER, name: 'staging' }, 'acme/crm', 'qa');

  // A router that does not ask is answered as for every preview: nobody.
  expect(await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE)).toEqual({ caller: { state: 'not-primary', status: 'active' }, subscribers: [] });
  const asked = await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE, { environments: true });
  expect(asked).toEqual({ caller: { state: 'ok', status: 'active' }, subscribers: [{ app: 'acme/billing' }, { app: 'acme/crm' }] });
  // crm's pair is its qa: with qa's import gone crm is no subscriber, though its staging still imports.
  const qaVersion = ulid();
  await host.admin.publishVersion(staff, {
    id: qaVersion, verticalSlug: 'acme/crm', version: '1.0.1', manifestDigest: `m-${qaVersion}`, permissionDigest: 'p', migrationDigest: 'g',
    deploymentRef: `d-${qaVersion.toLowerCase()}`, manifestJson: manifest({}),
  });
  const crmQa = (await host.admin.listEnvironments(staff, t, 'acme/crm')).find((e) => e.name === 'qa')!.scopeIds[0]!;
  await host.admin.bindScopeVersion(staff, t, crmQa, qaVersion);
  expect((await dir().relaySubscribers(t, shopStaging, PRODUCER, TYPE, { environments: true })).subscribers).toEqual([{ app: 'acme/billing' }]);
});
