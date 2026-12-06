import { env } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { resolveScopeRecord, ulid } from '@substrat-run/kernel';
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
