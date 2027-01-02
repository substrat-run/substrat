import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { bindPlanimaScope, listPlanimaBindings, unbindPlanimaScope } from '@substrat-run/connector-planima';
import { testOperations } from '@substrat-run/contract-tests';
import {
  CONNECTION_BIND_KIND,
  CONNECTION_UNBIND_KIND,
  PAYMENT_METHOD_ENTITLEMENT,
  PEER_INVOKE_KIND,
  SEND_EMAIL_KIND,
  SET_PAYMENT_STANDING_KIND,
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
} from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type ConnectionBinder, type ModuleRegistration } from '@substrat-run/kernel';
import {
  archiveScopeHandler,
  connectionBindingOptions,
  drainScopePlatformRequests,
  relayConnectionBind,
  relayConnectionUnbind,
  relayWriteIntentHandlers,
  setEntitlementsHandler,
  setPaymentStandingHandler,
  type PlatformRequestHandler,
  type VerticalClient,
} from '../src/index.js';
import { connectionBindingDoor } from '../src/first-party-connections.js';
import { heldVersion } from './held-manifest.js';

/**
 * A backup taken while a request waited, restored in place after the request ran. The scope keeps what became of it,
 * so the next drain runs nothing twice and puts no older setting back over a newer one.
 */
const APP = 'acme/manager';
const LAND = permissionKey.parse('plan:record');
const staff = platformActorId.parse(ulid());
const person = principalId.parse(ulid());
const t = tenantId.parse(ulid());
const customer = tenantId.parse(ulid());
const app = scopeId.parse(ulid());
const sibling = scopeId.parse(ulid());
const customerScope = scopeId.parse(ulid());
const conn = connectionId.parse(ulid());

const asking: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@acme/manager', version: '1.0.0', kernelContract: '^0.0.1', permissions: [], events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [], entitlementKey: 'manager',
  }),
  migrations: [],
  ...testOperations({
    'manager/ask': async (ctx, raw) => ctx.requestPlatform(raw as { kind: string; payload: unknown }),
  }),
};

const binder: ConnectionBinder = {
  list: (h, row) => listPlanimaBindings(connectionBindingDoor(h, row.id).state),
  bind: (h, row, target) => bindPlanimaScope(connectionBindingDoor(h, row.id), target as Parameters<typeof bindPlanimaScope>[1]),
  bindBeforeGrant: (h, row, target) => bindPlanimaScope(connectionBindingDoor(h, row.id), { ...(target as Parameters<typeof bindPlanimaScope>[1]), grantPreflighted: true }),
  options: (raw) => connectionBindingOptions('planima').parse(raw ?? {}),
  unbind: (h, row, s) => unbindPlanimaScope(connectionBindingDoor(h, row.id).state, s),
};

