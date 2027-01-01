import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { UNSAFE_allowAllChecker, runPlatformSweep, ulid, webCryptoSecretBox, type ConnectionLandingOptionsInput, type ModuleRegistration } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import {
  buildPermissionRegistry,
  connectionId,
  connectorConnectionSweepResult,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  verticalConnectorBindingKey,
  verticalConnectorDeclaration,
  type ConnectorCallRequest,
  type PermissionsInput,
  type PlatformActorId,
  type RoleDefinition,
  type TenantId,
  type VerticalConnectorDeclaration,
} from '@substrat-run/contracts';
import {
  connectorWebhookAddress,
  enterConnectorWebhook,
  receiveConnectorWebhook,
  relayConnectionUpsert,
  submitConnectCredentialForm,
  VerticalClient,
  verticalConnectorBinder,
  verticalConnectorSweeper,
  WebhookAdmission,
  type ConnectCredentialDeps,
  type VerticalConnectorDeps,
} from '../src/index.js';
import { heldVersion } from './held-manifest.js';

/**
 * `examples/connector-callbacks`: the app a person pushes to TEST to try D-100 (a provider's webhook, verified before the
 * app runs) and D-91 (a consent round). Its connectors and its module are copied under this package, so they resolve
 * the workspace's `vertical-host` and `kernel` and not the ones npm serves, and driven the way the platform drives
 * them: the declarations a push carries, then a signed call through the control plane's own ingress, landing one row
 * through the app's own operation, and a wrong one refused with nothing run. The route a person's button calls is
 * driven too: it asks the platform's form, which stores the connection, and the platform's own pass binds it.
 */
const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, '..', '..', '..', 'examples', 'connector-callbacks');
const SIGNING = 'a-signing-secret-of-the-trial';
const NOW = '2026-12-27T12:00:00.000Z';
const enc = new TextEncoder();

