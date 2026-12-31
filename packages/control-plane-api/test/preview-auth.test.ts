import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { runPlatformSweep, ulid, webCryptoSecretBox, type SecretBox } from '@substrat-run/kernel';
import {
  usesInstallerSetup,
  MCP_RESOURCES_CONFIG_PREFIX,
  PREVIEW_CLIENT_PATH,
  SHARED_ISSUER_CONFIG_KEY,
  mcpResourceOf,
  oidcCallbackUrl,
  platformActorId,
  previewClientCheck,
  previewClientMint,
  previewClientRetire,
  scopeId,
  tenantId,
  type PreviewAuth,
  type SeededPersona,
  type ScopeDumpTable,
  type ScopeId,
  type TenantId,
  WORLD_BUILD_FAILED,
  WORLD_BUILD_NONE,
  WORLD_BUILD_RUNNING,
} from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  retireClientsOfReapedScope,
  firstBuilderAuth,
  mintPushToken,
  pushActorFor,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
} from '../src/index.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { environmentSettingKind } from '../src/api.js';
import { heldVersion } from './held-manifest.js';

/**
 * A preview's own login, over HTTP (#1704).
 *
 * Every property the issue and its decisions name, each with the twin that would pass if it
 * were broken:
 *
 *   - a preview of an app that signs in at a team auth-server gets a `substrat:auth` naming
 *     ITS OWN client, delivered into the PR version's own config store;
 *   - prod's client is never read, written or taught the preview's callback;
 *   - the reap deletes the preview's client, and a failed or partial create leaks none;
 *   - the issuer that signs the preview in mints for the preview's MCP endpoint too, from
 *     create until the reap, and prod's registration is never touched;
 *   - nothing is minted on a callback match alone, at another tenant's issuer, at a fork of an
 *     issuer, or where two issuers claim the app;
 *   - an issuer that predates the routes reads as "redeploy", never as "external";
 *   - an external issuer's preview says what to register, and that no login was delivered;
 *   - concurrent pushes: an older push never deletes a newer push's client, a push whose
 *     version was re-bound never retires, and a vanished client is retried, not reported;
 *   - the secret appears in no output, admin-log row or ops-failure row;
 *   - only whoever may create the preview triggers any of it.
 *
 * The issuer is a faithful fake of `demos/auth-server`'s three routes and its resources
 * delivery, speaking through the REAL `VerticalClient` (so the skew handling under test is the
 * shipped one) and parsing every request with the contract's own schemas. The issuer's real
 * implementation is proven against the same schemas in its own package, on node and on workerd.
 */

const staff = platformActorId.parse(ulid());
const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
const BUILDER_HEADER = 'x-test-builder';

const APP = 'acme/desk';
const PARENT_HOST = 'desk-acme.global.substrat.run';
const PREVIEW_HOST = (tag: string) => `desk-acme--${tag}.global.substrat.run`;
const PARENT_MCP = mcpResourceOf(`https://${PARENT_HOST}`);
const PREVIEW_MCP = (tag: string) => mcpResourceOf(`https://${PREVIEW_HOST(tag)}`);

// ── the fake issuer deployment: one per auth-server vertical, every install one instance ──

interface FakeClient {
  redirectUris: string[];
  postLogout: string[];
  /** Stored as the real issuer stores it — never the secret itself. */
  secretHash: string;
  disabled: boolean;
  preview?: string;
  generation?: number;
}

interface FakeInstance {
  tenantId: string;
  /** Apps the PLATFORM bound here (#1619 / #1670). */
  bindings: Set<string>;
  clients: Map<string, FakeClient>;
  /** The resource registry (#1619): identifier → the scope whose delivery owns it. */
  resources: Map<string, string>;
}

class FakeIssuers {
  readonly instances = new Map<string, FakeInstance>();
  readonly calls: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  /** Answer every preview-client path as a deployment built before them would. */
  predates = false;
  /** Fail the next call to `path` with this status. */
  failNext = new Map<string, number>();
  /** Awaited when a mint arrives, before the client exists. */
  beforeMint: (() => Promise<void>) | null = null;
  /** Awaited just after a mint lands, before it answers — to interleave pushes. */
  afterMint: ((clientId: string, body: Record<string, unknown>) => Promise<void>) | null = null;
  /** Awaited just before a retire runs. */
  beforeRetire: ((body: Record<string, unknown>) => Promise<void>) | null = null;
  /** Awaited after a check answers — before the caller can mint. */
  afterCheck: (() => Promise<void>) | null = null;
  /** Awaited when a configure delivery arrives, before it applies. */
  beforeConfigure: ((body: Record<string, unknown>) => Promise<void>) | null = null;
  private gen = 0;
  private n = 0;

  install(
    scope: string,
    tenant: string,
    opts: { bind?: string[]; clients?: Record<string, string[]>; resources?: Record<string, string> } = {},
  ): void {
    const clients = new Map<string, FakeClient>();
    for (const [id, uris] of Object.entries(opts.clients ?? {})) {
      clients.set(id, { redirectUris: uris, postLogout: [], secretHash: `hash-${id}`, disabled: false });
    }
    const resources = new Map(Object.entries(opts.resources ?? {}));
    this.instances.set(scope, { tenantId: tenant, bindings: new Set(opts.bind ?? []), clients, resources });
  }

  /** The identifiers registered for `owner` at `scope` — what this issuer would mint for. */
  registered(scope: string, owner: string): string[] {
    return [...(this.instances.get(scope)?.resources ?? [])]
      .filter(([, o]) => o === owner)
      .map(([identifier]) => identifier);
  }

  /**
   * The platform's `/internal/configure`, as `demos/auth-server/src/resources.ts` applies a
   * resources entry: the owner's whole set. Operator-owned rows are not modelled.
   */
  private configure(inst: FakeInstance, entries: Array<{ key: string; value: string }>): void {
    for (const { key, value } of entries) {
      if (!key.startsWith(MCP_RESOURCES_CONFIG_PREFIX)) continue;
      const owner = key.slice(MCP_RESOURCES_CONFIG_PREFIX.length);
      const wanted = new Set(value === '' ? [] : (JSON.parse(value) as string[]));
      for (const [identifier, o] of [...inst.resources]) if (o === owner && !wanted.has(identifier)) inst.resources.delete(identifier);
      for (const identifier of wanted) inst.resources.set(identifier, owner);
    }
  }

  tagged(scope: string, preview: string): string[] {
    return [...(this.instances.get(scope)?.clients ?? new Map<string, FakeClient>())]
      .filter(([, c]) => c.preview === preview)
      .map(([id]) => id);
  }

  readonly fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = (init?.body ? JSON.parse(String(init.body)) : {}) as Record<string, unknown>;
    this.calls.push({ method, path: url.pathname, body });
    const json = (status: number, value: unknown) =>
      new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    // `/internal/configure` predates the preview-client routes (#1619), so even a deployment
    // built before those takes it.
    const isConfigure = url.pathname === '/internal/configure';
    if (!isConfigure && (!url.pathname.startsWith(PREVIEW_CLIENT_PATH) || this.predates)) {
      return json(501, { error: `auth-server does not implement ${method} ${url.pathname}` });
    }
    const fail = this.failNext.get(`${method} ${url.pathname}`);
    if (fail) {
      this.failNext.delete(`${method} ${url.pathname}`);
      return json(fail, { error: `injected ${fail}` });
    }
    const inst = this.instances.get(String(body.scopeId));
    if (!inst || inst.tenantId !== body.tenantId) return json(403, { error: 'not an issuer of that tenant' });
    if (isConfigure) {
      if (this.beforeConfigure) await this.beforeConfigure(body);
      this.configure(inst, body.entries as Array<{ key: string; value: string }>);
      return json(200, { applied: (body.entries as unknown[]).length });
    }
    const claims = (b: { parentScopeId: string; parentRedirectUris: string[] }) =>
      inst.bindings.has(b.parentScopeId) &&
      [...inst.clients.values()].some((c) => !c.disabled && c.redirectUris.some((u) => b.parentRedirectUris.includes(u)));

    if (url.pathname === `${PREVIEW_CLIENT_PATH}/check`) {
      const claimed = claims(previewClientCheck.parse(body));
      if (this.afterCheck) await this.afterCheck();
      return json(200, { claimed });
    }
    if (method === 'POST') {
      const b = previewClientMint.parse(body);
      if (this.beforeMint) await this.beforeMint();
      if (!claims(b)) return json(409, { error: 'does not sign in that scope' });
      if (b.parentRedirectUris.includes(b.redirectUri) || b.parentRedirectUris.includes(b.postLogoutRedirectUri)) {
        return json(400, { error: 'never the parent' });
      }
      const clientId = `preview-client-${++this.n}`;
      const clientSecret = `SECRET-${ulid()}`;
      const generation = ++this.gen;
      inst.clients.set(clientId, {
        redirectUris: [b.redirectUri],
        postLogout: [b.postLogoutRedirectUri],
        secretHash: `hash-of-${clientSecret.length}`,
        disabled: false,
        preview: b.previewScopeId,
        generation,
      });
      if (this.afterMint) await this.afterMint(clientId, body);
      return json(201, { clientId, clientSecret, generation });
    }
    const b = previewClientRetire.parse(body);
    if (this.beforeRetire) await this.beforeRetire(body);
    const rows = [...inst.clients].filter(([, c]) => c.preview === b.previewScopeId).map(([id, c]) => ({ id, g: c.generation! }));
    let targets = rows;
    let kept: boolean | null = null;
    let superseded = false;
    if (b.only) targets = rows.filter((r) => r.id === b.only);
    else if (b.keep) {
      const k = rows.find((r) => r.id === b.keep);
      kept = k !== undefined;
      targets = k ? rows.filter((r) => r.g < k.g) : [];
      superseded = k ? rows.some((r) => r.g > k.g) : false;
    }
    for (const t of targets) inst.clients.delete(t.id);
    return json(200, { deleted: targets.map((t) => t.id), kept, superseded });
  }) as typeof fetch;
}

// ── the vertical being previewed: one deployment (and so one config store) per version ──

class AppDeployments {
  /** version → scope → delivered config. */
  readonly stores = new Map<string, Map<string, Record<string, string>>>();
  readonly deliveries: Array<{ version: string; scopeId: string; keys: string[] }> = [];
  /** Throw from the next delivery into `version`. */
  failDelivery = new Set<string>();
  /** Awaited inside a delivery, after it landed. */
  duringDelivery: ((version: string) => Promise<void>) | null = null;
  readonly clients = new Map<string, VerticalClient>();
  /** #3108: the sample world each version declares; null, none. */
  world: SeededPersona[] | null = [{ sub: 'dev|anna', name: 'Anna', email: 'anna@example.test', role: 'admin' }];
  readonly seeds: Array<{ version: string; scopeId: string; build: boolean; keepWorld?: true }> = [];
  /** Thrown from the next seeding, as a deployment whose world build did not finish answers. */
  seedFails: ControlPlaneError[] = [];
  /** #4322: the service accounts every version's record holds; null, a version from before the question. */
  accounts: Record<string, string> | null = {};
  /** #4322: every source answers its accounts with a 500, as a broken production version does. */
  accountsFail = false;
  readonly accountReads: string[] = [];
  readonly carried: Array<{ version: string; scopeId: string; accounts: Record<string, string> | null }> = [];

  client(version: string): VerticalClient {
    const existing = this.clients.get(version);
    if (existing) return existing;
    const c = {
      exportScope: async (): Promise<ScopeDumpTable[]> => [
        { name: 't', ddl: 'CREATE TABLE t(id TEXT)', columns: ['id'], rows: [['a']] },
      ],
      restoreScope: async (_t: string, _s: string, tables: ScopeDumpTable[]) => ({ tables: tables.length }),
      deleteScope: async () => {},
      configureInstance: async (input: { scopeId: string; entries: Array<{ key: string; value: string }>; remove?: string[] }) => {
        if (this.failDelivery.delete(version)) throw new Error('vertical refused configure: 400');
        const store = this.stores.get(version) ?? new Map<string, Record<string, string>>();
        this.stores.set(version, store);
        const cfg = store.get(input.scopeId) ?? {};
        for (const e of input.entries) cfg[e.key] = e.value;
        for (const key of input.remove ?? []) delete cfg[key];
        store.set(input.scopeId, cfg);
        this.deliveries.push({ version, scopeId: input.scopeId, keys: input.entries.map((e) => e.key) });
        if (this.duringDelivery) await this.duringDelivery(version);
        return { enforces: [], removed: input.remove ?? [] };
      },
      seedWorld: async (input: { scopeId: string; build: boolean; keepWorld?: true }) => {
        this.seeds.push({ version, scopeId: input.scopeId, build: input.build, ...(input.keepWorld ? { keepWorld: input.keepWorld } : {}) });
        const fail = this.seedFails.shift();
        if (fail) throw fail;
        if (!this.world) throw new ControlPlaneError(501, 'this deployment declares no sample world');
        return this.world;
      },
      serviceAccounts: async (input: { scopeId: string }) => {
        this.accountReads.push(input.scopeId);
        if (this.accountsFail) throw new ControlPlaneError(500, 'app refused service-accounts: 500');
        return this.accounts;
      },
      carryServiceAccounts: async (input: { scopeId: string; accounts: Record<string, string> | null }) => {
        this.carried.push({ version, scopeId: input.scopeId, accounts: input.accounts });
        return { missing: input.accounts ? [] : ['widget'] };
      },
      readPreviewConfig: async (input: { scopeId: string; keys: string[] }) => {
        const config = this.stores.get(version)?.get(input.scopeId) ?? {};
        return input.keys.flatMap((key) => Object.hasOwn(config, key) ? [{ key, value: config[key]! }] : []);
      },
    } as unknown as VerticalClient;
    this.clients.set(version, c);
    return c;
  }