let dir: string;
let host: SqliteScopeHost;
let handlers: Record<string, PlatformRequestHandler>;
const landings = () => ({ proven: true, landings: { read: (slug: string, v: string) => host.versionConnectionLandings(slug, v), binders: { planima: binder } } });
const body = { tenantId: t, scopeId: app, connectionId: conn };
const bind = () => relayConnectionBind(host, staff, { ...body, options: { horizonYears: 10 }, boundBy: person }, landings());
const unbind = () => relayConnectionUnbind(host, staff, { ...body, unboundBy: person }, landings());

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-restored-settings-'));
  host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
  host.registerModule(asking);
  const admin = host.admin;
  await admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  await admin.registerVertical(staff, { slug: APP, name: 'Manager', source: 'cli', ownerTenant: t, entitlements: ['flows', 'vault'] });
  await admin.setVerticalTenantProvisioner(staff, APP, true);
  await admin.grantEntitlement(staff, t, 'manager');
  await admin.createTenant(staff, { id: customer, slug: 'tenant-b', name: 'B', provisionedByTenant: t });
  await host.provisionScope(staff, { tenantId: customer, scopeId: customerScope, vertical: 'managed' });
  await admin.activateScope(staff, customer, customerScope);
  for (const s of [app, sibling]) {
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: APP });
    await admin.activateScope(staff, t, s);
  }
  const version = ulid();
  await admin.publishVersion(staff, await heldVersion({
    id: version, verticalSlug: APP, version: `1.0.${version.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    manifestJson: JSON.stringify({
      registry: {
        permissions: [{ key: LAND, description: 'land a plan', declaredBy: ['@acme/manager'] }],
        roles: [],
        entityGrants: [],
        connections: [{ provider: 'planima', operation: 'manager/land', permission: LAND, bind: 'on-request', declaredBy: ['@acme/manager'] }],
      },
    }),
  }));
  await admin.admitVersion(staff, version);
  await admin.bindScopeVersion(staff, t, app, version);
  await admin.createConnection(staff, { id: conn, tenantId: t, vertical: APP, provider: 'planima', label: 'own', secret: { token: 'tok' }, ownerScopeId: app });
  const resolved = { reconcileInstance: async (i: { scopeId: string }) => ({ tenantId: customer, scopeId: i.scopeId, repaired: false }) } as unknown as VerticalClient;
  handlers = {
    'set-entitlements': setEntitlementsHandler({ askEarlierMajors: null, host, actor: staff, resolveVerticalForScope: async () => resolved }),
    'archive-scope': archiveScopeHandler({ host, actor: staff }),
    [SET_PAYMENT_STANDING_KIND]: setPaymentStandingHandler({ admin, actor: staff, billingApp: APP }),
    ...relayWriteIntentHandlers({
      bind: (i: object) => relayConnectionBind(host, staff, i, landings()),
      unbind: (i: object) => relayConnectionUnbind(host, staff, i, landings()),
    } as unknown as Parameters<typeof relayWriteIntentHandlers>[0]),
  };
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

const drain = () =>
  drainScopePlatformRequests(
    host as unknown as VerticalClient,
    { tenantId: t, scopeId: app, vertical: APP, scope: { kind: 'app', forkedFrom: null }, lifecycle: { scope: 'active', tenant: 'active' } },
    handlers,
  );
const plans = async () => (await host.admin.listEntitlements(staff, customer)).map((e) => `${e.entitlementKey}:${e.plan}`);
const card = async () => (await host.admin.listEntitlements(staff, customer)).some((e) => e.entitlementKey === PAYMENT_METHOD_ENTITLEMENT);
const bound = async () => (await binder.list(host, { id: conn } as never)).length > 0;
const features = (key: string, plan: string) => ({ tenantId: customer, authScopeId: customerScope, plan, entitlements: [{ key, plan }] });

it.each([
  {
    name: 'a feature moved to another plan',
    kind: 'set-entitlements', payload: features('flows', 'free'), ran: ['flows:free'],
    newer: () => host.admin.grantEntitlement(staff, customer, 'flows', { plan: 'pro' }), now: ['flows:pro'], read: plans,
  },
  {
    name: 'a feature taken away',
    kind: 'set-entitlements', payload: features('flows', 'pro'), ran: ['flows:pro'],
    newer: () => host.admin.revokeEntitlement(staff, customer, 'flows'), now: [], read: plans,
  },
  {
    name: 'a card added',
    kind: SET_PAYMENT_STANDING_KIND, payload: { tenantId: customer, hasCard: false }, ran: false,
    newer: () => host.admin.grantEntitlement(staff, customer, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: null }), now: true, read: card,
  },
  {
    name: 'an app unarchived',
    kind: 'archive-scope', payload: { scopeId: sibling }, ran: 'archived',
    newer: () => host.admin.unarchiveScope(staff, t, sibling), now: 'active', read: async () => (await host.admin.getScopeRecord(staff, t, sibling))?.status,
  },
  { name: 'a connection unbound', kind: CONNECTION_BIND_KIND, payload: { connectionId: conn, options: { horizonYears: 10 } }, ran: true, newer: unbind, now: false, read: bound },
  { name: 'a connection bound', before: bind, kind: CONNECTION_UNBIND_KIND, payload: { connectionId: conn }, ran: false, newer: bind, now: true, read: bound },
])('$name since the backup stays so when the restored request is drained', async ({ before, kind, payload, ran, newer, now, read }: {
  before?: () => Promise<unknown>; kind: string; payload: unknown; ran: unknown; newer: () => Promise<unknown>; now: unknown; read: () => Promise<unknown>;
}) => {
  await before?.();
  await (await host.getScope(person, t, app)).invoke('manager/ask', { kind, payload });
  const backup = await host.admin.exportScope(staff, t, app);
  expect(await drain()).toMatchObject({ drained: 1, done: 1 });
  expect(await read()).toEqual(ran);
  await newer();
  expect(await read()).toEqual(now);
  await host.restoreScope(staff, t, app, backup);
  await drain();
  expect(await read()).toEqual(now);
});

it.each([
  { kind: SEND_EMAIL_KIND, payload: { to: 'ada@example.com', subject: 'Hej', html: '<p>Hej</p>', text: 'Hej' } },
  { kind: PEER_INVOKE_KIND, payload: { vertical: 'target', operation: 'target/write', input: {} } },
  { kind: 'connector:acme', payload: { invoice: 1 } },
])('a $kind request that ran before the restore is not handed out again', async ({ kind, payload }) => {
  const ran: string[] = [];
  handlers[kind] = async (_ctx, request) => {
    ran.push(request.id);
    return { status: 'done' };
  };
  const id = await (await host.getScope(person, t, app)).invoke('manager/ask', { kind, payload });
  const backup = await host.admin.exportScope(staff, t, app);
  await drain();
  await host.restoreScope(staff, t, app, backup);
  await drain();
  expect(ran).toEqual([id]);
});
