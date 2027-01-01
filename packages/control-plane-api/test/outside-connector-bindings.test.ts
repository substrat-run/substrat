import { createControlPlaneApi } from './setup/build-fixtures.js';
import { CONNECTOR_STATE_USAGE_KEY } from '@substrat-run/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  OUTSIDE_CONNECTOR_MANIFEST_MODULE,
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  verticalConnectorStateKey,
  type Connection,
} from '@substrat-run/contracts';
import { assertAllowed, ulid, undeclaredOperations, webCryptoSecretBox, type FetchLike, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import {
  DEV_ACTOR_HEADER,
  UNSAFE_devPlatformActorAuth,
  outsideConnectorBinder,
  outsideConnectorBindings,
  outsideConnectorSweeper,
  readOutsideConnectorRelease,
  relayConnectionBindings,
  revokeOutsideConnectorRelease,
  type OutsideConnectorNamespace,
  type OutsideConnectorRelease,
  type OutsideConnectorRunDeps,
  type OutsideConnectorTransport,
} from '../src/index.js';

/**
 * #2614 (outside-connectors.md §3, §5): an outside connection bound and polled by the release it runs.
 * The release normalises a binding's options, and a sweep's answer is landed by the platform, in the
 * bound scope, as the connection, through the binding's operation only. Over the pure host, with the
 * fixture release run in this process as its script would run it.
 */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'outside-connector');
const PROVIDER = 'fixturebox';
const LAND = permissionKey.parse('files:land');
const FETCH = (() => Promise.reject(new Error('unused'))) as unknown as FetchLike;
const review = {
  reason: 'reviewed the fixture bundle',
  sourceReferences: [{ repository: 'https://example.test/acme/fixturebox-connector', commit: 'c'.repeat(40) }],
  isolationReview: {
    egressLimitedToDeclaredHosts: { met: true, evidence: 'it reaches no network' },
    credentialBehindRelay: { met: true, evidence: 'it is handed no credential' },
    resourceLimitsEnforced: { met: true, evidence: 'the test runs it in its own process' },
  },
};