  auth(version: string, scope: string): { mode: string; issuer: string; clientId: string; clientSecret: string } | undefined {
    const raw = this.stores.get(version)?.get(scope)?.['substrat:auth'];
    return raw ? JSON.parse(raw) : undefined;
  }
}

/** A gate one side of an interleaving waits on and the other opens. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

let dir: string;
let host: SqliteScopeHost;
let issuers: FakeIssuers;
let deployments: AppDeployments;
let app: ReturnType<typeof createControlPlaneApi>;
let tenant: TenantId;
let prod: ScopeId;
let issuerScope: ScopeId;
let versions: string[];
const PROD_CLIENT = 'prod-client';

async function world(): Promise<void> {
  tenant = tenantId.parse(ulid());
  await host.admin.createTenant(staff, { id: tenant, slug: 'acme', name: 'Acme' });
  await host.admin.registerVertical(staff, { slug: APP, name: 'Desk', source: 'cli', ownerTenant: tenant });
  versions = [];
  for (const v of ['1.0.0', '1.0.1', '1.0.2', '1.0.3']) {
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: APP, version: v, manifestDigest: `m-${v}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    });
    await host.admin.admitVersion(staff, id);
    versions.push(id);
  }
  prod = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: tenant, scopeId: prod, vertical: APP, name: 'Desk' });
  await host.admin.activateScope(staff, tenant, prod);
  await host.admin.bindScopeVersion(staff, tenant, prod, versions[0]!);
  await host.admin.bindHostname(staff, { hostname: PARENT_HOST, tenantId: tenant, scopeId: prod, surface: 'app', region: null, canonical: true });

  // The team's auth server: an install of a vertical that provides `oidc-issuer`, holding
  // prod's client, the platform's binding for prod, and prod's MCP endpoint as the dashboard
  // registered it at install.
  if (!(await host.admin.listVerticals(staff)).some((v) => v.slug === 'auth-server')) {
    await host.admin.registerVertical(staff, { slug: 'auth-server', name: 'Auth Server', source: 'builtin', ownerTenant: null, provides: ['oidc-issuer'] });
  }
  issuerScope = await issuerInstall(tenant, 'auth-acme.global.substrat.run');
  issuers.install(issuerScope, tenant, {
    bind: [prod],
    clients: { [PROD_CLIENT]: [oidcCallbackUrl(PARENT_HOST)] },
    resources: { [PARENT_MCP]: prod },
  });
}

/** Every configure delivery the platform made to any issuer. */
const configures = () => issuers.calls.filter((c) => c.path === '/internal/configure');

async function issuerInstall(t: TenantId, hostname: string): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'auth-server' });
  await host.admin.activateScope(staff, t, s);
  await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
  return s;
}

function api(extra: Partial<Parameters<typeof createControlPlaneApi>[0]> = {}) {
  return createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    verticals: { 'auth-server': new VerticalClient({ fetch: issuers.fetch, platformSecret: 'test' }) },
    resolveVerticalVersion: async (slug, versionId) => (slug === APP ? deployments.client(versionId) : undefined),
    platformBaseDomains: ['global.substrat.run'],
    provisionRetryDelaysMs: [],
    ...extra,
  });
}

interface Created {
  scopeId: ScopeId;
  hostname: string;
  versionId: string;
  reused: boolean;
  auth: PreviewAuth;
  notes: string[];
}

const create = (body: Record<string, unknown>, headers: Record<string, string> = asStaff) =>
  app.request(`/verticals/${encodeURIComponent(APP)}/previews`, { method: 'POST', headers, body: JSON.stringify(body) });

async function created(body: Record<string, unknown>): Promise<Created & { text: string }> {
  const res = await create(body);
  const text = await res.text();
  expect(res.status, text).toBeLessThan(300);
  return { ...(JSON.parse(text) as Created), text };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-preview-auth-'));
  host = new SqliteScopeHost({ dir });
  issuers = new FakeIssuers();
  deployments = new AppDeployments();
  await world();
  app = api();
});

afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('a preview of an app on a team auth server gets its own login (#1704)', () => {
  it('delivers a substrat:auth naming the preview’s OWN client into the PR version’s store — and prod’s client is untouched', async () => {
    const prodBefore = JSON.stringify(issuers.instances.get(issuerScope)!.clients.get(PROD_CLIENT));
    const out = await created({ tag: 'pr-7', versionId: versions[1] });

    expect(out.auth.status).toBe('wired');
    expect(out.auth.issuer).toBe('https://auth-acme.global.substrat.run');
    expect(out.auth.callbackUrl).toBe(oidcCallbackUrl(PREVIEW_HOST('pr-7')));
    const [minted] = issuers.tagged(issuerScope, out.scopeId);
    expect(out.auth.clientId).toBe(minted);
    expect(minted).not.toBe(PROD_CLIENT);

    const delivered = deployments.auth(versions[1]!, out.scopeId)!;
    expect(delivered).toMatchObject({ mode: 'oidc', issuer: 'https://auth-acme.global.substrat.run', clientId: minted });
    expect(delivered.clientSecret).toMatch(/^SECRET-/);
    expect(deployments.stores.get(versions[1]!)!.get(out.scopeId)![SHARED_ISSUER_CONFIG_KEY]).toBe('true');

    // Its URIs are the preview's and nothing else; prod's client row is exactly as it was.
    const c = issuers.instances.get(issuerScope)!.clients.get(minted!)!;
    expect(c.redirectUris).toEqual([oidcCallbackUrl(PREVIEW_HOST('pr-7'))]);
    expect(c.postLogout).toEqual([`https://${PREVIEW_HOST('pr-7')}/`]);
    expect(JSON.stringify(issuers.instances.get(issuerScope)!.clients.get(PROD_CLIENT))).toBe(prodBefore);
    // Nothing was delivered anywhere but the preview.
    expect(deployments.deliveries.every((d) => d.scopeId === out.scopeId)).toBe(true);
  });

  it('the secret reaches the preview’s store and nowhere else — not the output, the admin log, or an ops-failure row', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    const secret = deployments.auth(versions[1]!, out.scopeId)!.clientSecret;
    expect(out.text).not.toContain(secret);
    expect(out.text).not.toContain('SECRET-');
    const log = JSON.stringify(await host.admin.auditLog(staff, { limit: 500 }));
    expect(log).not.toContain(secret);
    // A failing create records a row; it names no secret either.
    deployments.failDelivery.add(versions[2]!);
    const failed = await create({ tag: 'pr-7', versionId: versions[2] });
    expect(failed.status).toBe(502);
    const failures = JSON.stringify(await host.admin.listOpsFailures(staff, { limit: 50 }));
    expect(failures).toContain('NO working login');
    expect(failures).not.toContain('SECRET-');
    expect(JSON.stringify(await host.admin.auditLog(staff, { limit: 500 }))).not.toContain('SECRET-');
  });

  it('every push re-wires the login into ITS version’s empty store and removes the client before it', async () => {
    const first = await created({ tag: 'pr-7', versionId: versions[1] });
    const [a] = issuers.tagged(issuerScope, first.scopeId);
    const again = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(again.reused).toBe(true);
    expect(again.scopeId).toBe(first.scopeId);
    const tagged = issuers.tagged(issuerScope, first.scopeId);
    expect(tagged).toHaveLength(1);
    expect(tagged[0]).not.toBe(a);
    expect(deployments.auth(versions[2]!, first.scopeId)!.clientId).toBe(tagged[0]);
    expect(again.auth.status).toBe('wired');
  });

  it('--refresh never leaks the old preview’s client and never leaves the fresh one without a login', async () => {
    const first = await created({ tag: 'pr-7', versionId: versions[1] });
    const fresh = await created({ tag: 'pr-7', versionId: versions[2], refresh: true });
    expect(fresh.scopeId).not.toBe(first.scopeId);
    expect(issuers.tagged(issuerScope, first.scopeId)).toEqual([]);
    expect(issuers.tagged(issuerScope, fresh.scopeId)).toHaveLength(1);
    expect(deployments.auth(versions[2]!, fresh.scopeId)!.clientId).toBe(issuers.tagged(issuerScope, fresh.scopeId)[0]);
  });

  it('the list names every preview’s callback', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    const rows = (await (await app.request(`/verticals/${encodeURIComponent(APP)}/previews`, { headers: asStaff })).json()) as Array<{
      scopeId: string;
      callbackUrl: string | null;
    }>;
    expect(rows.find((r) => r.scopeId === out.scopeId)?.callbackUrl).toBe(oidcCallbackUrl(PREVIEW_HOST('pr-7')));
  });
});