async function sign(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const delivery = async (body: string, secret = SIGNING) => new Headers({ 'x-hub-signature-256': `sha256=${await sign(secret, body)}`, 'x-github-event': 'push' });

interface Loaded {
  connectors: { declarations(): VerticalConnectorDeclaration[]; definition(p: string): { webhook?: { handle(ctx: unknown, d: unknown): Promise<{ scopes: { scopeId: string; land: unknown[] }[] }> } } | undefined };
  OAUTH_HOST: string;
}
let copy: string;
let loaded: Loaded;
let fixtureModule: ModuleRegistration;
let provision: { ROLES: RoleDefinition[]; permissions: PermissionsInput };
let mountRoutes: (app: Hono, routes: { stub: () => Promise<unknown>; nodeFor: () => unknown }) => void;

beforeAll(async () => {
  copy = mkdtempSync(join(here, 'callbacks-copy-'));
  for (const dir of ['spec', 'src']) {
    mkdirSync(join(copy, dir));
    for (const file of dir === 'spec' ? ['model.ts'] : ['connectors.ts', 'module.ts', 'provision.ts', 'routes.ts']) cpSync(join(fixture, dir, file), join(copy, dir, file));
  }
  // connectors.ts reads its provider host from the package.json beside src/, the one the deployed worker bundles too.
  writeFileSync(join(copy, 'package.json'), JSON.stringify({ substrat: { outbound: ['idp.trial.test'] } }));
  loaded = (await import(pathToFileURL(join(copy, 'src', 'connectors.ts')).href)) as Loaded;
  fixtureModule = ((await import(pathToFileURL(join(copy, 'src', 'module.ts')).href)) as { fixtureModule: ModuleRegistration }).fixtureModule;
  provision = (await import(pathToFileURL(join(copy, 'src', 'provision.ts')).href)) as typeof provision;
  mountRoutes = ((await import(pathToFileURL(join(copy, 'src', 'routes.ts')).href)) as { mountRoutes: typeof mountRoutes }).mountRoutes;
});
afterAll(() => {
  rmSync(copy, { recursive: true, force: true });
});

const hookDeclaration = () => verticalConnectorDeclaration.parse(loaded.connectors.declarations().find((d) => d.provider === 'fixture.hook'));

/** What the control plane runs the app's connector with, the app's own `handle` answering as its deployment would. */
const connectorDeps = (host: SqliteScopeHost, actor: PlatformActorId, tenant: TenantId, calls: ConnectorCallRequest[]): VerticalConnectorDeps => ({
  host,
  actor,
  now: () => NOW,
  resolve: async ({ scopeId: scope }) => ({
    declaration: hookDeclaration(),
    target: { deploymentRef: 'ref-serving', slug: 'connector-callbacks', tenantId: tenant, scopeId: scope, hosts: [] },
  }),
  call: async (_target, request) => {
    calls.push(request);
    if (request.role !== 'webhook') return { status: 200, body: { ok: true, result: { scopes: [], more: false }, state: [], uses: [] } };
    const out = await loaded.connectors.definition('fixture.hook')!.webhook!.handle({ bindings: request.bindings }, request.delivery);
    // The shape the connector runtime gives a `webhook` answer (vertical-host's runConnectorCall).
    const result = connectorConnectionSweepResult.parse({ scopes: out.scopes.map((s) => ({ scopeId: s.scopeId, land: s.land, state: [] })), more: false });
    return { status: 200, body: { ok: true, result, state: [], uses: [] } };
  },
});

describe('examples/connector-callbacks', () => {
  it('declares what a push carries: a github webhook whose secret goes nowhere, and an OAuth round against the host package.json lists', () => {
    const declared = loaded.connectors.declarations().map((d) => verticalConnectorDeclaration.parse(d));
    const hook = declared.find((d) => d.provider === 'fixture.hook')!;
    const idp = declared.find((d) => d.provider === 'fixture.idp')!;
    expect(hook.webhook).toEqual({ scheme: 'github', secretField: 'signingSecret' });
    expect(hook.fields.find((f) => f.key === 'signingSecret')).toMatchObject({ secret: true, sentTo: { hosts: [] } });
    expect(hook.grants).toEqual(['callbacks:land']);
    expect(loaded.OAUTH_HOST).toBe('idp.trial.test');
    expect(idp).toMatchObject({ credential: 'injected', oauth: { authorizeUrl: 'https://idp.trial.test/authorize', tokenUrl: 'https://idp.trial.test/token', accessField: 'accessToken' } });
    expect(idp.fields[0]).toMatchObject({ key: 'accessToken', sentTo: { hosts: ['idp.trial.test'] }, injectAs: { as: 'bearer' } });
  });

  describe('a signed call through the control plane ingress', () => {
    let dir: string;
    let host: SqliteScopeHost;
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const a = scopeId.parse(ulid());
    let id: string;
    let calls: ConnectorCallRequest[];

    const receive = async (body: string, headers: Headers) => receiveConnectorWebhook(connectorDeps(host, staff, t, calls), { connectionId: id, body: enc.encode(body), headers });
    const landed = async () => {
      const read = await (await host.getScope(staff as never, t, a)).invoke<{ deliveries: { id: string; event: string }[] }>('callbacks/read', {});
      return read.deliveries;
    };

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'connector-callbacks-'));
      host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
      host.registerModule(fixtureModule);
      await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
      await host.admin.grantEntitlement(staff, t, 'connector-callbacks');
      await host.admin.registerVertical(staff, { slug: 'connector-callbacks', name: 'Connector callbacks', source: 'builtin' });
      await host.provisionScope(staff, { tenantId: t, scopeId: a, jurisdiction: 'eu', vertical: 'connector-callbacks' });
      await host.admin.activateScope(staff, t, a);
      const cid = connectionId.parse(ulid());
      id = cid;
      await host.admin.createConnection(staff, { id: cid, tenantId: t, vertical: 'connector-callbacks', provider: 'fixture.hook', label: 'Fixture hook', scopes: [], secret: { signingSecret: SIGNING } });
      await host.admin.grantToConnection(staff, { connectionId: cid, permission: permissionKey.parse('callbacks:land'), node: { tenantId: t, scopeId: a }, grantedBy: staff });
      await host.admin.putConnectorState(cid, verticalConnectorBindingKey(a), { scopeId: a, operation: 'callbacks/land', permission: 'callbacks:land', options: {}, declared: {}, boundAt: NOW });
      calls = [];
    });
    afterAll(async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it('accepts a call signed with the typed secret, lands one row through the app, and lands it once when the provider repeats it', async () => {
      const body = '{"zen":"x"}';
      const ingress = await receive(body, await delivery(body));
      expect(ingress).toMatchObject({ status: 200, run: expect.any(Function) });
      expect(calls).toEqual([]); // the provider is answered before anything of the app runs
      expect(await ingress.run!()).toEqual({ landed: 1, failed: [] });
      expect(await landed()).toEqual([expect.objectContaining({ event: 'push', id: expect.stringMatching(/^sha256=[0-9a-f]{64}$/) })]);
      // The same signed bytes again: answered, nothing runs, nothing is landed twice.
      const again = await receive(body, await delivery(body));
      expect(again).toMatchObject({ status: 200 });
      expect(again.run).toBeUndefined();
      expect(await landed()).toHaveLength(1);
    });

    it('refuses a call signed with another secret, and one with no signature, with one 404 and nothing run', async () => {
      const before = calls.length;
      const rows = await landed(); // whatever the scope holds now: a refusal leaves it as it is
      expect(await receive('{"a":1}', await delivery('{"a":1}', 'some-other-secret'))).toMatchObject({ status: 404 });
      expect(await receive('{"a":2}', new Headers({ 'x-github-event': 'push' }))).toMatchObject({ status: 404 });
      expect(calls).toHaveLength(before);
      expect(await landed()).toEqual(rows);
    });
  });

  /**
   * The button's route, mounted as the worker mounts it, over the real host: it writes a `connect-credential` request
   * and answers the platform's form, which the control plane's own form handler stores. The app makes no up-call, and
   * nothing here binds for it. The landing is the module's own declaration, read off a published version as the pass reads it.
   */
  describe('the route that asks the platform to store the webhook connection', () => {
    const CONTROL_PLANE = 'https://control-plane.example.test';
    const PLATFORM_SECRET = 'a-platform-secret-of-the-trial-32b';
    let dir: string;
    let host: SqliteScopeHost;
    let client: VerticalClient;
    let calls: ConnectorCallRequest[];
    const BOX_KEY = new Uint8Array(32).fill(7);
    let upCalls: string[];
    const staff = platformActorId.parse(ulid());
    const person = principalId.parse(ulid());
    const t = tenantId.parse(ulid());
    const a = scopeId.parse(ulid());

    const landings = (): ConnectionLandingOptionsInput => ({
      read: (slug, versionId) => host.versionConnectionLandings(slug, versionId),
      binders: {},
      binderFor: () => verticalConnectorBinder(connectorDeps(host, staff, t, calls)),
    });
    /** The control plane's form, as its route runs it: the scope reached down through the platform surface, the value stored by the upsert core. */
    const form = (): ConnectCredentialDeps => ({
      host,
      actor: staff,
      clientFor: async () => client,
      pasteable: () => false,
      declarationOf: async () => ({ declaration: hookDeclaration() }),
      upsert: (body) => relayConnectionUpsert(host, staff, body, { declarationOf: async () => ({ declaration: hookDeclaration() }) }),
    });
    /** The button, then the person typing the secret into the page it opens, then the page's "Keep its id". */
    const press = async (signingSecret: string): Promise<string> => {
      const app = new Hono();
      mountRoutes(app, { stub: () => host.getScope(person, t, a), nodeFor: () => ({ tenantId: t, scopeId: a }) });
      const res = await app.request('/api/callbacks/hook', { method: 'POST' }, { CONTROL_PLANE_URL: CONTROL_PLANE });
      const answer = (await res.json()) as { step: string; url: string };
      expect({ status: res.status, step: answer.step }).toEqual({ status: 200, step: 'page' });
      expect(answer.url.startsWith(CONTROL_PLANE)).toBe(true);
      const requestId = decodeURIComponent(new URL(answer.url).pathname.split('/').at(-1)!);
      expect(await submitConnectCredentialForm(form(), { tenantId: t, scopeId: a, requestId }, new Map([['signingSecret', signingSecret]]))).toMatchObject({ kind: 'stored' });
      const kept = await (await host.getScope(person, t, a)).invoke<{ connectionId: string }>('callbacks/remember-connection', { provider: 'fixture.hook' });
      return kept.connectionId;
    };
    /** The platform's pass, with an app-defined connection's sweeper and binder as the control plane gives them. */
    const pass = () =>
      runPlatformSweep(host, {
        actor: staff,
        fetch: async () => { throw new Error('the pass reaches no provider here'); },
        sweepers: {},
        sweeperFor: (c) => verticalConnectorSweeper(connectorDeps(host, staff, t, calls), c),
        drainRetries: false,
        connectionLandings: landings(),
      });
    const read = async () => (await host.getScope(person, t, a)).invoke<{ hook: string | null; deliveries: { event: string }[] }>('callbacks/read', {});
    const bindings = async (id: string) => (await host.admin.listConnectorState(connectionId.parse(id), verticalConnectorBindingKey(a), { tenantId: t })).map((r) => r.value);
    const receive = async (id: string, body: string, secret: string) => {
      const ingress = await receiveConnectorWebhook(connectorDeps(host, staff, t, calls), { connectionId: id, body: enc.encode(body), headers: await delivery(body, secret) });
      return { status: ingress.status, ran: await ingress.run?.() };
    };

    beforeEach(async () => {
      dir = mkdtempSync(join(tmpdir(), 'connector-callbacks-route-'));
      calls = [];
      upCalls = [];
      // Any call the app makes out of its worker would land here; the form path makes none.
      vi.stubGlobal('fetch', async (input: unknown) => {
        upCalls.push(String(input));
        return new Response('no up-call is expected', { status: 500 });
      });
      host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
      host.registerModule(fixtureModule);
      await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
      await host.admin.grantEntitlement(staff, t, 'connector-callbacks');
      await host.admin.registerVertical(staff, { slug: 'connector-callbacks', name: 'Connector callbacks', source: 'builtin' });
      await host.provisionScope(staff, { tenantId: t, scopeId: a, jurisdiction: 'eu', vertical: 'connector-callbacks' });
      await host.admin.activateScope(staff, t, a);
      for (const role of provision.ROLES) await host.admin.defineRole(staff, t, role);
      await host.admin.assignRole(staff, { principalId: person, roleKey: 'operator', node: { tenantId: t, scopeId: a } });
      const id = ulid();
      await host.admin.publishVersion(staff, await heldVersion({
        id, verticalSlug: 'connector-callbacks', version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
        manifestJson: JSON.stringify({ registry: buildPermissionRegistry(provision.permissions) }),
      }));
      await host.admin.admitVersion(staff, id);
      await host.admin.bindScopeVersion(staff, t, a, id);
      // The platform's own way down into the app: the surface the control plane's form reaches the scope through.
      const surface = new Hono<{ Bindings: { PLATFORM_SECRET: string } }>();
      mountPlatformSurface<{ PLATFORM_SECRET: string }>(surface, {
        platformSecret: (env) => env.PLATFORM_SECRET,
        hostFor: () => host as unknown as VerticalScopeHost,
        roles: [],
        ownerRoleKey: 'operator',
      });
      client = new VerticalClient({
        fetch: ((input: RequestInfo, init?: RequestInit) => surface.request(input, init, { PLATFORM_SECRET })) as typeof fetch,
        platformSecret: PLATFORM_SECRET,
      });
    });
    afterEach(async () => {
      vi.unstubAllGlobals();
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it("stores the connection through the platform's form with no up-call, keeps its id, and lands a call once the platform's pass has bound it", async () => {
      const id = await press(SIGNING);
      expect(upCalls).toEqual([]);
      // The address the dashboard shows is one the platform's own route takes, for this connection.
      const address = await connectorWebhookAddress(connectorDeps(host, staff, t, calls), { boxKey: BOX_KEY, origin: CONTROL_PLANE }, connectionId.parse(id));
      const call = { boxKey: BOX_KEY, address: address!.split('/').at(-1), source: 'a', now: Date.now() };
      expect(await enterConnectorWebhook(new WebhookAdmission(), call)).toMatchObject({ connectionId: id });
      expect((await read()).hook).toBe(id);
      expect(await host.admin.listConnections(staff, { tenantId: t })).toEqual([expect.objectContaining({ id, provider: 'fixture.hook', ownerScopeId: null, createdBy: person })]);

      // Until the pass, a call is verified and lands nowhere: the README and the page say to wait for it.
      expect(await receive(id, '{"n":1}', SIGNING)).toEqual({ status: 200, ran: { landed: 0, failed: [] } });
      expect((await pass()).connectionLandings).toEqual({ granted: 0, bound: 1, failed: 0 }); // the store already gave the connection its declared key here
      expect(await receive(id, '{"n":2}', SIGNING)).toEqual({ status: 200, ran: { landed: 1, failed: [] } });
      expect((await read()).deliveries).toEqual([expect.objectContaining({ event: 'push' })]);
    });

    it('a second form replaces the secret of the same connection, which stays bound', async () => {
      const id = await press(SIGNING);
      await pass();
      const bound = await bindings(id);
      expect(bound).toEqual([expect.objectContaining({ scopeId: a, operation: 'callbacks/land', permission: 'callbacks:land' })]);

      expect(await press('another-signing-secret-of-the-trial')).toBe(id);
      expect((await host.admin.listConnections(staff, { tenantId: t })).map((c) => c.id)).toEqual([id]);
      expect((await read()).hook).toBe(id);
      expect(await bindings(id)).toEqual(bound);
      expect(upCalls).toEqual([]);
      // The new secret is the one in force, with no pass in between.
      expect(await receive(id, '{"n":1}', SIGNING)).toEqual({ status: 404, ran: undefined });
      expect(await receive(id, '{"n":1}', 'another-signing-secret-of-the-trial')).toEqual({ status: 200, ran: { landed: 1, failed: [] } });
    });
  });
});
