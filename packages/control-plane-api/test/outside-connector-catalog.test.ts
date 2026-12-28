import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { OUTSIDE_CONNECTOR_MANIFEST_MODULE, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, outsideConnectorReleaseOf, readOutsideConnectorRelease, relayConnectionUpsert, type OutsideConnectorNamespace } from '../src/index.js';

/**
 * #2614 (RFC §3): an outside provider's approved manifest is its catalog entry, the connect door holds
 * a connection to it (its fields and standing grants, never the caller's) and to the provider's current
 * release, and "Test connection" asks that release, in its script, as the connection.
 */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'outside-connector');
const PROVIDER = 'fixturebox';
const review = {
  reason: 'reviewed the fixture bundle',
  sourceReferences: [{ repository: 'https://example.test/acme/fixturebox-connector', commit: 'b'.repeat(40) }],
  isolationReview: {
    egressLimitedToDeclaredHosts: { met: true, evidence: 'the relay admits only the manifest hosts' },
    credentialBehindRelay: { met: true, evidence: 'the relay injects it' },
    resourceLimitsEnforced: { met: true, evidence: 'the dispatch sets them' },
  },
};

describe('an outside provider in the catalog and at the connect door (#2614)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const stored = new Map<string, Uint8Array>();
  const bytes = { get: async (k: string) => stored.get(k), put: async (k: string, v: Uint8Array) => void stored.set(k, v) };
  const person = platformActorId.parse(ulid());
  const acme = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid());
  const dispatched: unknown[][] = [];
  const namespace: OutsideConnectorNamespace = {
    get: (...args) => {
      dispatched.push(args);
      const digest = (args[2]!.outbound!.OUTSIDE_CONNECTOR as { digest: string }).digest;
      return {
        fetch: async (request: Request) => {
          const release = await readOutsideConnectorRelease({ bytes, provider: PROVIDER, digest });
          const at = join(dir, 'scripts', digest);
          for (const m of release.modules) {
            mkdirSync(dirname(join(at, m.name)), { recursive: true });
            writeFileSync(join(at, m.name), m.content);
          }
          const entry = (await import(/* @vite-ignore */ pathToFileURL(join(at, release.manifest.entry)).href)) as { default: { fetch(r: Request): Promise<Response> } };
          return entry.default.fetch(request);
        },
      };
    },
  };
  const route = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const release = async (version: string, over: Record<string, unknown> = {}) => {
    const manifest = { ...(JSON.parse(readFileSync(join(FIXTURE, OUTSIDE_CONNECTOR_MANIFEST_MODULE), 'utf8')) as Record<string, unknown>), ...over };
    const put = await route('PUT', `/connectors/outside/${PROVIDER}/releases`, {
      modules: [
        { name: 'worker.js', contentBase64: btoa(readFileSync(join(FIXTURE, 'worker.js'), 'utf8')) },
        { name: OUTSIDE_CONNECTOR_MANIFEST_MODULE, contentBase64: btoa(JSON.stringify({ ...manifest, packageVersion: version })) },
      ],
    });
    const { digest } = (await put.json()) as { digest: string };
    expect((await route('POST', `/connectors/outside/${PROVIDER}/releases/${digest}/approvals`, review)).status).toBe(201);
    return digest;
  };
  const connect = (secret: Record<string, string>, externalAccountRef?: string) =>
    route('POST', `/tenants/${acme}/connections`, {
      scopeId: scope,
      provider: PROVIDER,
      secret,
      grants: ['anything:else'],
      createdBy: principalId.parse(ulid()),
      ...(externalAccountRef ? { externalAccountRef } : {}),
    });
  const held = async (id: string) => (await host.admin.listConnections(person, { tenantId: acme })).find((c) => c.id === id)?.releaseDigest;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-outside-catalog-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
      outsideConnectorReleases: { bytes, deploy: async () => {}, namespace },
    });
    await host.admin.createTenant(person, { id: acme, slug: 'acme-outside', name: 'Acme' });
    await host.provisionScope(person, { tenantId: acme, scopeId: scope, vertical: 'docs' });
    await host.admin.activateScope(person, acme, scope);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists the current release as the catalog entry, and connects, grants and probes as it declares', async () => {
    const v1 = await release('2.0.0');
    const catalog = (await (await route('GET', `/tenants/${acme}/connectors/outside`)).json()) as { connectors: unknown[] };
    expect(catalog.connectors).toEqual([
      expect.objectContaining({ provider: PROVIDER, digest: v1, packageVersion: '2.0.0', grants: ['files:land'], credentialFields: [{ name: 'apiKey', sentTo: ['api.fixturebox.example'] }] }),
    ]);
    // What a connect or bind form is drawn from: the options its bindings take, as the release declares them.
    expect(catalog.connectors[0]).toMatchObject({ bindingOptions: [{ name: 'folder', type: 'string', required: true, maxLength: 256, label: 'Folder' }] });

    // A field the release does not ask for is refused before anything is stored.
    expect((await connect({ password: 'p' })).status).toBe(400);
    const res = await connect({ apiKey: 'k' }, 'acct-1');
    expect(res.status, await res.clone().text()).toBe(200);
    const { connectionId, granted } = (await res.json()) as { connectionId: string; granted: string[] };
    // The manifest's standing grants, never the caller's.
    expect(granted).toEqual(['files:land']);
    expect(await held(connectionId)).toBe(v1);

    const probe = await route('POST', `/tenants/${acme}/connections/${connectionId}/verify`);
    expect(await probe.json()).toMatchObject({ ok: true, accountRef: 'acct-1' });
    expect(dispatched.at(-1)![2]).toMatchObject({ outbound: { OUTSIDE_CONNECTOR: { digest: v1, connection: connectionId, tenant: acme } } });

    // A newer approval is the release a new connection runs; the existing one keeps its own on rotation.
    const v2 = await release('2.1.0');
    expect((await (await route('GET', `/tenants/${acme}/connectors/outside`)).json()) as unknown).toMatchObject({ connectors: [{ digest: v2 }] });
    expect((await connect({ apiKey: 'k2' }, 'acct-1')).status).toBe(200);
    expect(await held(connectionId)).toBe(v1);
    const second = (await (await connect({ apiKey: 'k3' }, 'acct-2')).json()) as { connectionId: string };
    expect(await held(second.connectionId)).toBe(v2);
  });

  it("leaves a connection made before its release was attached holding the release's grants on every scope, taken back before the pin and again after a failure", async () => {
    const other = scopeId.parse(ulid());
    await host.provisionScope(person, { tenantId: acme, scopeId: other, vertical: 'docs' });
    await host.admin.activateScope(person, acme, other);
    const upsert = (h: typeof host, options: Parameters<typeof relayConnectionUpsert>[3], externalAccountRef: string) =>
      relayConnectionUpsert(
        h,
        person,
        { tenantId: acme, scopeId: scope, provider: PROVIDER, secret: { apiKey: 'k' }, grants: ['anything:else'], createdBy: principalId.parse(ulid()), externalAccountRef },
        options,
      );
    const grantsOf = async (id: string) =>
      (await host.admin.listConnectionGrants(person, acme)).filter((g) => g.connectionId === id && g.revokedAt === null).map((g) => `${g.scopeId === scope ? 'a' : 'b'}:${g.permission}`).sort();
    const early = await upsert(host, {}, 'acct-early');
    await host.admin.grantToConnection(person, { connectionId: early.connectionId, permission: 'anything:else' as never, node: { tenantId: acme, scopeId: other }, grantedBy: person });
    expect(await grantsOf(early.connectionId)).toEqual(['a:anything:else', 'b:anything:else']);

    // The staff route's first pin touches no grant, so it refuses a connection holding a key the release does not name.
    const v4 = await release('4.0.0');
    const staff = await route('PUT', `/connectors/outside/${PROVIDER}/connections/${early.connectionId}/release`, { from: null, to: v4 });
    expect(staff.status).toBe(409);
    expect(await held(early.connectionId)).toBeNull();

    // One take-back fails: the connection stays unpinned, and the retry does all of it.
    let failures = 1;
    const flaky = new Proxy(host, {
      get: (target, key) => {
        if (key !== 'admin') return typeof target[key as keyof typeof target] === 'function' ? (target[key as keyof typeof target] as () => unknown).bind(target) : target[key as keyof typeof target];
        return new Proxy(target.admin, {
          get: (admin, name) => {
            const value = admin[name as keyof typeof admin];
            if (name !== 'revokeFromConnection') return typeof value === 'function' ? (value as () => unknown).bind(admin) : value;
            return async (...args: unknown[]) => {
              if (failures-- > 0) throw new Error('scope unreachable');
              return (value as (...a: unknown[]) => Promise<unknown>).apply(admin, args);
            };
          },
        });
      },
    }) as typeof host;
    const withRelease = { outsideRelease: outsideConnectorReleaseOf({ admin: host.admin, actor: person, bytes, compiled: () => false }) };
    await expect(upsert(flaky, withRelease, 'acct-early')).rejects.toThrow('scope unreachable');
    expect(await held(early.connectionId)).toBeNull();
    const pinned = await upsert(host, withRelease, 'acct-early');
    expect(pinned.connectionId).toBe(early.connectionId);
    expect(await grantsOf(early.connectionId)).toEqual(['a:files:land']);
    expect(await held(early.connectionId)).toBe(v4);
  });

  it("holds a vertical's own relay door to the release too, and refuses a credential short of a declared field", async () => {
    const sentTo = ['api.fixturebox.example'];
    const v3 = await release('3.0.0', { credentialFields: [{ name: 'apiKey', sentTo }, { name: 'accountId', sentTo }] });
    // The vertical's relay (/internal/connections/upsert) runs the core with the same reading the tenant's door does.
    const upsert = (secret: Record<string, string>) =>
      relayConnectionUpsert(
        host,
        person,
        { tenantId: acme, scopeId: scope, provider: PROVIDER, secret, grants: ['anything:else'], createdBy: principalId.parse(ulid()), externalAccountRef: 'acct-3' },
        { outsideRelease: outsideConnectorReleaseOf({ admin: host.admin, actor: person, bytes, compiled: () => false }) },
      );
    await expect(upsert({ apiKey: 'k', password: 'p' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/declares no credential field 'password'/) });
    await expect(upsert({ apiKey: 'k' })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/needs the credential field 'accountId'/) });
    const stored = await upsert({ apiKey: 'k', accountId: 'a' });
    expect(stored.granted).toEqual(['files:land']);
    expect(await held(stored.connectionId)).toBe(v3);

    // Where releases are not read, a connection that runs one is not written with the caller's own grants.
    await expect(
      relayConnectionUpsert(
        host,
        person,
        { tenantId: acme, scopeId: scope, provider: PROVIDER, secret: { apiKey: 'k', accountId: 'a' }, grants: ['anything:else'], createdBy: principalId.parse(ulid()), externalAccountRef: 'acct-3' },
        {},
      ),
    ).rejects.toMatchObject({ status: 503, message: expect.stringMatching(/try again/) });
    expect(await held(stored.connectionId)).toBe(v3);

    // A release that asks for no credential field is connected with none; an empty secret is still refused for a provider with no release.
    await release('3.1.0', { credentialFields: [] });
    await host.admin.revokeConnection(person, stored.connectionId);
    expect((await upsert({})).granted).toEqual(['files:land']);
    await expect(
      relayConnectionUpsert(
        host,
        person,
        { tenantId: acme, scopeId: scope, provider: 'plainbox', secret: {}, grants: [], createdBy: principalId.parse(ulid()) },
        { outsideRelease: outsideConnectorReleaseOf({ admin: host.admin, actor: person, bytes, compiled: () => false }) },
      ),
    ).rejects.toMatchObject({ status: 400 });

    // Release records it cannot read are the platform's failure, answered 503 to retry, never a 409 refusal.
    const unreadable = Object.assign(Object.create(host.admin) as typeof host.admin, {
      outsideConnectorReleases: () => Promise.reject(new Error('reset')),
    });
    await expect(outsideConnectorReleaseOf({ admin: unreadable, actor: person, bytes, compiled: () => false })(PROVIDER)).rejects.toMatchObject({
      status: 503,
    });
  });
});