describe('an outside connection bound and swept through its release (#2614)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let row: Connection;
  let digest: string;
  let app: ReturnType<typeof createControlPlaneApi>;
  const landed: { scopeId: unknown; input: unknown }[] = [];
  const stored = new Map<string, Uint8Array>();
  const bytes = { get: async (k: string) => stored.get(k), put: async (k: string, v: Uint8Array) => void stored.set(k, v) };
  const person = platformActorId.parse(ulid());
  const tenant = tenantIdSchema.parse(ulid());
  const [a, b] = [scopeIdSchema.parse(ulid()), scopeIdSchema.parse(ulid())];
  const docs: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@acme/docs',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: 'files:land', description: 'land a file' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'docs',
    }),
    ...undeclaredOperations('a test fixture standing in for the landing operation', {
      'docs/land': (async (ctx, input) => {
        assertAllowed(await ctx.check(LAND));
        landed.push({ scopeId: ctx.scopeId, input });
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };
  /** Every call that reached the release, by role. */
  const reached: string[] = [];
  /** The release answers: its modules written out, its entry imported. */
  const run: OutsideConnectorTransport = async (release: OutsideConnectorRelease, request: Request) => {
    reached.push(((await request.clone().json()) as { role: string }).role);
    const at = join(dir, 'releases', release.digest);
    for (const m of release.modules) {
      mkdirSync(dirname(join(at, m.name)), { recursive: true });
      writeFileSync(join(at, m.name), m.content);
    }
    const entry = (await import(/* @vite-ignore */ pathToFileURL(join(at, release.manifest.entry)).href)) as { default: { fetch(r: Request): Promise<Response> } };
    return entry.default.fetch(request);
  };
  const deps = (): OutsideConnectorRunDeps => ({ host, actor: person, bytes, transport: () => run, now: () => '2026-12-16T10:00:00.000Z' });
  const target = (scopeId: string, options: Record<string, unknown>) => ({ tenantId: tenant, scopeId, vertical: 'docs', operation: 'docs/land', permission: LAND, ...options });
  const cursorOf = (scopeId: string) => host.admin.getConnectorState(row.id, verticalConnectorStateKey(scopeId, 'cursor'), { tenantId: tenant });
  const sweep = () => outsideConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH });
  /** The release's script as the staff door reaches it: through its namespace, run in this process. */
  const namespace: OutsideConnectorNamespace = {
    get: (...args) => ({
      fetch: async (request: Request) => {
        const named = (args[2]!.outbound!.OUTSIDE_CONNECTOR as { digest: string }).digest;
        return run(await readOutsideConnectorRelease({ bytes, provider: PROVIDER, digest: named }), request);
      },
    }),
  };
  const route = (method: string, path: string, body: unknown) =>
    app.request(path, { method, headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-outside-bindings-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    host.registerModule(docs);
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
      outsideConnectorReleases: { bytes, namespace },
    });
    const manifest = readFileSync(join(FIXTURE, OUTSIDE_CONNECTOR_MANIFEST_MODULE), 'utf8');
    const put = await route('PUT', `/connectors/outside/${PROVIDER}/releases`, {
      modules: [
        { name: 'worker.js', contentBase64: btoa(readFileSync(join(FIXTURE, 'worker.js'), 'utf8')) },
        { name: OUTSIDE_CONNECTOR_MANIFEST_MODULE, contentBase64: btoa(manifest) },
      ],
    });
    expect(put.status, await put.clone().text()).toBeLessThan(300);
    ({ digest } = (await put.json()) as { digest: string });
    expect((await route('POST', `/connectors/outside/${PROVIDER}/releases/${digest}/approvals`, review)).status).toBe(201);

    await host.admin.createTenant(person, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'Acme' });
    await host.admin.grantEntitlement(person, tenant, 'docs');
    await host.admin.registerVertical(person, { slug: 'docs', name: 'Docs', source: 'builtin' });
    for (const s of [a, b]) {
      await host.provisionScope(person, { tenantId: tenant, scopeId: s, jurisdiction: 'eu', vertical: 'docs' });
      await host.admin.activateScope(person, tenant, s);
    }
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(person, { id, tenantId: tenant, vertical: 'docs', provider: PROVIDER, label: 'Fixturebox', secret: { apiKey: 'k' } });
    expect(await host.admin.selectOutsideConnectorRelease!(person, { connectionId: id, from: null, to: digest, approvalId: 'A1' })).toBe(true);
    await host.admin.grantToConnection(person, { connectionId: id, permission: LAND, node: { tenantId: tenant, scopeId: a }, grantedBy: person });
    row = (await host.admin.listConnections(person, { tenantId: tenant })).find((c) => c.id === id)!;
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("binds through the release's own bind, and only a scope the connection holds the key on", async () => {
    const binder = outsideConnectorBinder(deps());
    await expect(binder.bind(host, row, target(b, { folder: '/Inbox' }))).rejects.toThrow(/does not hold 'files:land' on scope/);
    // The release judges the options: what it refuses is never written.
    await expect(binder.bind(host, row, target(a, { folder: 'Inbox' }))).rejects.toThrow(/release refused the binding: a folder is an absolute path/);
    expect(await binder.list(host, row)).toEqual([]);

    // What it accepts is stored as it normalised it, and listed as it was declared.
    expect(await binder.bind(host, row, target(a, { folder: '/Inbox' }))).toMatchObject({ scopeId: a, folder: '/inbox', operation: 'docs/land' });
    expect(await binder.list(host, row)).toEqual([{ scopeId: a, operation: 'docs/land', permission: LAND, folder: '/Inbox' }]);
  });

  it("refuses options outside its manifest's declaration before the release is called, at the binder and the staff door", async () => {
    const binder = outsideConnectorBinder(deps());
    const before = await binder.list(host, row);
    reached.length = 0;
    for (const [options, says] of [
      [{}, /'folder': /],
      [{ folder: 42 }, /'folder': /],
      [{ folder: '/'.repeat(257) }, /'folder': /],
      [{ folder: '/Inbox', currency: 'SEK' }, /it declares no option 'currency'/],
    ] as const) {
      await expect(binder.bind(host, row, target(a, options))).rejects.toMatchObject({ status: 422, message: expect.stringMatching(says) });
    }
    const res = await route('PUT', `/tenants/${tenant}/connections/${row.id}/bindings/${a}`, { operation: 'docs/land', permission: LAND, folder: '/Inbox', currency: 'SEK' });
    expect(res.status, await res.clone().text()).toBe(422);
    expect(await res.json()).toMatchObject({ detail: expect.stringContaining("does not take these binding options: it declares no option 'currency'") });
    expect(reached).toEqual([]);
    expect(await binder.list(host, row)).toEqual(before);
  });

  it('binds from the staff door with options only its release judges, and the relay reads them back as bound', async () => {
    const bind = (folder: string) =>
      route('PUT', `/tenants/${tenant}/connections/${row.id}/bindings/${a}`, { operation: 'docs/land', permission: LAND, folder });
    // An option no built-in schema names reaches the release once its manifest declares it, and its own bind judges it.
    const res = await bind('/Docs');
    expect(res.status, await res.clone().text()).toBe(200);
    // The vertical's relay read (/internal/connections/bindings) lists it, with the options its bind answered, uncut.
    const { bindings } = await relayConnectionBindings(host, person, { tenantId: tenant, scopeId: a, health: true }, { proven: true, bindings: outsideConnectorBindings });
    expect(bindings).toEqual([expect.objectContaining({ connectionId: row.id, options: { folder: '/docs' } })]);
  });

  it('calls nothing for a bound scope nothing can land in (#4141)', async () => {
    await outsideConnectorBinder(deps()).bind(host, row, target(a, { folder: '/Inbox' }));
    const before = await cursorOf(a);
    const swept = await outsideConnectorSweeper(deps(), row)(host, row.id, { fetch: FETCH, inactiveScopes: new Set([a]) });
    expect(swept).toEqual({ found: 0, failed: [], landed: 0 });
    expect(await cursorOf(a)).toEqual(before);
  });

  it("lands what the release read in the bound scope, through the binding's operation only, and moves the cursor only after", async () => {
    const binder = outsideConnectorBinder(deps());
    await binder.bind(host, row, target(a, { folder: '/Inbox' }));
    landed.length = 0;
    const before = Number((await cursorOf(a)) ?? 0);

    expect(await sweep()).toEqual({ found: 1, failed: [], landed: 1 });
    expect(landed).toEqual([{ scopeId: a, input: { folder: '/inbox', item: before + 1 } }]);
    expect(await cursorOf(a)).toBe(before + 1);

    // A landing through any other operation is refused whole: nothing lands, and the cursor stays.
    await binder.bind(host, row, target(a, { folder: '/stray' }));
    expect(await sweep()).toEqual({ found: 1, failed: [{ scopeId: a, error: expect.stringMatching(/'docs\/elsewhere', not its binding's 'docs\/land'; nothing was landed/), whole: true }], landed: 0 });
    expect(landed).toHaveLength(1);
    expect(await cursorOf(a)).toBe(before + 1);

    // An answer whose state writes would take the scope's state over the cap is refused whole, before
    // anything lands: the next pass reads the same cursor, and lands nothing twice.
    await host.admin.putConnectorState(row.id, verticalConnectorStateKey(a, 'kept'), 'y'.repeat(300 * 1024), { tenantId: tenant });
    await binder.bind(host, row, target(a, { folder: '/grow' }));
    expect(await sweep()).toEqual({ found: 1, failed: [{ scopeId: a, error: expect.stringMatching(/^the app's connector stopped: it would keep \d+ KiB of state for one app it is bound to, over the 512 KiB it may keep\./), whole: true }], landed: 0 });
    expect(landed).toHaveLength(1);
    expect(await cursorOf(a)).toBe(before + 1);
    const lastError = async () => (await host.admin.listConnections(person, { tenantId: tenant })).find((c) => c.id === row.id)?.lastError;
    expect(await lastError()).toMatch(/^the app's connector stopped: it would keep \d+ KiB/);

    // State already kept over the cap: the call is not made, and the team's line stays the last error,
    // with no "could not be called" recorded over it.
    await host.admin.putConnectorState(row.id, verticalConnectorStateKey(a, 'also'), 'z'.repeat(300 * 1024), { tenantId: tenant });
    expect((await sweep()).failed).toEqual([{ scopeId: a, error: expect.stringMatching(/^the app's connector stopped: it would keep \d+ KiB of state for one app/), whole: true }]);
    expect(await lastError()).toMatch(/^the app's connector stopped: it would keep \d+ KiB of state for one app/);
    expect(landed).toHaveLength(1);
    await host.admin.putConnectorState(row.id, verticalConnectorStateKey(a, 'also'), null, { tenantId: tenant });
    await host.admin.putConnectorState(row.id, verticalConnectorStateKey(a, 'kept'), null, { tenantId: tenant });

    // An unbind drops that scope's notice of state near full, and leaves another scope's: nothing calls it again to.
    await host.admin.putConnectorState(row.id, CONNECTOR_STATE_USAGE_KEY, { gone: { limit: 'keys', percent: 95 }, [a]: { limit: 'bytes', percent: 81 } }, { tenantId: tenant });
    await outsideConnectorBinder(deps()).unbind(host, row, 'gone');
    expect(await host.admin.getConnectorState(row.id, CONNECTOR_STATE_USAGE_KEY, { tenantId: tenant })).toEqual({ [a]: { limit: 'bytes', percent: 81 } });
    await host.admin.putConnectorState(row.id, CONNECTOR_STATE_USAGE_KEY, null, { tenantId: tenant });

    // A revoked release is not called at all: the connection's pass fails.
    await revokeOutsideConnectorRelease({ admin: host.admin, actor: person, provider: PROVIDER, digest, reason: 'withdrawn', emergency: true, sleep: async () => {} });
    await expect(sweep()).rejects.toMatchObject({ status: 403 });
    expect(landed).toHaveLength(1);
  });
});
