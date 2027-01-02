import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, unboundInstallsPage, type ScopeId, type UnboundInstall } from '@substrat-run/contracts';
import {
  createControlPlaneApi, DEV_ACTOR_HEADER, firstBuilderAuth, mintPushToken, pushTokenBuilderAuth, SERVICE_TOKEN_HEADER,
  tenantTokenAuth, UNSAFE_devPlatformActorAuth, type VerticalClient,
} from '../src/index.js';

/** `GET /unbound-installs`: the installs with no version bound, and what each one serves. */
describe('GET /unbound-installs', () => {
  const SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff };
  const t = tenantId.parse(ulid());
  const id = () => scopeId.parse(ulid());
  /** In creation order, so the directory pages them in this order. */
  const onRecord = id(), byName = id(), noScript = id(), gone = id(), unread = id(), bound = id(), preview = id(), staging = id();
  /** The script each app's name resolves to; `unreadable` fails to resolve. */
  const scripts: Record<string, string | undefined> = { shop: 'shop-serving', early: 'early-serving', retired: 'retired-serving' };
  let namespace: () => Promise<string[]>;
  const deployed = async () => ['shop-serving', 'early-serving'];
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const read = async (query = ''): Promise<{ entries: UnboundInstall[]; nextCursor: ScopeId | null }> => {
    const res = await app.request(`/unbound-installs${query}`, { headers });
    expect(res.status).toBe(200);
    return unboundInstallsPage.parse(await res.json());
  };
  const of = async (s: ScopeId) => (await read()).entries.find((e) => e.scopeId === s)!;
  const serving = async (slug: string) => {
    const versionId = ulid();
    await host.admin.publishVersion(staff, {
      id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p',
      migrationDigest: 'g', deploymentRef: `${slug}-${versionId.toLowerCase()}`,
    });
    await host.admin.admitVersion(staff, versionId);
    await host.admin.setVerticalServing(staff, slug, { ref: `${slug}-serving`, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    return versionId;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-unbound-installs-'));
    host = new SqliteScopeHost({ dir });
    namespace = deployed;
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: firstBuilderAuth(
        pushTokenBuilderAuth(SECRET),
        (req: Request) => (req.headers.get('x-test-builder') ? { actor: staff, tenantId: t, tenantSlug: 'acme' } : null),
      ),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: SECRET,
      pushTokenSecret: SECRET,
      resolveVertical: async (slug) => {
        if (slug === 'unreadable') throw new Error('the registry did not answer');
        const scriptRef = scripts[slug];
        return scriptRef ? ({ scriptRef } as VerticalClient) : undefined;
      },
      listNamespaceScripts: () => namespace(),
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    for (const slug of ['shop', 'early', 'bare', 'retired', 'unreadable']) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t });
    }
    const shopVersion = await serving('shop');
    await serving('retired');
    const install = async (s: ScopeId, vertical: string) => {
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(staff, t, s);
    };
    await install(onRecord, 'shop');
    await install(byName, 'early');
    await serving('early'); // served only after the install was made, so the install records no script
    await install(noScript, 'bare');
    await install(gone, 'retired');
    await install(unread, 'unreadable');
    await install(bound, 'shop');
    await host.admin.bindScopeVersion(staff, t, bound, shopVersion);
    const copy = { tenantId: t, vertical: 'early', kind: 'preview', forkedFrom: byName, forkedAt: new Date().toISOString() };
    await host.provisionScope(staff, { ...copy, scopeId: preview, slug: previewScopeSlug('early', 'pr-1') });
    await host.provisionScope(staff, { ...copy, scopeId: staging, slug: previewScopeSlug('early', 'staging') });
    await host.admin.activateScope(staff, t, staging); // an environment is defined over a live preview only
    await host.admin.defineEnvironment(staff, { tenantId: t, vertical: 'early', name: 'staging' });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names each unbound install with what it serves, and leaves out a bound one', async () => {
    const { entries, nextCursor } = await read();
    expect(nextCursor).toBeNull();
    expect(entries.map((e) => [e.scopeId, e.kind, e.scriptOnRecord, e.serves])).toEqual([
      [onRecord, 'production', 'shop-serving', 'its own script'],
      [byName, 'production', null, "the app's serving script by name"],
      [noScript, 'production', null, 'nothing'],
      [gone, 'production', 'retired-serving', 'nothing'],
      [unread, 'production', null, 'not known'],
      [preview, 'preview', null, "the app's serving script by name"],
      [staging, 'environment', null, "the app's serving script by name"],
    ]);
    expect(entries.find((e) => e.scopeId === staging)!.environment).toBe('staging');
    expect(entries.find((e) => e.scopeId === byName)!.bySlug).toEqual({ resolved: 'script', script: 'early-serving', exists: true });
    expect(entries.find((e) => e.scopeId === noScript)!.bySlug).toEqual({ resolved: 'nothing' });
    expect(entries.find((e) => e.scopeId === unread)!.bySlug).toEqual({ resolved: 'not known' });
    expect(entries.find((e) => e.scopeId === gone)!.bySlug).toEqual({ resolved: 'script', script: 'retired-serving', exists: false });
  });

  it.each([
    ['fails', async (): Promise<string[]> => { throw new Error('no answer'); }],
    ['names nothing', async () => []],
  ])('answers not known, never nothing, when the namespace listing %s', async (_, listing) => {
    namespace = listing;
    try {
      const { entries } = await read();
      expect(entries.map((e) => [e.scopeId, e.serves])).toEqual([
        [onRecord, 'not known'], [byName, 'not known'], [noScript, 'nothing'], [gone, 'not known'], [unread, 'not known'],
        [preview, 'not known'], [staging, 'not known'],
      ]);
      expect(entries[1]!.bySlug).toEqual({ resolved: 'script', script: 'early-serving', exists: null });
    } finally {
      namespace = deployed;
    }
  });

  it('answers not known for a provision record or an environment it cannot read', async () => {
    const down = async () => { throw new Error('no answer'); };
    const spies = [
      vi.spyOn(host.admin, 'listOpsFailures').mockImplementation(down),
      vi.spyOn(host.admin, 'listEnvironments').mockImplementation(down),
    ];
    try {
      const entry = await of(staging);
      expect([entry.kind, entry.environment, entry.provision]).toEqual(['not known', null, { recorded: null, lastOutcome: null, at: null }]);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('says what is on record of the last provision', async () => {
    expect((await of(byName)).provision).toEqual({ recorded: false, lastOutcome: null, at: null });
    await host.admin.markScopeProvisioned(staff, t, byName, ulid());
    expect((await of(byName)).provision).toMatchObject({ recorded: true, lastOutcome: 'succeeded', at: expect.any(String) });
    await new Promise((r) => setTimeout(r, 5)); // the two rows need different instants to have an order
    await host.admin.recordOpsFailure({
      actor: staff, operation: 'sweep.provision-reconcile', tenantId: null, scopeId: byName, message: 'three tries',
    });
    expect((await of(byName)).provision).toMatchObject({ recorded: true, lastOutcome: 'failed' });
  });

  it('pages by the directory’s scopes, and filters by app and status', async () => {
    const first = await read('?limit=6');
    expect(first.entries.map((e) => e.scopeId)).toEqual([onRecord, byName, noScript, gone, unread]);
    expect(first.nextCursor).toBe(bound);
    const second = await read(`?limit=6&cursor=${first.nextCursor}`);
    expect([second.entries.map((e) => e.scopeId), second.nextCursor]).toEqual([[preview, staging], null]);
    expect((await read('?vertical=shop')).entries.map((e) => e.scopeId)).toEqual([onRecord]);
    expect((await read('?status=provisioning')).entries.map((e) => e.scopeId)).toEqual([preview]);
    expect((await app.request('/unbound-installs?limit=101', { headers })).status).toBe(400);
  });

  it('writes nothing', async () => {
    const state = async () => [await host.admin.listScopes(staff), await host.admin.auditLog(staff), await host.admin.listOpsFailures(staff)];
    const before = await state();
    await read();
    expect(await state()).toEqual(before);
  });

  it('is refused to a tenant token, a push token and a builder', async () => {
    const minted = await app.request('/tenant-tokens', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: t }),
    });
    const { token } = (await minted.json()) as { token: string };
    const push = await mintPushToken(SECRET, { actor: staff, tenantId: t, tenantSlug: 'acme' });
    const status = async (h: Record<string, string>) => (await app.request('/unbound-installs', { headers: h })).status;
    expect([
      await status({ [SERVICE_TOKEN_HEADER]: token }),
      await status({ [SERVICE_TOKEN_HEADER]: push }),
      await status({ 'x-test-builder': '1' }),
    ]).toEqual([403, 403, 403]);
  });
});