async function publishSettingsVersion(label: string, settings: Array<{ key: string; description: string; secret: boolean; previewCarry?: boolean }>): Promise<string> {
  const id = ulid();
  // One held migration set for every one of these, so a serve into a named environment changes none.
  await host.admin.publishVersion(staff, await heldVersion({
    id, verticalSlug: APP, version: label, manifestDigest: `m-${label}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    manifestJson: JSON.stringify({
      version: label, entry: 'worker.ts', compatibilityDate: '2026-01-01', envSpec: settings,
      digests: { manifest: `m-${label}`, permission: 'p', migration: 'g' },
    }),
  }));
  await host.admin.admitVersion(staff, id);
  return id;
}

it('carries only declared non-secret Env values from the parent on each preview push', async () => {
  const settings = [
    { key: 'THEME', description: 'Display theme', secret: false, previewCarry: true },
    { key: 'REGION', description: 'Region', secret: false },
    { key: 'API_KEY', description: 'Credential', secret: true },
  ];
  const sourceVersion = await publishSettingsVersion('1.0.4', settings);
  await host.admin.bindScopeVersion(staff, tenant, prod, sourceVersion);
  deployments.stores.set(sourceVersion, new Map([[prod, { THEME: 'dark', REGION: 'north', API_KEY: 'private' }]]));
  const firstVersion = await publishSettingsVersion('1.1.0', settings);
  const secondVersion = await publishSettingsVersion('1.1.1', settings);
  const first = await created({ tag: 'pr-7', versionId: firstVersion });
  const second = await created({ tag: 'pr-7', versionId: secondVersion });
  expect(second.scopeId).toBe(first.scopeId);
  for (const version of [firstVersion, secondVersion]) {
    const config = deployments.stores.get(version)?.get(first.scopeId);
    expect(config?.THEME).toBe('dark');
    expect(config).not.toHaveProperty('REGION');
    expect(config).not.toHaveProperty('API_KEY');
  }
});

it('reserves the issuer administrator password across named environment writes and serves', () => {
  const manifest = JSON.stringify({ envSpec: [
    { key: 'ADMIN_PASSWORD', description: 'Setup', secret: true },
    { key: 'THEME', description: 'Theme', secret: false },
  ] });
  for (const slug of ['auth-server', 'private/auth-server']) {
    const issuer = usesInstallerSetup(slug, ['oidc-issuer'], [{ key: 'ADMIN_EMAIL' }, { key: 'ADMIN_PASSWORD' }]);
    expect(environmentSettingKind(manifest, 'ADMIN_PASSWORD', issuer)).toMatchObject({ refused: expect.stringContaining('ADMIN_PASSWORD') });
    expect(environmentSettingKind(manifest, 'THEME', issuer)).toBe('plain');
  }
  expect(environmentSettingKind(manifest, 'ADMIN_PASSWORD', usesInstallerSetup('private/auth-server'))).toBe('secret');
});

it("delivers a named environment's own settings at once and on every serve, over production's carried value (D-83, #3530)", async () => {
  const settings = [
    { key: 'THEME', description: 'Display theme', secret: false, previewCarry: true },
    { key: 'REGION', description: 'Region', secret: false },
    { key: 'API_KEY', description: 'Credential', secret: true },
  ];
  const sourceVersion = await publishSettingsVersion('1.0.4', settings);
  await host.admin.bindScopeVersion(staff, tenant, prod, sourceVersion);
  deployments.stores.set(sourceVersion, new Map([[prod, { THEME: 'dark', REGION: 'north' }]]));
  const [v1, v2, v3, v4] = [
    await publishSettingsVersion('1.1.0', settings), await publishSettingsVersion('1.1.1', settings),
    await publishSettingsVersion('1.1.2', settings), await publishSettingsVersion('1.1.3', settings),
  ];
  const env = await created({ tag: 'staging', versionId: v1, ttlHours: null });
  const base = `/verticals/${encodeURIComponent(APP)}/environments`;
  expect((await app.request(base, { method: 'POST', headers: asStaff, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
  const put = (key: string, value: string) =>
    app.request(`${base}/staging/settings/${key}`, { method: 'PUT', headers: asStaff, body: JSON.stringify({ value }) });

  // Delivered at once into the version the environment serves; an undeclared key is refused.
  expect(await (await put('THEME', 'light')).json()).toEqual({ name: 'staging', key: 'THEME', set: true, changed: true, delivered: true });
  expect(deployments.stores.get(v1)?.get(env.scopeId)?.THEME).toBe('light');
  expect((await put('NOT_DECLARED', 'x')).status).toBe(400);
  expect((await put('REGION', 'south')).status).toBe(200);

  // The next serve delivers them again, after the carry, so the environment's own value wins.
  await created({ tag: 'staging', versionId: v2, ttlHours: null });
  expect(deployments.stores.get(v2)?.get(env.scopeId)).toEqual(expect.objectContaining({ THEME: 'light', REGION: 'south' }));
  expect(deployments.stores.get(v2)?.get(env.scopeId)).not.toHaveProperty('API_KEY');
  expect(deployments.stores.get(sourceVersion)?.get(prod)).toEqual({ THEME: 'dark', REGION: 'north' });

  const remove = async (key: string) =>
    (await app.request(`${base}/staging/settings/${key}`, { method: 'DELETE', headers: asStaff })).json() as Promise<Record<string, unknown>>;
  // Taken away, a key the app carries from production gets production's value at once.
  expect(await remove('THEME')).toEqual({ name: 'staging', key: 'THEME', set: false, changed: true, removedFromApp: true, fromProduction: true });
  expect(deployments.stores.get(v2)?.get(env.scopeId)?.THEME).toBe('dark');

  // Any other key is removed. A delivery that fails is said, and asking again tries the app again.
  const v2Client = deployments.client(v2) as unknown as { configureInstance: (i: unknown) => Promise<unknown> };
  const delivering = v2Client.configureInstance;
  v2Client.configureInstance = async () => { throw new ControlPlaneError(503, 'deployment unavailable'); };
  expect(await remove('REGION')).toMatchObject({ changed: true, removedFromApp: false, note: expect.stringContaining('still holds') });
  expect(deployments.stores.get(v2)?.get(env.scopeId)?.REGION).toBe('south');
  v2Client.configureInstance = delivering;
  expect(await remove('REGION')).toEqual({ name: 'staging', key: 'REGION', set: false, changed: false, removedFromApp: true });
  expect(deployments.stores.get(v2)?.get(env.scopeId)).not.toHaveProperty('REGION');

  // Removed while a serve is delivering: the serve does not deliver it again.
  expect((await put('REGION', 'east')).status).toBe(200);
  let removing: Promise<unknown> | null = null;
  deployments.duringDelivery = async (version) => {
    if (version !== v3 || removing) return;
    removing = remove('REGION');
    await removing;
  };
  await created({ tag: 'staging', versionId: v3, ttlHours: null });
  deployments.duringDelivery = null;
  expect(removing).not.toBeNull();
  expect(deployments.stores.get(v3)?.get(env.scopeId)).toEqual(expect.objectContaining({ THEME: 'dark' }));
  expect(deployments.stores.get(v3)?.get(env.scopeId)).not.toHaveProperty('REGION');

  // Removed after the serve read its settings, before its delivery stores them: the serve takes it off again.
  expect((await put('REGION', 'east')).status).toBe(200);
  const v4Client = deployments.client(v4) as unknown as { configureInstance: (i: { entries: Array<{ key: string }> }) => Promise<unknown> };
  const storing = v4Client.configureInstance;
  let late: Promise<unknown> | null = null;
  v4Client.configureInstance = async (input) => {
    if (!late && input.entries.some((e) => e.key === 'REGION')) {
      late = remove('REGION');
      await late;
    }
    return storing(input);
  };
  await created({ tag: 'staging', versionId: v4, ttlHours: null });
  v4Client.configureInstance = storing;
  expect(late).not.toBeNull();
  expect(deployments.stores.get(v4)?.get(env.scopeId)).not.toHaveProperty('REGION');

  // Removed while a save delivers it, before the delivery stores: the save takes it off again and is not called delivered.
  type Configure = (i: { entries: Array<{ key: string }>; remove?: string[] }) => Promise<unknown>;
  const before = (first: (input: Parameters<Configure>[0]) => Promise<unknown> | null) => {
    (v4Client as unknown as { configureInstance: Configure }).configureInstance = async (input) => {
      const step = first(input);
      if (step) await step;
      return storing(input);
    };
  };
  let racing: Promise<unknown> | null = null;
  before((input) => (racing || !input.entries.some((e) => e.key === 'REGION') ? null : (racing = remove('REGION'))));
  expect(await (await put('REGION', 'north')).json()).toMatchObject({ delivered: false, note: expect.stringContaining('taken off the running app again') });
  expect(deployments.stores.get(v4)?.get(env.scopeId)).not.toHaveProperty('REGION');

  // Set again while a removal is delivered, before it stores: the removal hands the new value back.
  let saving: Promise<unknown> | null = null;
  before((input) => (saving || !input.remove?.includes('REGION') ? null : (saving = put('REGION', 'west'))));
  expect(await remove('REGION')).toMatchObject({ set: true, removedFromApp: false, note: expect.stringContaining('the running app has it') });
  v4Client.configureInstance = storing;
  expect(deployments.stores.get(v4)?.get(env.scopeId)?.REGION).toBe('west');
});

it("gives an environment production's value for a removed key only where both versions carry it (D-83)", async () => {
  const carried = [{ key: 'THEME', description: 'Display theme', secret: false, previewCarry: true }];
  const own = [{ key: 'THEME', description: 'Display theme', secret: false }];
  const base = `/verticals/${encodeURIComponent(APP)}/environments`;
  for (const [i, [tag, source, served]] of ([['alpha', own, carried], ['beta', carried, own]] as const).entries()) {
    const sourceVersion = await publishSettingsVersion(`1.4.${i}`, [...source]);
    await host.admin.bindScopeVersion(staff, tenant, prod, sourceVersion);
    deployments.stores.set(sourceVersion, new Map([[prod, { THEME: 'dark' }]]));
    const version = await publishSettingsVersion(`1.5.${i}`, [...served]);
    const env = await created({ tag, versionId: version, ttlHours: null });
    expect((await app.request(base, { method: 'POST', headers: asStaff, body: JSON.stringify({ name: tag }) })).status).toBe(201);
    expect((await app.request(`${base}/${tag}/settings/THEME`, { method: 'PUT', headers: asStaff, body: JSON.stringify({ value: 'light' }) })).status).toBe(200);
    expect(await (await app.request(`${base}/${tag}/settings/THEME`, { method: 'DELETE', headers: asStaff })).json())
      .toEqual({ name: tag, key: 'THEME', set: false, changed: true, removedFromApp: true });
    expect(deployments.stores.get(version)?.get(env.scopeId)).not.toHaveProperty('THEME');
  }
});

it("seals a named environment's own secret, delivers it at once and on every serve, and answers it to nobody (D-83, #3530)", async () => {
  const settings = [
    { key: 'API_KEY', description: 'Credential', secret: true },
    { key: 'LATER_SECRET', description: 'Plain at first', secret: false },
  ];
  const [v1, v2, v3] = [
    await publishSettingsVersion('1.1.0', settings), await publishSettingsVersion('1.1.1', settings),
    await publishSettingsVersion('1.1.2', settings.map((s) => ({ ...s, secret: !s.secret }))),
  ];
  const env = await created({ tag: 'staging', versionId: v1, ttlHours: null });
  const base = `/verticals/${encodeURIComponent(APP)}/environments`;
  expect((await app.request(base, { method: 'POST', headers: asStaff, body: JSON.stringify({ name: 'staging' }) })).status).toBe(201);
  const put = (key: string, body: unknown) => app.request(`${base}/staging/settings/${key}`, { method: 'PUT', headers: asStaff, body: JSON.stringify(body) });
  const listed = async () => (await (await app.request(base, { headers: asStaff })).json() as { name: string; secrets?: string[] }[]).find((e) => e.name === 'staging');
  const held = (version: string) => deployments.stores.get(version)?.get(env.scopeId);

  // A host with no seal key refuses it, and stores and delivers nothing.
  expect((await put('API_KEY', { value: 'SECRET-one' })).status).toBe(503);
  expect(await listed()).not.toHaveProperty('secrets');
  expect(held(v1)).not.toHaveProperty('API_KEY');

  const box = (fill: number) => webCryptoSecretBox('k', new Uint8Array(32).fill(fill));
  const reopen = async (secretBox: SecretBox) => {
    await host.close();
    host = new SqliteScopeHost({ dir, secretBox });
    app = api();
  };
  await reopen(box(7));
  // Written on a command line, where the shell keeps it: refused before anything is stored.
  expect((await put('API_KEY', { value: 'SECRET-typed', secret: false })).status).toBe(400);
  expect(await listed()).not.toHaveProperty('secrets');

  expect(await (await put('API_KEY', { value: 'SECRET-one' })).json()).toEqual({ name: 'staging', key: 'API_KEY', set: true, changed: true, secret: true, delivered: true });
  expect(held(v1)?.API_KEY).toBe('SECRET-one');
  expect((await put('LATER_SECRET', { value: 'plain-once' })).status).toBe(200);
  expect(await listed()).toMatchObject({ secrets: ['API_KEY'] });

  await created({ tag: 'staging', versionId: v2, ttlHours: null });
  expect(held(v2)).toMatchObject({ API_KEY: 'SECRET-one', LATER_SECRET: 'plain-once' });
  // A version that declares the kinds the other way: the sealed one is delivered, the plain one waits to be set again.
  await created({ tag: 'staging', versionId: v3, ttlHours: null });
  expect(held(v3)).toMatchObject({ API_KEY: 'SECRET-one' });
  expect(held(v3)).not.toHaveProperty('LATER_SECRET');

  // Under another key the serve says which secret it could not open.
  await reopen(box(8));
  const failed = await app.request(`/verticals/${encodeURIComponent(APP)}/previews`, { method: 'POST', headers: asStaff, body: JSON.stringify({ tag: 'staging', versionId: v2, ttlHours: null }) });
  expect(failed.status).toBe(503);
  expect(await failed.text()).toContain("'API_KEY'");
  await reopen(box(7));

  const removed = await (await app.request(`${base}/staging/settings/API_KEY`, { method: 'DELETE', headers: asStaff })).json();
  expect(removed).toEqual({ name: 'staging', key: 'API_KEY', set: false, changed: true, secret: true, removedFromApp: true });
  // The serve refused above left the environment on v2, which is where the removal is delivered.
  expect(held(v2)).not.toHaveProperty('API_KEY');
  // A deployment that does not confirm the removal: the answer says the running app still holds it.
  const plain = deployments.client(v2) as unknown as { configureInstance: (i: unknown) => Promise<unknown> };
  const confirming = plain.configureInstance;
  plain.configureInstance = async (i) => { await confirming(i); return { enforces: [] }; };
  expect((await put('API_KEY', { value: 'SECRET-two' })).status).toBe(200);
  const kept = await (await app.request(`${base}/staging/settings/API_KEY`, { method: 'DELETE', headers: asStaff })).json();
  expect(kept).toMatchObject({ removedFromApp: false, note: expect.stringMatching(/still holds the 'API_KEY'/) });
  plain.configureInstance = confirming;
  expect(JSON.stringify([await listed(), removed, kept, await host.admin.auditLog(staff, { limit: 500 })])).not.toContain('SECRET-');
});

describe("the app's service accounts on a preview (#4322)", () => {
  const WIDGET = ulid();

  it('hands every push the accounts the source recorded, and never its settings', async () => {
    deployments.accounts = { widget: WIDGET };
    const first = await created({ tag: 'pr-7', versionId: versions[1] });
    await created({ tag: 'pr-7', versionId: versions[2] });
    expect(deployments.carried).toEqual([versions[1], versions[2]].map((version) => ({ version, scopeId: first.scopeId, accounts: { widget: WIDGET } })));
    expect(deployments.accountReads).toEqual([prod, prod]);
    expect(first.notes.join(' ')).not.toContain('Service accounts');
  });

  it('says so when the source cannot say which accounts it has', async () => {
    deployments.accounts = null;
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(deployments.carried).toMatchObject([{ accounts: null }]);
    expect(out.notes).toContainEqual(expect.stringMatching(/^Service accounts: .*widget/));
  });

  it('still delivers the login when the source fails to answer', async () => {
    const first = await created({ tag: 'pr-7', versionId: versions[1] });
    deployments.accountsFail = true;
    const again = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(again.auth.status).toBe('wired');
    expect(deployments.auth(versions[2]!, first.scopeId)).toBeDefined();
    expect(deployments.carried.at(-1)).toMatchObject({ version: versions[2], accounts: null });
    expect(again.notes).toContainEqual(expect.stringMatching(/^Service accounts: .*widget/));
  });

  it('gives a clean room, which has no source, none to carry', async () => {
    deployments.accounts = { widget: WIDGET };
    await created({ tag: 'pr-8', versionId: versions[1], empty: true });
    expect(deployments.accountReads).toEqual([]);
    expect(deployments.carried).toMatchObject([{ accounts: {} }]);
  });
});

it('requires the source version to declare a carried setting non-secret and opted in', async () => {
  const sourceVersion = await publishSettingsVersion('1.0.4', [
    { key: 'THEME', description: 'Display theme', secret: true },
  ]);
  await host.admin.bindScopeVersion(staff, tenant, prod, sourceVersion);
  deployments.stores.set(sourceVersion, new Map([[prod, { THEME: 'dark' }]]));
  const incomingVersion = await publishSettingsVersion('1.1.0', [
    { key: 'THEME', description: 'Display theme', secret: false, previewCarry: true },
  ]);
  const preview = await created({ tag: 'pr-7', versionId: incomingVersion });
  expect(deployments.stores.get(incomingVersion)?.get(preview.scopeId)).not.toHaveProperty('THEME');
});

describe('the reap deletes the preview’s client (#1704)', () => {
  it('DELETE removes the preview’s clients and MCP registration before the preview, and prod’s survive', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(issuers.tagged(issuerScope, out.scopeId)).toHaveLength(1);
    const del = await app.request(`/verticals/${encodeURIComponent(APP)}/previews/pr-7`, { method: 'DELETE', headers: asStaff });
    expect(del.status).toBe(200);
    expect(issuers.tagged(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.instances.get(issuerScope)!.clients.has(PROD_CLIENT)).toBe(true);
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, prod)).toEqual([PARENT_MCP]);
  });

  it('a reap whose client delete fails keeps the preview, so the retry still finds it', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    issuers.failNext.set(`DELETE ${PREVIEW_CLIENT_PATH}`, 503);
    const failed = await app.request(`/verticals/${encodeURIComponent(APP)}/previews/pr-7`, { method: 'DELETE', headers: asStaff });
    expect(failed.ok).toBe(false);
    expect(await host.admin.getScopeRecord(staff, tenant, out.scopeId)).toBeDefined();
    const retried = await app.request(`/verticals/${encodeURIComponent(APP)}/previews/pr-7`, { method: 'DELETE', headers: asStaff });
    expect(retried.status).toBe(200);
    expect(issuers.tagged(issuerScope, out.scopeId)).toEqual([]);
    expect(await host.admin.getScopeRecord(staff, tenant, out.scopeId)).toBeUndefined();
  });
});

describe('the expiry sweep retires an expired preview’s client too (#1704)', () => {
  it('as apps/control-plane composes it: the preview’s client and MCP registration go with it, a snapshot is left alone', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1], ttlHours: 1 });
    await host.admin.setScopeExpiresAt(staff, tenant, out.scopeId, new Date(Date.now() - 1000).toISOString());
    const issuerClient = new VerticalClient({ fetch: issuers.fetch, platformSecret: 'test' });
    const deps = { admin: host.admin, actor: staff, issuerClient: async () => issuerClient };
    const report = await runPlatformSweep(host, {
      actor: staff,
      drainRetries: false,
      deleteSnapshotFn: async (t, s) => {
        await retireClientsOfReapedScope(deps, await host.admin.getScopeRecord(staff, t, s));
        await host.deleteSnapshot(staff, t, s);
      },
    });
    expect(report.snapshotsReaped).toBeGreaterThanOrEqual(1);
    expect(issuers.tagged(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.instances.get(issuerScope)!.clients.has(PROD_CLIENT)).toBe(true);
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, prod)).toEqual([PARENT_MCP]);
    // Anything that is not a preview fork has no client to retire, and is never asked about.
    const before = issuers.calls.length;
    expect(await retireClientsOfReapedScope(deps, (await host.admin.getScopeRecord(staff, tenant, prod))!)).toEqual([]);
    expect(await retireClientsOfReapedScope(deps, undefined)).toEqual([]);
    expect(issuers.calls.length).toBe(before);
  });
});

describe('a preview’s MCP endpoint is registered where its login is (#1704)', () => {
  it('create registers it at the issuer that signs the preview in, keyed by the preview — prod’s registration untouched', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(out.auth.status).toBe('wired');
    // What the issuer will now mint for: the preview's endpoint, owned by the PREVIEW's key.
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
    expect(issuers.registered(issuerScope, prod)).toEqual([PARENT_MCP]);
    // One delivery, to the issuer's own (tenant, scope), naming no other app's key.
    expect(configures()).toEqual([
      {
        method: 'POST',
        path: '/internal/configure',
        body: {
          tenantId: tenant,
          scopeId: issuerScope,
          entries: [{ key: `${MCP_RESOURCES_CONFIG_PREFIX}${out.scopeId}`, value: JSON.stringify([PREVIEW_MCP('pr-7')]) }],
        },
      },
    ]);
    expect(out.auth.note).toContain(`MCP: ${PREVIEW_MCP('pr-7')} registered there`);
  });

  it('registers every hostname the preview actively answers on, as the dashboard counts them — never a pending one', async () => {
    const first = await created({ tag: 'pr-7', versionId: versions[1] });
    const bind = (hostname: string) =>
      host.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: first.scopeId, surface: 'app', region: null, canonical: false });
    await bind('desk-acme--pr-7.alt.example');
    await host.admin.setHostnameStatus(staff, 'desk-acme--pr-7.alt.example', 'active');
    await bind('desk-acme--pr-7.pending.example');
    await created({ tag: 'pr-7', versionId: versions[2] });
    expect(issuers.registered(issuerScope, first.scopeId).sort()).toEqual(
      [PREVIEW_MCP('pr-7'), mcpResourceOf('https://desk-acme--pr-7.alt.example')].sort(),
    );
  });

  it('every push re-asserts the same set, and --refresh moves it to the fresh preview', async () => {
    const first = await created({ tag: 'pr-7', versionId: versions[1] });
    const again = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(again.reused).toBe(true);
    expect(configures()).toHaveLength(2);
    expect(issuers.registered(issuerScope, first.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);

    const fresh = await created({ tag: 'pr-7', versionId: versions[3], refresh: true });
    expect(issuers.registered(issuerScope, first.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, fresh.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
    expect(issuers.registered(issuerScope, prod)).toEqual([PARENT_MCP]);
  });

  it('a reap whose un-registration fails keeps the preview, and its clients, so the retry still finds both', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    issuers.failNext.set('POST /internal/configure', 503);
    const failed = await app.request(`/verticals/${encodeURIComponent(APP)}/previews/pr-7`, { method: 'DELETE', headers: asStaff });
    expect(failed.ok).toBe(false);
    expect(await host.admin.getScopeRecord(staff, tenant, out.scopeId)).toBeDefined();
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
    // Cleared BEFORE retired: a registration never outlives the clients that make the issuer
    // read the preview as one (`claimsParent`), even when the clear is what failed.
    expect(issuers.tagged(issuerScope, out.scopeId)).toHaveLength(1);
    const retried = await app.request(`/verticals/${encodeURIComponent(APP)}/previews/pr-7`, { method: 'DELETE', headers: asStaff });
    expect(retried.status).toBe(200);
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.tagged(issuerScope, out.scopeId)).toEqual([]);
  });

  it('a registration that fails once is retried like the delivery beside it', async () => {
    app = api({ provisionRetryDelaysMs: [0] });
    issuers.failNext.set('POST /internal/configure', 503);
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
    expect(out.auth.note).toContain(`MCP: ${PREVIEW_MCP('pr-7')} registered there`);
  });

  it('a registration that fails does not fail the login — the note says so, and the next push registers it', async () => {
    issuers.failNext.set('POST /internal/configure', 503);
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(out.auth.status).toBe('wired');
    expect(deployments.auth(versions[1]!, out.scopeId)!.clientId).toBe(out.auth.clientId);
    expect(out.auth.note).toContain("the preview's endpoint could not be registered there");
    expect(out.auth.note).toContain('invalid_target');
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([]);

    await created({ tag: 'pr-7', versionId: versions[2] });
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
  });

});

/**
 * The real reap racing a push (#1704): the DELETE route's own `reapPreview`, which keeps the
 * preview's row until its last step, `deleteSnapshot`. Each test holds that last step until
 * the push has answered, so the push meets the row still there — the case a row-only look
 * cannot tell from a live preview.
 */
describe('a reap racing a push leaves nothing at the issuer (#1704)', () => {
  const del = () => app.request(`/verticals/${encodeURIComponent(APP)}/previews/pr-7`, { method: 'DELETE', headers: asStaff });

  /** Hold the reap's `deleteSnapshot` until released; `reached` resolves when the reap gets there. */
  function holdRowDelete(): { reached: Promise<void>; release: () => void; restore: () => void } {
    const reached = gate();
    const release = gate();
    const original = host.deleteSnapshot.bind(host);
    host.deleteSnapshot = async (...args) => {
      reached.open();
      await release.wait;
      return original(...args);
    };
    return { reached: reached.wait, release: release.open, restore: () => (host.deleteSnapshot = original) };
  }

  it('archives the preview before its first issuer call, and clears before it retires', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    let statusAtFirstCall: string | undefined;
    issuers.beforeConfigure = async () => {
      statusAtFirstCall ??= (await host.admin.getScopeRecord(staff, tenant, out.scopeId))?.status;
    };
    const from = issuers.calls.length;
    expect((await del()).status).toBe(200);
    expect(statusAtFirstCall).toBe('archived');
    expect(issuers.calls.slice(from).map((c) => c.method)).toEqual(['POST', 'DELETE']);
  });

  it('a reap whose issuer step lands between a push’s mint and its next look: the push removes nothing it keeps', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    const rowDelete = holdRowDelete();
    const minted = gate();
    const resume = gate();
    let stalled = false;
    issuers.afterMint = async () => {
      if (stalled) return;
      stalled = true;
      minted.open();
      await resume.wait;
    };
    try {
      const push = create({ tag: 'pr-7', versionId: versions[2] });
      await minted.wait;
      const reap = del();
      await rowDelete.reached; // the reap's issuer step is done; its row is still there
      resume.open();
      const pushed = (await (await push).json()) as Created;
      expect(pushed.auth.status).toBe('superseded');
      rowDelete.release();
      expect((await reap).status).toBe(200);
    } finally {
      rowDelete.restore();
    }
    expect(await host.admin.getScopeRecord(staff, tenant, base.scopeId)).toBeUndefined();
    expect(issuers.registered(issuerScope, base.scopeId)).toEqual([]);
    expect(issuers.tagged(issuerScope, base.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, prod)).toEqual([PARENT_MCP]);
    expect(issuers.instances.get(issuerScope)!.clients.has(PROD_CLIENT)).toBe(true);
  });

  it('a push whose registration lands after the reap’s clear removes it itself, registration first', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    const rowDelete = holdRowDelete();
    const registering = gate();
    const resume = gate();
    let stalled = false;
    issuers.beforeConfigure = async (body) => {
      const [entry] = body.entries as Array<{ key: string; value: string }>;
      if (stalled || entry?.value === '') return;
      stalled = true;
      registering.open();
      await resume.wait;
    };
    let from = 0;
    try {
      const push = create({ tag: 'pr-7', versionId: versions[2] });
      await registering.wait;
      const reap = del();
      await rowDelete.reached; // the reap cleared and retired; this push's registration is next
      from = issuers.calls.length;
      resume.open();
      expect(((await (await push).json()) as Created).auth.status).toBe('superseded');
      rowDelete.release();
      expect((await reap).status).toBe(200);
    } finally {
      rowDelete.restore();
    }
    expect(issuers.registered(issuerScope, base.scopeId)).toEqual([]);
    expect(issuers.tagged(issuerScope, base.scopeId)).toEqual([]);
    // After its own late registration, the push cleared before it retired.
    const own = issuers.calls.slice(from + 1);
    const clear = own.findIndex((c) => c.path === '/internal/configure');
    const retireAll = own.findIndex((c) => c.method === 'DELETE' && !c.body.keep && !c.body.only);
    expect(clear).toBeGreaterThanOrEqual(0);
    expect(clear).toBeLessThan(retireAll);
  });

  it('a push that registers and retires between the reap’s clear and its retire is caught by its last look', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    const rowDelete = holdRowDelete();
    const pushRegistering = gate();
    const resumePush = gate();
    const reapRetiring = gate();
    const resumeReap = gate();
    let pushStalled = false;
    let reapStalled = false;
    issuers.beforeConfigure = async (body) => {
      const [entry] = body.entries as Array<{ key: string; value: string }>;
      if (pushStalled || entry?.value === '') return;
      pushStalled = true;
      pushRegistering.open();
      await resumePush.wait;
    };
    issuers.beforeRetire = async (body) => {
      if (reapStalled || body.keep || body.only) return;
      reapStalled = true; // the reap's own retire, after its clear
      reapRetiring.open();
      await resumeReap.wait;
    };
    try {
      const push = create({ tag: 'pr-7', versionId: versions[2] });
      await pushRegistering.wait; // past its look after the delivery
      const reap = del();
      await reapRetiring.wait; // archived and cleared; its retire is held
      resumePush.open(); // registers after that clear, and keeps its own client
      expect(((await (await push).json()) as Created).auth.status).toBe('superseded');
      resumeReap.open();
      await rowDelete.reached;
      rowDelete.release();
      expect((await reap).status).toBe(200);
    } finally {
      rowDelete.restore();
    }
    expect(issuers.registered(issuerScope, base.scopeId)).toEqual([]);
    expect(issuers.tagged(issuerScope, base.scopeId)).toEqual([]);
  });

  it('a push’s LAST attempt that loses its client to a reap looks before it gives up, and removes what it left', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    const rowDelete = holdRowDelete();
    // Attempts 1 and 2 lose their kept client as to a same-version sibling; attempt 3 loses it to the reap.
    let keeps = 0;
    issuers.beforeRetire = async (body) => {
      if (body.keep && ++keeps <= 2) issuers.instances.get(issuerScope)!.clients.delete(String(body.keep));
    };
    const registering = gate();
    const resume = gate();
    let registrations = 0;
    issuers.beforeConfigure = async (body) => {
      const [entry] = body.entries as Array<{ key: string; value: string }>;
      if (entry?.value === '' || ++registrations !== 3) return;
      registering.open();
      await resume.wait;
    };
    try {
      const push = create({ tag: 'pr-7', versionId: versions[2] });
      await registering.wait; // the third attempt, past its looks, about to register
      const reap = del();
      await rowDelete.reached;
      resume.open();
      expect(((await (await push).json()) as Created).auth.status).toBe('superseded');
      rowDelete.release();
      expect((await reap).status).toBe(200);
    } finally {
      rowDelete.restore();
    }
    expect(issuers.registered(issuerScope, base.scopeId)).toEqual([]);
    expect(issuers.tagged(issuerScope, base.scopeId)).toEqual([]);
  });

  it('a push whose own clear fails after the reap keeps its client, so the registration never outlives it', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    const rowDelete = holdRowDelete();
    const minting = gate();
    const resume = gate();
    let held = false;
    issuers.beforeMint = async () => {
      if (held) return;
      held = true;
      minting.open();
      await resume.wait;
    };
    try {
      const push = create({ tag: 'pr-7', versionId: versions[2] });
      await minting.wait; // past its first look; its client does not exist yet
      const reap = del();
      await rowDelete.reached; // the reap archived, cleared and retired before the client existed
      issuers.failNext.set('POST /internal/configure', 503); // the push's own clear
      resume.open();
      const res = await push;
      expect(res.status).toBe(502);
      expect(((await res.json()) as { error: string }).error).toContain('its client was kept');
      rowDelete.release();
      expect((await reap).status).toBe(200);
    } finally {
      rowDelete.restore();
    }
    expect(issuers.tagged(issuerScope, base.scopeId)).toHaveLength(1);
  });

  it('a push’s LAST attempt that a newer push re-bound past answers superseded, as the loop does — never "no login"', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    let keeps = 0;
    issuers.beforeRetire = async (body) => {
      if (!body.keep) return;
      keeps += 1;
      // Every attempt loses its kept client; before the third, a newer push re-binds the preview.
      if (keeps === 3) await host.admin.bindScopeVersion(staff, tenant, base.scopeId, versions[3]!);
      if (keeps <= 3) issuers.instances.get(issuerScope)!.clients.delete(String(body.keep));
    };
    const out = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(keeps).toBe(3);
    expect(out.auth.status).toBe('superseded');
  });

  /** A push to preview A held inside its registration — a set read while A still held its hostname. */
  async function staleRegistration() {
    const a = await created({ tag: 'pr-7', versionId: versions[1] });
    const registering = gate();
    const resume = gate();
    let stalled = false;
    issuers.beforeConfigure = async (body) => {
      const [entry] = body.entries as Array<{ key: string; value: string }>;
      if (stalled || entry?.value === '' || entry?.key !== `${MCP_RESOURCES_CONFIG_PREFIX}${a.scopeId}`) return;
      stalled = true;
      registering.open();
      await resume.wait;
    };
    const push = create({ tag: 'pr-7', versionId: versions[2] });
    await registering.wait;
    return { a, push, release: resume.open };
  }

  /** Bind the preview's `--pr-7` hostname, active, to `scope`. */
  const takeHostname = async (scope: ScopeId, hostname = PREVIEW_HOST('pr-7')) => {
    await host.admin.bindHostname(staff, { hostname, tenantId: tenant, scopeId: scope, surface: 'app', region: null, canonical: false });
    await host.admin.setHostnameStatus(staff, hostname, 'active');
  };

  /** Run `extra` on every configure, after the hook already installed. */
  const alsoOnConfigure = (extra: (entry: { key: string; value: string } | undefined) => Promise<void> | void) => {
    const first = issuers.beforeConfigure;
    issuers.beforeConfigure = async (body) => {
      await first?.(body);
      await extra((body.entries as Array<{ key: string; value: string }>)[0]);
    };
  };

  it('a push for a reaped preview hands back the row it moved off the NEWER preview of the same tag', async () => {
    const a = await created({ tag: 'pr-7', versionId: versions[1] });
    // A push to A registers its set, read while A still held the hostname; the delivery is held.
    const registering = gate();
    const resume = gate();
    let stalled = false;
    issuers.beforeConfigure = async (body) => {
      const [entry] = body.entries as Array<{ key: string; value: string }>;
      if (stalled || entry?.value === '' || entry?.key !== `${MCP_RESOURCES_CONFIG_PREFIX}${a.scopeId}`) return;
      stalled = true;
      registering.open();
      await resume.wait;
    };
    const push = create({ tag: 'pr-7', versionId: versions[2] });
    await registering.wait;
    // A is reaped and B, a fresh preview of the same tag, takes the same hostname and registers it.
    const b = await created({ tag: 'pr-7', versionId: versions[3], refresh: true });
    expect(b.scopeId).not.toBe(a.scopeId);
    expect(issuers.registered(issuerScope, b.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
    // A's held delivery lands last, so the issuer moves the row onto A's key...
    resume.open();
    expect(((await (await push).json()) as Created).auth.status).toBe('superseded');
    // ...and A's own removal hands it back to B, the preview that holds the hostname.
    expect(issuers.registered(issuerScope, a.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, b.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
    expect(issuers.tagged(issuerScope, b.scopeId)).toEqual([b.auth.clientId]);
  });

  it('hands back only to a preview of the same app: another holder of the hostname is never registered for', async () => {
    const a = await created({ tag: 'pr-7', versionId: versions[1] });
    const registering = gate();
    const resume = gate();
    let stalled = false;
    issuers.beforeConfigure = async (body) => {
      const [entry] = body.entries as Array<{ key: string; value: string }>;
      if (stalled || entry?.value === '' || entry?.key !== `${MCP_RESOURCES_CONFIG_PREFIX}${a.scopeId}`) return;
      stalled = true;
      registering.open();
      await resume.wait;
    };
    const push = create({ tag: 'pr-7', versionId: versions[2] });
    await registering.wait;
    expect((await del()).status).toBe(200);
    // The freed hostname goes to a scope that is no preview at all.
    await host.admin.bindHostname(staff, { hostname: PREVIEW_HOST('pr-7'), tenantId: tenant, scopeId: prod, surface: 'app', region: null, canonical: false });
    await host.admin.setHostnameStatus(staff, PREVIEW_HOST('pr-7'), 'active');
    resume.open();
    expect(((await (await push).json()) as Created).auth.status).toBe('superseded');
    expect(issuers.registered(issuerScope, a.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, prod)).toEqual([PARENT_MCP]);
  });

  it('hands back to no fork of the same app that is not a preview', async () => {
    const { a, push, release } = await staleRegistration();
    expect((await del()).status).toBe(200);
    const fork = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: fork, vertical: APP, forkedFrom: prod, forkedAt: new Date().toISOString() });
    await host.admin.activateScope(staff, tenant, fork);
    await takeHostname(fork);
    release();
    expect(((await (await push).json()) as Created).auth.status).toBe('superseded');
    expect(issuers.registered(issuerScope, a.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, fork)).toEqual([]);
  });

  it('hands back to no preview of another parent', async () => {
    const { a, push, release } = await staleRegistration();
    expect((await del()).status).toBe(200);
    const stranger = scopeId.parse(ulid());
    await host.provisionScope(staff, {
      tenantId: tenant, scopeId: stranger, vertical: APP, kind: 'preview', slug: 'elsewhere--pr-8',
      forkedFrom: issuerScope, forkedAt: new Date().toISOString(),
    });
    await host.admin.activateScope(staff, tenant, stranger);
    await takeHostname(stranger);
    release();
    expect(((await (await push).json()) as Created).auth.status).toBe('superseded');
    expect(issuers.registered(issuerScope, stranger)).toEqual([]);
  });

  it('hands back the HOLDER’s own whole set, not the set this push registered', async () => {
    const { push, release } = await staleRegistration();
    const b = await created({ tag: 'pr-7', versionId: versions[3], refresh: true });
    await takeHostname(b.scopeId, 'desk-acme--pr-7.alt.example'); // B answers on a second hostname too
    release();
    expect(((await (await push).json()) as Created).auth.status).toBe('superseded');
    expect([...issuers.registered(issuerScope, b.scopeId)].sort()).toEqual(
      [PREVIEW_MCP('pr-7'), mcpResourceOf('https://desk-acme--pr-7.alt.example')].sort(),
    );
  });

  it('a holder reaped while the hand-back is in flight keeps no registration: the hand-back looks after its write', async () => {
    const { a, push, release } = await staleRegistration();
    const b = await created({ tag: 'pr-7', versionId: versions[3], refresh: true });
    const handingBack = gate();
    const resumeHandBack = gate();
    let held = false;
    alsoOnConfigure(async (entry) => {
      if (held || !entry || entry.value === '' || entry.key !== `${MCP_RESOURCES_CONFIG_PREFIX}${b.scopeId}`) return;
      held = true;
      handingBack.open();
      await resumeHandBack.wait;
    });
    release();
    await handingBack.wait;
    expect((await del()).status).toBe(200); // B's whole reap, while A's hand-back to B is in flight
    resumeHandBack.open();
    expect(((await (await push).json()) as Created).auth.status).toBe('superseded');
    expect(await host.admin.getScopeRecord(staff, tenant, b.scopeId)).toBeUndefined();
    expect(issuers.registered(issuerScope, b.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, a.scopeId)).toEqual([]);
  });

  it('a retire that fails after the preview was reaped does not stop the hand-back, and says what failed', async () => {
    const { a, push, release } = await staleRegistration();
    const b = await created({ tag: 'pr-7', versionId: versions[3], refresh: true });
    let armed = true;
    alsoOnConfigure((entry) => {
      // The push's own clear: the retire after it fails.
      if (armed && entry?.key === `${MCP_RESOURCES_CONFIG_PREFIX}${a.scopeId}` && entry.value === '') {
        armed = false;
        issuers.failNext.set(`DELETE ${PREVIEW_CLIENT_PATH}`, 500);
      }
    });
    release();
    const res = await push;
    expect(res.status).toBe(502);
    const error = ((await res.json()) as { error: string }).error;
    expect(error).toContain("deleting this push's client failed");
    expect(error).not.toContain('clearing');
    expect(error).not.toContain('handing back');
    expect(issuers.registered(issuerScope, b.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
  });

  it('a hand-back that fails is said as such, and the push’s client still goes', async () => {
    const { a, push, release } = await staleRegistration();
    await created({ tag: 'pr-7', versionId: versions[3], refresh: true });
    let armed = true;
    alsoOnConfigure((entry) => {
      // The push's own clear: the configure after it (the hand-back) fails.
      if (armed && entry?.key === `${MCP_RESOURCES_CONFIG_PREFIX}${a.scopeId}` && entry.value === '') {
        armed = false;
        issuers.failNext.set('POST /internal/configure', 503);
      }
    });
    release();
    const res = await push;
    expect(res.status).toBe(502);
    const error = ((await res.json()) as { error: string }).error;
    expect(error).toContain('handing back the MCP registration');
    expect(error).not.toContain('clearing');
    expect(error).not.toContain('deleting');
    expect(issuers.tagged(issuerScope, a.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, a.scopeId)).toEqual([]);
  });

  it('registers only what the directory says the preview holds — never the hostname it was made with, once that is gone', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
    deployments.duringDelivery = async (version) => {
      if (version === versions[2]) await host.admin.unbindHostname(staff, PREVIEW_HOST('pr-7'));
    };
    const again = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(again.auth.status).toBe('wired');
    expect(again.auth.note).toContain('no active hostname');
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([]);
  });

  it('a removal that fails after the preview was reaped mid-push is said — a 502 and an ops-failure row', async () => {
    await created({ tag: 'pr-7', versionId: versions[1] });
    const rowDelete = holdRowDelete();
    const minted = gate();
    const resume = gate();
    let stalled = false;
    issuers.afterMint = async () => {
      if (stalled) return;
      stalled = true;
      minted.open();
      await resume.wait;
    };
    try {
      const push = create({ tag: 'pr-7', versionId: versions[2] });
      await minted.wait;
      const reap = del();
      await rowDelete.reached;
      issuers.failNext.set('POST /internal/configure', 503);
      resume.open();
      const res = await push;
      expect(res.status).toBe(502);
      expect(((await res.json()) as { error: string }).error).toContain('reaped while this push ran');
      rowDelete.release();
      expect((await reap).status).toBe(200);
    } finally {
      rowDelete.restore();
    }
    expect(JSON.stringify(await host.admin.listOpsFailures(staff, { limit: 50 }))).toContain('reaped while this push ran');
  });
});

describe('every door that reaps a preview fork runs its issuer step (#1704)', () => {
  it('the generic fork DELETE (the console’s Prune/Retire, the dashboard’s Retire): archived, cleared, retired', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    let statusAtFirstCall: string | undefined;
    issuers.beforeConfigure = async () => {
      statusAtFirstCall ??= (await host.admin.getScopeRecord(staff, tenant, out.scopeId))?.status;
    };
    const from = issuers.calls.length;
    const res = await app.request(`/tenants/${tenant}/scopes/${out.scopeId}`, { method: 'DELETE', headers: asStaff });
    expect(res.status).toBe(200);
    expect(statusAtFirstCall).toBe('archived');
    expect(issuers.calls.slice(from).map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /internal/configure',
      `DELETE ${PREVIEW_CLIENT_PATH}`,
    ]);
    expect(await host.admin.getScopeRecord(staff, tenant, out.scopeId)).toBeUndefined();
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.tagged(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, prod)).toEqual([PARENT_MCP]);
    expect(issuers.instances.get(issuerScope)!.clients.has(PROD_CLIENT)).toBe(true);
  });

  it('the staff reap of an archived preview fork: cleared and retired', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect((await app.request(`/tenants/${tenant}/scopes/${out.scopeId}/archive`, { method: 'POST', headers: asStaff })).status).toBe(200);
    for (const h of await host.admin.listHostnames(staff, { scopeId: out.scopeId })) await host.admin.unbindHostname(staff, h.hostname);
    const res = await app.request(`/tenants/${tenant}/scopes/${out.scopeId}/reap`, { method: 'POST', headers: asStaff, body: '{"backup": false}' });
    expect(res.status).toBe(200);
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.tagged(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, prod)).toEqual([PARENT_MCP]);
  });

  it('a primary scope deleted or reaped through these doors asks no issuer', async () => {
    const snapshot = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: snapshot, vertical: APP, forkedFrom: prod, forkedAt: new Date().toISOString() });
    await host.admin.activateScope(staff, tenant, snapshot);
    const from = issuers.calls.length;
    expect((await app.request(`/tenants/${tenant}/scopes/${snapshot}`, { method: 'DELETE', headers: asStaff })).status).toBe(200);
    expect(issuers.calls.length).toBe(from);
  });
});

describe('the reap’s archive tolerates a reaper that raced it there (#1704)', () => {
  const issuerClient = () => new VerticalClient({ fetch: issuers.fetch, platformSecret: 'test' });

  it('archived by another reaper between its read and its archive: it goes on to clear and retire', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    const racing = new Proxy(host.admin, {
      get: (target, key, receiver) =>
        key === 'archiveScope'
          ? async (a: typeof staff, t: TenantId, s: ScopeId) => {
              await target.archiveScope(a, t, s); // the other reaper's archive lands first
              throw new Error('illegal scope transition for archiveScope: archived → archived');
            }
          : Reflect.get(target, key, receiver),
    });
    const client = issuerClient();
    const rec = (await host.admin.getScopeRecord(staff, tenant, out.scopeId))!;
    await retireClientsOfReapedScope({ admin: racing, actor: staff, issuerClient: async () => client }, rec);
    expect((await host.admin.getScopeRecord(staff, tenant, out.scopeId))?.status).toBe('archived');
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.tagged(issuerScope, out.scopeId)).toEqual([]);
  });

  it('the twin: an archive that fails while the preview is still live stops the reap before any issuer call', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    const failing = new Proxy(host.admin, {
      get: (target, key, receiver) =>
        key === 'archiveScope'
          ? async () => {
              throw new Error('directory unavailable');
            }
          : Reflect.get(target, key, receiver),
    });
    const client = issuerClient();
    const from = issuers.calls.length;
    const rec = (await host.admin.getScopeRecord(staff, tenant, out.scopeId))!;
    await expect(retireClientsOfReapedScope({ admin: failing, actor: staff, issuerClient: async () => client }, rec)).rejects.toThrow(
      'directory unavailable',
    );
    expect(issuers.calls.length).toBe(from);
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
  });
});

describe('a failed or partial create leaks no client (#1704)', () => {
  it('a delivery that fails deletes the client it minted and answers 502 — never success', async () => {
    deployments.failDelivery.add(versions[1]!);
    const res = await create({ tag: 'pr-7', versionId: versions[1] });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain('NO working login');
    const preview = (await host.admin.listScopes(staff, { tenantId: tenant })).find((s) => s.kind === 'preview')!;
    expect(issuers.tagged(issuerScope, preview.id)).toEqual([]);
    // The retry CI makes heals it.
    const retried = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(retried.auth.status).toBe('wired');
    expect(issuers.tagged(issuerScope, preview.id)).toHaveLength(1);
  });

  it('a mint the issuer refuses answers 502 with nothing minted and nothing delivered', async () => {
    issuers.failNext.set(`POST ${PREVIEW_CLIENT_PATH}`, 500);
    const res = await create({ tag: 'pr-7', versionId: versions[1] });
    expect(res.status).toBe(502);
    expect([...issuers.instances.get(issuerScope)!.clients.keys()]).toEqual([PROD_CLIENT]);
    expect(deployments.deliveries).toEqual([]);
  });
});

describe('nothing is minted where the platform cannot vouch for the issuer (#1704)', () => {
  it('an external issuer: says which callback to register and that no login was delivered — and mints nothing', async () => {
    issuers.instances.get(issuerScope)!.bindings.clear();
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(out.auth.status).toBe('unregistered');
    expect(out.auth.callbackUrl).toBe(oidcCallbackUrl(PREVIEW_HOST('pr-7')));
    expect(out.auth.note).toContain(oidcCallbackUrl(PREVIEW_HOST('pr-7')));
    expect(out.auth.note).toContain('no login config');
    expect(out.notes.join(' ')).toContain('Env tab');
    expect([...issuers.instances.get(issuerScope)!.clients.keys()]).toEqual([PROD_CLIENT]);
    expect(deployments.auth(versions[1]!, out.scopeId)).toBeUndefined();
    // Nor is its MCP endpoint registered at a team issuer that does not sign it in.
    expect(configures()).toEqual([]);
    expect(out.auth.note).not.toContain('MCP');
  });

  it('a callback match alone (anybody can DCR one) is no claim — the binding is the positive twin', async () => {
    issuers.instances.get(issuerScope)!.bindings.clear();
    expect((await created({ tag: 'pr-7', versionId: versions[1] })).auth.status).toBe('unregistered');
    issuers.instances.get(issuerScope)!.bindings.add(prod);
    expect((await created({ tag: 'pr-7', versionId: versions[2] })).auth.status).toBe('wired');
  });

  it('never asks another tenant’s issuer, even one that holds a matching binding and client', async () => {
    const other = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: other, slug: 'other', name: 'Other' });
    const theirs = await issuerInstall(other, 'auth-other.global.substrat.run');
    issuers.install(theirs, other, { bind: [prod], clients: { 'their-client': [oidcCallbackUrl(PARENT_HOST)] } });
    issuers.instances.get(issuerScope)!.bindings.clear();
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(out.auth.status).toBe('unregistered');
    expect(issuers.calls.some((c) => c.body.scopeId === theirs)).toBe(false);
    expect([...issuers.instances.get(theirs)!.clients.keys()]).toEqual(['their-client']);
  });

  it('never asks a fork or a preview of an auth server — they hold copies of prod’s clients', async () => {
    const copy = scopeId.parse(ulid());
    await host.provisionScope(staff, {
      tenantId: tenant, scopeId: copy, vertical: 'auth-server', kind: 'preview', slug: 'auth-server--pr-1',
      forkedFrom: issuerScope, forkedAt: new Date().toISOString(),
    });
    await host.admin.activateScope(staff, tenant, copy);
    issuers.install(copy, tenant, { bind: [prod], clients: { 'copied-prod': [oidcCallbackUrl(PARENT_HOST)] } });
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(out.auth.status).toBe('wired');
    expect(out.auth.issuerScopeId).toBe(issuerScope);
    expect(issuers.calls.some((c) => c.body.scopeId === copy)).toBe(false);
  });

  it('two issuers claiming the app is ambiguous: nothing minted at either', async () => {
    const second = await issuerInstall(tenant, 'auth2-acme.global.substrat.run');
    issuers.install(second, tenant, { bind: [prod], clients: { 'second-prod': [oidcCallbackUrl(PARENT_HOST)] } });
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(out.auth.status).toBe('ambiguous');
    expect(issuers.tagged(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.tagged(second, out.scopeId)).toEqual([]);
    expect(deployments.auth(versions[1]!, out.scopeId)).toBeUndefined();
    expect(configures()).toEqual([]);
  });

  it('a clean-room preview has no parent: nothing asked, nothing minted', async () => {
    const out = await created({ tag: 'sandbox', versionId: versions[1], empty: true });
    expect(out.auth.status).toBe('not-applicable');
    expect(issuers.calls).toEqual([]);
  });
});

describe('version skew and transients read as what they are (#1704)', () => {
  it('an auth server built before the routes is "redeploy", never "external" — and the preview is still created', async () => {
    issuers.predates = true;
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(out.auth.status).toBe('unknown');
    expect(out.auth.note).toContain('redeploy');
    expect(out.auth.issuers).toEqual([{ issuerScopeId: issuerScope, problem: expect.stringContaining('predates preview clients') }]);
    expect(deployments.deliveries).toEqual([]);
    expect(configures()).toEqual([]);
  });

  it('an auth server that does not answer is "could not be asked", never "external"', async () => {
    issuers.failNext.set(`POST ${PREVIEW_CLIENT_PATH}/check`, 503);
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    expect(out.auth.status).toBe('unknown');
    expect(out.auth.note).not.toContain('EXTERNAL');
  });

  it('the reap at an auth server that predates the routes: its 501 retire is skipped, and the clear is a no-op', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    issuers.predates = true;
    const del = await app.request(`/verticals/${encodeURIComponent(APP)}/previews/pr-7`, { method: 'DELETE', headers: asStaff });
    expect(del.status).toBe(200);
    expect(issuers.registered(issuerScope, out.scopeId)).toEqual([]);
    expect(issuers.registered(issuerScope, prod)).toEqual([PARENT_MCP]);
  });

  it('the reap skips a deployment that takes no delivery — it cannot hold a registration', async () => {
    await created({ tag: 'pr-7', versionId: versions[1] });
    issuers.failNext.set('POST /internal/configure', 501);
    const del = await app.request(`/verticals/${encodeURIComponent(APP)}/previews/pr-7`, { method: 'DELETE', headers: asStaff });
    expect(del.status).toBe(200);
  });
});

describe('concurrent pushes to one preview (#1704)', () => {
  it('an older push that is superseded never deletes the newer push’s client', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    // Push A (v2) mints, then stalls before delivering. Push B (v3) runs to completion.
    const stall = gate();
    const aMinted = gate();
    let aClient = '';
    issuers.afterMint = async (clientId) => {
      if (!aClient) {
        aClient = clientId;
        aMinted.open();
        await stall.wait;
      }
    };
    const pushA = create({ tag: 'pr-7', versionId: versions[2] });
    await aMinted.wait;
    issuers.afterMint = null;
    const b = await created({ tag: 'pr-7', versionId: versions[3] });
    expect(b.auth.status).toBe('wired');
    const bClient = b.auth.clientId!;
    stall.open();
    const a = (await (await pushA).json()) as Created;
    expect(a.auth.status).toBe('superseded');

    // The newer client lives, it is the one the SERVED version holds, and it is the only one left.
    expect(issuers.tagged(issuerScope, base.scopeId)).toEqual([bClient]);
    expect(deployments.auth(versions[3]!, base.scopeId)!.clientId).toBe(bClient);
    expect((await host.admin.getScopeRecord(staff, tenant, base.scopeId))!.verticalVersionId).toBe(versions[3]);
    // A never retired with keep — only its own client, which lived in its own unserved store.
    const aRetires = issuers.calls.filter((c) => c.method === 'DELETE' && c.body.keep === aClient);
    expect(aRetires).toEqual([]);
    // Nor did it take the preview's MCP endpoint away from the push that owns its login.
    expect(issuers.registered(issuerScope, base.scopeId)).toEqual([PREVIEW_MCP('pr-7')]);
  });

  it('a push whose version was re-bound mid-flight never retires the others', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    const [older] = issuers.tagged(issuerScope, base.scopeId);
    const from = issuers.calls.length;
    // Push A (v2) delivers, and while it does another push re-binds the preview to v3.
    deployments.duringDelivery = async (version) => {
      if (version === versions[2]) await host.admin.bindScopeVersion(staff, tenant, base.scopeId, versions[3]!);
    };
    const a = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(a.auth.status).toBe('superseded');
    // The older client (the one v1's push left) was not A's to delete, and A's own is gone.
    expect(issuers.tagged(issuerScope, base.scopeId)).toEqual([older]);
    const aDeletes = issuers.calls.slice(from).filter((c) => c.method === 'DELETE');
    expect(aDeletes).toHaveLength(1);
    expect(aDeletes[0]!.body.only).toBeDefined();
    expect(aDeletes[0]!.body.keep).toBeUndefined();
  });

  it('superseded while its own version is still bound means stop: no re-mint, and the newer client survives', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    // A sibling push of the SAME version mints just before this one retires — the one case in
    // which a newer client can exist while this push's version is still the bound one.
    let sibling = '';
    issuers.beforeRetire = async (body) => {
      if (body.keep && !sibling) {
        sibling = 'sibling-client';
        issuers.instances.get(issuerScope)!.clients.set(sibling, {
          redirectUris: [oidcCallbackUrl(PREVIEW_HOST('pr-7'))],
          postLogout: [],
          secretHash: 'h',
          disabled: false,
          preview: base.scopeId,
          generation: 10_000,
        });
      }
    };
    const from = issuers.calls.length;
    const out = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(out.auth.status).toBe('wired');
    const mints = issuers.calls.slice(from).filter((c) => c.method === 'POST' && c.path === PREVIEW_CLIENT_PATH);
    expect(mints).toHaveLength(1);
    expect(issuers.tagged(issuerScope, base.scopeId)).toContain(sibling);
    expect(issuers.tagged(issuerScope, base.scopeId)).toContain(out.auth.clientId);
  });

  it('a push whose version was re-bound before it minted mints nothing at all', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    const tagged = issuers.tagged(issuerScope, base.scopeId);
    issuers.afterCheck = async () => {
      await host.admin.bindScopeVersion(staff, tenant, base.scopeId, versions[3]!);
    };
    const from = issuers.calls.length;
    const out = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(out.auth.status).toBe('superseded');
    expect(issuers.calls.slice(from).filter((c) => c.method !== 'POST' || c.path !== `${PREVIEW_CLIENT_PATH}/check`)).toEqual([]);
    expect(issuers.tagged(issuerScope, base.scopeId)).toEqual(tagged);
    expect(deployments.stores.get(versions[2]!)?.get(base.scopeId)).toBeUndefined();
  });

  it('a client that vanished while its version is still bound is retried, and converges', async () => {
    const base = await created({ tag: 'pr-7', versionId: versions[1] });
    // A same-version sibling's retire removes this push's client just before it retires.
    let stolen = false;
    issuers.beforeRetire = async (body) => {
      if (body.keep && !stolen) {
        stolen = true;
        issuers.instances.get(issuerScope)!.clients.delete(String(body.keep));
      }
    };
    const out = await created({ tag: 'pr-7', versionId: versions[2] });
    expect(out.auth.status).toBe('wired');
    const tagged = issuers.tagged(issuerScope, base.scopeId);
    expect(tagged).toEqual([out.auth.clientId]);
    expect(deployments.auth(versions[2]!, base.scopeId)!.clientId).toBe(out.auth.clientId);
  });

  it('running out of attempts is a failure, never a success', async () => {
    issuers.beforeRetire = async (body) => {
      if (body.keep) issuers.instances.get(issuerScope)!.clients.delete(String(body.keep));
    };
    const res = await create({ tag: 'pr-7', versionId: versions[1] });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain('NO working login');
  });
});

describe('only whoever may create the preview triggers any of it (#1704)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const serviceActor = platformActorId.parse(ulid());
  let strangerTenant: TenantId;
  let asStranger: Record<string, string>;
  let asOwner: Record<string, string>;

  beforeEach(async () => {
    app = api({
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
    });
    strangerTenant = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: strangerTenant, slug: 'stranger', name: 'Stranger' });
    // The dashboard's tenant token of ANOTHER team: confined, and it may name any slug —
    // so it is the caller that actually reaches the preview gate with someone else's app.
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: strangerTenant }) });
    expect(minted.status).toBe(201);
    asStranger = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(tenant), tenantId: tenant, tenantSlug: 'acme' });
    asOwner = { [SERVICE_TOKEN_HEADER]: push, 'content-type': 'application/json' };
  });

  it('another team is refused before any issuer is asked; the owner’s push token is the positive twin', async () => {
    const stranger = await create({ tag: 'pr-7', versionId: versions[1] }, asStranger);
    expect(stranger.status).toBe(403);
    expect(issuers.calls).toEqual([]);
    expect((await host.admin.listScopes(staff, { tenantId: tenant })).some((s) => s.kind === 'preview')).toBe(false);

    const owner = await app.request('/verticals/desk/previews', {
      method: 'POST',
      headers: asOwner,
      body: JSON.stringify({ tag: 'pr-7', versionId: versions[1] }),
    });
    expect(owner.status).toBe(201);
    expect(((await owner.json()) as Created).auth.status).toBe('wired');
    // A push token names no person and no owner, and makes both kinds: the fork above, a copy of
    // production's data, and a clean room.
    const clean = await app.request('/verticals/desk/previews', {
      method: 'POST',
      headers: asOwner,
      body: JSON.stringify({ tag: 'pr-8', versionId: versions[1], empty: true }),
    });
    expect(clean.status).toBe(201);
    const previews = (await host.admin.listScopes(staff, { tenantId: tenant })).filter((s) => s.kind === 'preview');
    expect(previews.map((s) => Boolean(s.forkedFrom)).sort()).toEqual([false, true]);
  });

  it('another team cannot reap the preview, so it cannot delete its client either', async () => {
    const out = await created({ tag: 'pr-7', versionId: versions[1] });
    const del = await app.request(`/verticals/${encodeURIComponent(APP)}/previews/pr-7`, { method: 'DELETE', headers: asStranger });
    expect(del.status).toBe(403);
    expect(issuers.tagged(issuerScope, out.scopeId)).toHaveLength(1);
  });

  it('no builder reaches a configure delivery or an issuer route through the control plane', async () => {
    for (const path of [`/tenants/${tenant}/scopes/${issuerScope}/configure`, '/internal/preview-client']) {
      const res = await app.request(path, { method: 'POST', headers: asOwner, body: JSON.stringify({}) });
      expect([403, 404]).toContain(res.status);
    }
    expect(issuers.calls).toEqual([]);
  });
});

// #3108: a seeded preview signs in at the control plane's persona issuer, with the sample world
// the version seats. The issuer is faked as the seam preview create reaches it.
describe('a seeded preview (#3108)', () => {
  const minted: string[] = [];
  const personaIssuer = {
    client: async ({ previewScopeId }: { previewScopeId: string }) => {
      minted.push(previewScopeId);
      return { issuer: `https://cp.test/persona/${previewScopeId}`, clientId: previewScopeId, clientSecret: `secret-of-${previewScopeId}` };
    },
  };

  it('seats the world, builds it only on create, and delivers the persona issuer into each push', async () => {
    app = api({ personaIssuer });
    const first = await created({ tag: 'studio', versionId: versions[1], empty: true, seed: true });
    expect(first.auth).toMatchObject({ status: 'personas', issuer: `https://cp.test/persona/${first.scopeId}` });
    expect(first.auth.note).toContain('Anna');
    const again = await created({ tag: 'studio', versionId: versions[2], empty: true, seed: true });
    expect(again.reused).toBe(true);
    expect(deployments.seeds).toEqual([
      { version: versions[1], scopeId: first.scopeId, build: true },
      { version: versions[2], scopeId: first.scopeId, build: false },
    ]);
    for (const v of [versions[1]!, versions[2]!]) {
      expect(deployments.auth(v, first.scopeId)).toEqual({
        mode: 'oidc', issuer: `https://cp.test/persona/${first.scopeId}`, clientId: first.scopeId, clientSecret: `secret-of-${first.scopeId}`,
      });
    }
    expect(issuers.calls).toEqual([]);
  });

  // A world build that did not finish leaves a scope a later seating reads as built (its people are
  // seated before the build), so the preview is taken out of service and the next push starts empty.
  const unfinished = () =>
    new ControlPlaneError(409, 'seed world: building the sample world did not finish', undefined, {
      body: JSON.stringify({ code: 'conflict', reason: WORLD_BUILD_FAILED, detail: 'did not finish' }),
    });

  it('a fresh preview whose seeding fails is suspended and expired, and the next push builds an empty one', async () => {
    app = api({ personaIssuer });
    deployments.seedFails.push(new ControlPlaneError(503, "seed world: the routes facet's build did not settle within 60000 ms"));
    const res = await create({ tag: 'studio', versionId: versions[1], empty: true, seed: true });
    const text = await res.text();
    expect(res.status, text).toBe(503);
    expect(text).toContain('the next push replaces it with an empty one');
    const [failed] = deployments.seeds;
    const row = await host.admin.getScopeRecord(staff, tenant, scopeId.parse(failed!.scopeId));
    expect(row).toMatchObject({ status: 'suspended', expiresAt: expect.any(String) });
    expect(deployments.auth(versions[1]!, failed!.scopeId)).toBeUndefined();

    const next = await created({ tag: 'studio', versionId: versions[2], empty: true, seed: true });
    expect(next.scopeId).not.toBe(failed!.scopeId);
    expect(deployments.seeds.slice(1)).toEqual([{ version: versions[2], scopeId: next.scopeId, build: true }]);
  });

  it("a reused preview whose deployment answers WORLD_BUILD_FAILED is refused as itself, and replaced on the next push", async () => {
    app = api({ personaIssuer });
    const first = await created({ tag: 'studio', versionId: versions[1], empty: true, seed: true });
    deployments.seedFails.push(unfinished());
    const res = await create({ tag: 'studio', versionId: versions[2], empty: true, seed: true });
    const text = await res.text();
    expect(res.status, text).toBe(409);
    expect(text).toContain('may hold part of the world');
    expect(deployments.seeds.filter((s) => s.version === versions[2])).toHaveLength(1); // not retried
    expect((await host.admin.getScopeRecord(staff, tenant, first.scopeId))?.status).toBe('suspended');

    const next = await created({ tag: 'studio', versionId: versions[3], empty: true, seed: true });
    expect(next.reused).toBe(false);
    expect(deployments.seeds.at(-1)).toEqual({ version: versions[3], scopeId: next.scopeId, build: true });
  });

  // 25d A: a push racing another's world build is told to push again, and nothing is discarded, a
  // fresh preview included: the build it raced may well finish.
  it('a seating refused as WORLD_BUILD_RUNNING discards nothing, and the push is made again', async () => {
    app = api({ personaIssuer });
    deployments.seedFails.push(new ControlPlaneError(409, 'seed world: a build is still running', undefined, {
      body: JSON.stringify({ code: 'conflict', reason: WORLD_BUILD_RUNNING, detail: 'still running' }),
    }));
    const res = await create({ tag: 'studio', versionId: versions[1], empty: true, seed: true });
    const text = await res.text();
    expect(res.status, text).toBe(409);
    expect(text).toContain('push again once that push has finished');
    const [raced] = deployments.seeds;
    expect((await host.admin.getScopeRecord(staff, tenant, scopeId.parse(raced!.scopeId)))?.status).toBe('active');
    const again = await created({ tag: 'studio', versionId: versions[1], empty: true, seed: true });
    expect(again).toMatchObject({ scopeId: raced!.scopeId, reused: true });
  });

  it('a suspension that fails is said as such, never as a preview that serves nobody', async () => {
    app = api({ personaIssuer });
    const first = await created({ tag: 'studio', versionId: versions[1], empty: true, seed: true });
    deployments.seedFails.push(unfinished());
    const suspend = vi.spyOn(host.admin, 'suspendScope').mockRejectedValueOnce(new Error('directory unavailable'));
    const res = await create({ tag: 'studio', versionId: versions[2], empty: true, seed: true });
    const text = await res.text();
    suspend.mockRestore();
    expect(res.status, text).toBe(409);
    expect(text).toContain('Suspending it failed too (directory unavailable)');
    expect(text).toContain('substrat preview delete --tag studio');
    expect(text).not.toContain('serves nobody');
    expect((await host.admin.getScopeRecord(staff, tenant, first.scopeId))?.status).toBe('active');
  });

  // A named environment's data is the point of it, and may hold a person's work: a world build that did
  // not finish in it (an old open build, whether its close failed or its isolate was cancelled: the door
  // answers both alike), or any other failed seating, never suspends or expires it. It keeps serving, the
  // push says so, and keepWorld is the way past the open build that keeps every record. Only an
  // operator's suspension holds its pushes off, and nothing reaps it.
  it("a named environment is never suspended for its sample world, and keeps serving its data", async () => {
    app = api({ personaIssuer });
    const first = await created({ tag: 'staging', versionId: versions[1], empty: true, seed: true, ttlHours: null });
    const defined = await app.request(`/verticals/${encodeURIComponent(APP)}/environments`, {
      method: 'POST', headers: asStaff, body: JSON.stringify({ name: 'staging' }),
    });
    expect(defined.status, await defined.text()).toBeLessThan(300);
    const push = () => create({ tag: 'staging', versionId: versions[1], empty: true, seed: true, ttlHours: null });
    for (const fail of [unfinished(), new ControlPlaneError(503, 'app refused seed-world (503): the isolate was reset')]) {
      deployments.seedFails.push(fail);
      const res = await push();
      const text = await res.text();
      expect(res.status, text).toBe(fail.status);
      if (fail.status === 409) {
        expect(text).toContain("The environment 'staging' keeps serving and its data is kept");
        expect(text).toContain('push again with --keep-world (substrat preview create --tag staging --keep-world)');
      }
      expect(text).not.toContain('--delete-data');
      expect(text).not.toContain('preview delete');
      expect(await host.admin.getScopeRecord(staff, tenant, first.scopeId)).toMatchObject({ status: 'active', expiresAt: null });
    }
    expect((await push()).status).toBeLessThan(300); // the next push serves it as it is

    const kept = await create({ tag: 'staging', versionId: versions[1], empty: true, seed: true, keepWorld: true, ttlHours: null });
    expect(kept.status, await kept.text()).toBeLessThan(300);
    expect(deployments.seeds.at(-1)).toEqual({ version: versions[1], scopeId: first.scopeId, build: false, keepWorld: true });
    expect((await create({ tag: 'staging', versionId: versions[1], empty: true, keepWorld: true, ttlHours: null })).status).toBe(400);

    await host.admin.suspendScope(staff, tenant, first.scopeId); // an operator's
    const held = await push();
    expect(held.status).toBe(409);
    expect(await held.text()).toContain('suspended by an operator');
    expect((await host.admin.getScopeRecord(staff, tenant, first.scopeId))?.status).toBe('suspended');
  });

  // keepWorld keeps what a build left in the scope: a fresh preview holds nothing, so it is never sent, and
  // its world is built as any fresh preview's is.
  it('keepWorld on a fresh preview is not sent: its world is built', async () => {
    app = api({ personaIssuer });
    const out = await created({ tag: 'fresh', versionId: versions[1], empty: true, seed: true, keepWorld: true });
    expect(out.auth.status).toBe('personas');
    expect(deployments.seeds.at(-1)).toEqual({ version: versions[1], scopeId: out.scopeId, build: true });
  });

  // A deployment from before keepWorld parses the seating strictly and refuses the field before it seats
  // anyone: said as that, with the release that takes it, never as a blip to push through.
  it('keepWorld sent to a deployment from before it says which release takes it, and keeps the preview', async () => {
    app = api({ personaIssuer });
    const first = await created({ tag: 'older', versionId: versions[1], empty: true, seed: true, ttlHours: null });
    // What its strict parse answers: zod's unrecognized_keys issue, naming the field.
    const issues = JSON.stringify([{ code: 'unrecognized_keys', keys: ['keepWorld'], path: [], message: 'Unrecognized key: "keepWorld"' }]);
    deployments.seedFails.push(new ControlPlaneError(400, `app refused seed-world (400): ${issues}`, undefined, { body: issues }));
    const res = await create({ tag: 'older', versionId: versions[1], empty: true, seed: true, keepWorld: true, ttlHours: null });
    const text = await res.text();
    expect(res.status, text).toBe(409);
    expect(text).toContain('does not take --keep-world');
    expect(text).toContain('@substrat-run/vertical-host 0.286.0 or later');
    expect(text).not.toContain('Push again once the app answers');
    expect(deployments.seeds.at(-1)).toMatchObject({ scopeId: first.scopeId, keepWorld: true });
    expect(await host.admin.getScopeRecord(staff, tenant, first.scopeId)).toMatchObject({ status: 'active', expiresAt: null });
  });

  // Only that answer is read as a deployment from before keepWorld: any other 400 is its own refusal.
  it('another 400 from the seating is relayed as it is, never read as a deployment from before keepWorld', async () => {
    app = api({ personaIssuer });
    await created({ tag: 'other-400', versionId: versions[1], empty: true, seed: true, ttlHours: null });
    deployments.seedFails.push(new ControlPlaneError(400, 'app refused seed-world (400): scope is not a clean-room preview'));
    const res = await create({ tag: 'other-400', versionId: versions[1], empty: true, seed: true, keepWorld: true, ttlHours: null });
    const text = await res.text();
    expect(res.status, text).toBe(400);
    expect(text).toContain('scope is not a clean-room preview');
    expect(text).not.toContain('does not take --keep-world');
  });

  // The reviewer of #5070: a scope with no build left open has nothing to keep, so the deployment seats,
  // builds and changes nothing, and the push says so, delivering no sign-in either.
  it('keepWorld where no build is left open seats, builds and changes nothing, and says so', async () => {
    app = api({ personaIssuer });
    const first = await created({ tag: 'unseeded', versionId: versions[1], empty: true, ttlHours: null }); // never seeded
    const delivered = deployments.deliveries.length;
    deployments.seedFails.push(new ControlPlaneError(409, 'seed world: keepWorld keeps a world build left open, and none is open there', undefined, {
      body: JSON.stringify({ code: 'conflict', reason: WORLD_BUILD_NONE, detail: 'none is open there' }),
    }));
    const res = await create({ tag: 'unseeded', versionId: versions[1], empty: true, seed: true, keepWorld: true, ttlHours: null });
    const text = await res.text();
    expect(res.status, text).toBe(409);
    expect(text).toContain("--keep-world found no world build left open in preview 'unseeded', so there is nothing to keep");
    expect(text).toContain('Push without --keep-world');
    expect(deployments.seeds.at(-1)).toMatchObject({ scopeId: first.scopeId, build: false, keepWorld: true });
    expect(deployments.deliveries).toHaveLength(delivered);
    expect(await host.admin.getScopeRecord(staff, tenant, first.scopeId)).toMatchObject({ status: 'active', expiresAt: null });
  });

  // A push never reaps or empties a named environment that may hold a person's data: that takes a
  // person naming it (`substrat environment rm <name> --delete-data`). `refresh` names a tag, and is what
  // a stuck create is told to reach for, so on an environment it is refused rather than read as that word;
  // an operator's archive is reversible and holds its data, so a push does not read it as a leftover.
  describe('a push never reaps a named environment', () => {
    const named = async (tag: string) => {
      const first = await created({ tag, versionId: versions[1], empty: true, ttlHours: null });
      const defined = await app.request(`/verticals/${encodeURIComponent(APP)}/environments`, {
        method: 'POST', headers: asStaff, body: JSON.stringify({ name: tag }),
      });
      expect(defined.status, await defined.text()).toBeLessThan(300);
      return first;
    };
    const push = (tag: string, extra: Record<string, unknown> = {}) =>
      create({ tag, versionId: versions[1], empty: true, ttlHours: null, ...extra });

    it('refuses a refresh, keeps the environment serving, and a push without it serves it as it is', async () => {
      app = api();
      const first = await named('staging');
      const res = await push('staging', { refresh: true });
      const text = await res.text();
      expect(res.status, text).toBe(409);
      expect(text).toContain("'staging' is a named environment");
      expect(text).toContain('substrat environment rm staging --delete-data');
      expect(await host.admin.getScopeRecord(staff, tenant, first.scopeId)).toMatchObject({ status: 'active', expiresAt: null });
      const again = await push('staging');
      expect(again.status, await again.text()).toBeLessThan(300);
      // An unnamed tag still refreshes: the word replaces it there, as it always has.
      const pr = await created({ tag: 'pr-1', versionId: versions[1], empty: true });
      const refreshed = await created({ tag: 'pr-1', versionId: versions[1], empty: true, refresh: true });
      expect(refreshed.scopeId).not.toBe(pr.scopeId);
    });

    it("refuses a push to an environment an operator archived, which keeps its data, and serves it once restored", async () => {
      app = api();
      const first = await named('staging');
      await host.admin.archiveScope(staff, tenant, first.scopeId);
      for (const extra of [{}, { refresh: true }]) {
        const res = await push('staging', extra);
        expect(res.status, await res.clone().text()).toBe(409);
        expect(await res.text()).not.toContain('reclaimed');
        expect((await host.admin.getScopeRecord(staff, tenant, first.scopeId))?.status).toBe('archived');
      }
      await host.admin.unarchiveScope(staff, tenant, first.scopeId);
      const served = await push('staging');
      expect(served.status, await served.text()).toBeLessThan(300);
      expect((await host.admin.getScopeRecord(staff, tenant, first.scopeId))?.status).toBe('active');
    });

    // The two writes a push makes after it read the tag: each is judged again in the directory write
    // itself, so a person naming the tag in between is never undone by the push.
    const namedMidPush = (tag: string) => () => host.admin.defineEnvironment(staff, { tenantId: tenant, vertical: APP, name: tag });

    it('refuses a refresh whose tag was named an environment after the push read it, in the reap claim, before anything goes', async () => {
      app = api();
      const first = await created({ tag: 'qa', versionId: versions[1], empty: true, ttlHours: null });
      const claim = host.admin.beginScopeScriptReap.bind(host.admin);
      const define = namedMidPush('qa');
      const spy = vi.spyOn(host.admin, 'beginScopeScriptReap').mockImplementationOnce(async (...args) => {
        await define();
        return claim(...args);
      });
      const res = await push('qa', { refresh: true });
      spy.mockRestore();
      const text = await res.text();
      expect(res.status, text).toBe(409);
      expect(text).toContain("'qa' was named an environment");
      expect(await host.admin.getScopeRecord(staff, tenant, first.scopeId)).toMatchObject({ status: 'active', expiresAt: null });
      expect((await host.admin.listEnvironments(staff, tenant, APP)).find((e) => e.name === 'qa')?.scopeIds).toEqual([first.scopeId]);
    });

    it('keeps the pin on a tag named an environment after the push read it, and serves the push', async () => {
      app = api();
      const first = await created({ tag: 'uat', versionId: versions[1], empty: true, ttlHours: null });
      const setExpiry = host.admin.setScopeExpiresAt.bind(host.admin);
      const define = namedMidPush('uat');
      let asked: string | null | undefined;
      const spy = vi.spyOn(host.admin, 'setScopeExpiresAt').mockImplementationOnce(async (...args) => {
        asked = args[3];
        await define();
        return setExpiry(...args);
      });
      // No --ttl none: this push asks for the default expiry.
      const res = await create({ tag: 'uat', versionId: versions[1], empty: true });
      spy.mockRestore();
      expect(res.status, await res.text()).toBeLessThan(300);
      expect(asked).toEqual(expect.any(String)); // the write the directory refused was an expiry
      expect(await host.admin.getScopeRecord(staff, tenant, first.scopeId)).toMatchObject({ status: 'active', expiresAt: null });
    });
  });

  // CodeRabbit on #5065: a refresh reaps the preview before anything is seated, so keepWorld beside it would
  // keep nothing. Refused at validation, before any reap: the preview, its data and its sign-in stay.
  it('keepWorld together with refresh is refused before anything is reaped', async () => {
    app = api({ personaIssuer });
    const first = await created({ tag: 'studio', versionId: versions[1], empty: true, seed: true });
    const seeded = deployments.seeds.length;
    const res = await create({ tag: 'studio', versionId: versions[2], empty: true, seed: true, keepWorld: true, refresh: true });
    const text = await res.text();
    expect(res.status, text).toBe(400);
    expect(text).toContain('pass one, not both');
    expect(await host.admin.getScopeRecord(staff, tenant, first.scopeId)).toMatchObject({ status: 'active', verticalVersionId: versions[1] });
    expect(deployments.seeds).toHaveLength(seeded);
    expect(deployments.auth(versions[1]!, first.scopeId)).toBeDefined();
  });

  it('a version with no sample world is "unseeded", with no login delivered; seed needs a clean room and an issuer', async () => {
    app = api({ personaIssuer });
    deployments.world = null;
    const out = await created({ tag: 'studio', versionId: versions[1], empty: true, seed: true });
    expect(out.auth.status).toBe('unseeded');
    expect(deployments.auth(versions[1]!, out.scopeId)).toBeUndefined();
    expect((await create({ tag: 'pr-8', versionId: versions[1], seed: true })).status).toBe(400);
    app = api();
    expect((await create({ tag: 'pr-9', versionId: versions[1], empty: true, seed: true })).status).toBe(503);
  });
});
