import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { OUTSIDE_CONNECTOR_MANIFEST_MODULE, connectionId, platformActorId, tenantId, type PlatformActorId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type HostAdmin } from '@substrat-run/kernel';
import {
  DEV_ACTOR_HEADER,
  OUTSIDE_CONNECTOR_INCOMPATIBLE_REASON,
  OUTSIDE_CONNECTOR_ISOLATION_UNMET_REASON,
  OUTSIDE_CONNECTOR_NOT_APPROVED_REASON,
  OUTSIDE_CONNECTOR_SELECTED_REASON,
  OUTSIDE_CONNECTOR_SELECTION_MOVED_REASON,
  PLATFORM_ENTRY_MODULE,
  UNSAFE_devPlatformActorAuth,
  bundleDigestOf,
  liveOutsideConnectorApproval,
  outsideConnectorMoveProblems,
  outsideConnectorReleaseKey,
  selectOutsideConnectorRelease,
  storeOutsideConnectorRelease,
} from '../src/index.js';
import { currentOutsideConnectorRelease, outsideConnectorProviders } from '../src/outside-connectors.js';

/**
 * #2614 (outside-connectors.md §2): an outside connector's release is stored under the digest the
 * control plane takes of its bytes (#3612's `bundleDigestOf`), and admitted only while a person's
 * approval of that digest is live. Through the real routes over the pure host.
 */
const enc = (s: string) => new TextEncoder().encode(s);
const b64 = (s: string) => btoa(s);
const manifest = (over: Record<string, unknown> = {}) => ({
  provider: 'docbox',
  packageName: '@acme/docbox-connector',
  packageVersion: '1.0.0',
  protocolMajor: 1,
  entry: 'index.js',
  roles: ['probe', 'sweep'],
  grants: ['files:land'],
  outbound: ['api.docbox.example'],
  credentialFields: [{ name: 'apiKey', sentTo: ['api.docbox.example'] }],
  ...over,
});
const SOURCE = 'export default { async fetch() { return new Response("ok") } }';
const upload = (over: Record<string, unknown> = {}, extra: { name: string; contentBase64: string }[] = []) => ({
  modules: [
    { name: 'index.js', contentBase64: b64(SOURCE) },
    { name: OUTSIDE_CONNECTOR_MANIFEST_MODULE, contentBase64: b64(JSON.stringify(manifest(over))) },
    ...extra,
  ],
});
const review = (credentialMet: boolean) => ({
  reason: 'reviewed the bundle and its import closure',
  sourceReferences: [{ repository: 'https://example.test/acme/docbox-connector', commit: 'a'.repeat(40) }],
  isolationReview: {
    egressLimitedToDeclaredHosts: { met: true, evidence: 'the manifest names one host' },
    credentialBehindRelay: { met: credentialMet, evidence: 'no relay runs it yet' },
    resourceLimitsEnforced: { met: true, evidence: 'the namespace limits' },
  },
});

describe('an outside connector release, admitted on its bytes (#2614)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const stored = new Map<string, Uint8Array>();
  const person = platformActorId.parse(ulid());
  const token = platformActorId.parse(ulid());
  const as = (actor: string) => ({ [DEV_ACTOR_HEADER]: actor, 'content-type': 'application/json' });
  const call = (method: string, path: string, body?: unknown, actor: string = person) =>
    app.request(path, { method, headers: as(actor), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-outside-connectors-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
      connectionInspectors: { fortnox: {} as never },
      outsideConnectorReleases: {
        bytes: { get: async (k) => stored.get(k), put: async (k, v) => void stored.set(k, v) },
      },
    });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stores the bytes under their digest, admits nothing until a person approves it, and nothing once revoked', async () => {
    const put = await call('PUT', '/connectors/outside/docbox/releases', upload());
    expect(put.status, await put.clone().text()).toBe(201);
    const { digest } = (await put.json()) as { digest: string };
    const modules = upload().modules.map((m) => ({ name: m.name, content: enc(atob(m.contentBase64)), contentType: '' }));
    expect(digest).toBe(await bundleDigestOf(modules));
    // The same bytes again write nothing new.
    expect((await call('PUT', '/connectors/outside/docbox/releases', upload())).status).toBe(200);

    const base = `/connectors/outside/docbox/releases/${digest}`;
    const refused = await call('POST', `${base}/admission`);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON });
    // A service token approves nothing, even though it resolves to staff.
    expect((await call('POST', `${base}/approvals`, review(true), token)).status).toBe(403);

    const approved = await call('POST', `${base}/approvals`, review(false));
    expect(approved.status, await approved.clone().text()).toBe(201);
    const { approval } = (await approved.json()) as { approval: { approvalId: string; approvedBy: string; unmet: string[] } };
    // The unmet condition is recorded and shown, and blocks every use of the release (RFC Q3).
    expect(approval).toMatchObject({ approvedBy: person, unmet: ['credentialBehindRelay'] });
    expect(await (await call('GET', base)).json()).toMatchObject({ approval: { unmet: ['credentialBehindRelay'] } });
    const unmet = await call('POST', `${base}/admission`);
    expect(unmet.status).toBe(403);
    expect(await unmet.json()).toMatchObject({ reason: OUTSIDE_CONNECTOR_ISOLATION_UNMET_REASON, detail: expect.stringContaining('credentialBehindRelay') });
    expect((await call('POST', `${base}/approvals`, review(true))).status).toBe(409);

    const rows = await host.admin.auditLog(person, { action: 'approveOutsideConnectorRelease' });
    expect(rows.find((r) => (r.after as { digest?: string }).digest === digest)).toMatchObject({
      actor: person,
      after: { provider: 'docbox', approvalId: approval.approvalId, manifest: manifest() },
    });

    const revoked = await call('POST', `${base}/revoke`, { reason: 'withdrawn by its author' });
    expect(await revoked.json()).toMatchObject({ revoked: approval.approvalId });
    expect((await call('POST', `${base}/admission`)).status).toBe(403);
    expect((await call('POST', `${base}/revoke`, { reason: 'again' })).status).toBe(409);
    // Approved again with every condition met, the same digest is admitted.
    expect((await call('POST', `${base}/approvals`, review(true))).status).toBe(201);
    expect((await call('POST', `${base}/admission`)).status).toBe(200);
  });

  it.each([
    { what: 'a provider a compiled connector owns', path: 'fortnox', body: upload({ provider: 'fortnox' }), status: 409 },
    { what: 'a dotted, vertical-defined provider', path: 'acme.docbox', body: upload({ provider: 'acme.docbox' }), status: 422 },
    { what: 'a manifest naming another provider', path: 'docbox', body: upload({ provider: 'other' }), status: 422 },
    { what: 'a protocol major this platform does not speak', path: 'docbox', body: upload({ protocolMajor: 2 }), status: 422 },
    { what: 'an entry that is not a module', path: 'docbox', body: upload({ entry: 'missing.js' }), status: 422 },
    { what: 'a module the platform adds, which the digest leaves out', path: 'docbox', body: upload({}, [{ name: `./${PLATFORM_ENTRY_MODULE}`, contentBase64: b64('x') }]), status: 422 },
    { what: 'no manifest', path: 'docbox', body: { modules: [{ name: 'index.js', contentBase64: b64(SOURCE) }] }, status: 422 },
    { what: 'a binding option named for a key every binding carries', path: 'docbox', body: upload({ bindingOptions: [{ name: 'scopeId', type: 'string' }] }), status: 422 },
    { what: 'a binding option declared twice', path: 'docbox', body: upload({ bindingOptions: [{ name: 'folder', type: 'string' }, { name: 'folder', type: 'boolean' }] }), status: 422 },
    { what: 'a binding option whose least is above its most', path: 'docbox', body: upload({ bindingOptions: [{ name: 'depth', type: 'integer', min: 5, max: 1 }] }), status: 422 },
    { what: 'a binding option of a shape the platform does not check', path: 'docbox', body: upload({ bindingOptions: [{ name: 'folder', type: 'string', pattern: '^/' }] }), status: 422 },
  ])('refuses an upload of $what', async ({ path, body, status }) => {
    const res = await call('PUT', `/connectors/outside/${path}/releases`, body);
    expect(res.status, await res.clone().text()).toBe(status);
  });

  it('refuses stored bytes that are not the ones their digest names', async () => {
    const put = await call('PUT', '/connectors/outside/tampered/releases', upload({ provider: 'tampered' }));
    const { digest } = (await put.json()) as { digest: string };
    const key = outsideConnectorReleaseKey('tampered', digest);
    const body = JSON.parse(new TextDecoder().decode(stored.get(key)!)) as { modules: { name: string; contentBase64: string }[] };
    body.modules[0]!.contentBase64 = b64(`${SOURCE}\n// changed`);
    stored.set(key, enc(JSON.stringify(body)));
    for (const [method, path] of [['GET', ''], ['POST', '/approvals']] as const) {
      const res = await call(method, `/connectors/outside/tampered/releases/${digest}${path}`, method === 'POST' ? review(true) : undefined);
      expect(res.status).toBe(409);
    }
  });

  it("keeps a release's upload and approval once the admin log no longer holds their rows (K-70)", async () => {
    const provider = 'keptbox';
    const bytes = { get: async (k: string) => stored.get(k), put: async (k: string, v: Uint8Array) => void stored.set(k, v) };
    const put = await call('PUT', `/connectors/outside/${provider}/releases`, upload({ provider }));
    const { digest } = (await put.json()) as { digest: string };
    expect((await call('POST', `/connectors/outside/${provider}/releases/${digest}/approvals`, review(true))).status).toBe(201);

    // The window prunes every row of the release's life.
    const raw = new Database(join(dir, '_directory.sqlite'));
    raw.prepare("DELETE FROM _substrat_admin_log WHERE action LIKE '%OutsideConnectorRelease'").run();
    raw.close();

    // Still approved, still the provider's current release and listed, and the same bytes still a repeat.
    expect((await call('POST', `/connectors/outside/${provider}/releases/${digest}/admission`)).status).toBe(200);
    expect(await liveOutsideConnectorApproval({ admin: host.admin, actor: person, provider, digest })).toMatchObject({ approvedBy: person, unmet: [] });
    expect((await currentOutsideConnectorRelease({ admin: host.admin, actor: person, bytes, provider }))?.release.digest).toBe(digest);
    expect(await outsideConnectorProviders({ admin: host.admin, actor: person })).toContain(provider);
    const again = await storeOutsideConnectorRelease({ admin: host.admin, actor: person, bytes, provider, compiledProviders: new Set(), body: upload({ provider }) });
    expect(again.stored).toBe(false);
  });

  it('writes the upload row on a retry whose first try stored the bytes and failed to record them', async () => {
    let fail = true;
    const admin = new Proxy(host.admin, {
      get: (target, key, receiver) =>
        key === 'recordOutsideConnectorRelease'
          ? async (...args: Parameters<NonNullable<HostAdmin['recordOutsideConnectorRelease']>>) => {
              if (fail) {
                fail = false;
                throw new Error('directory unreachable');
              }
              return target.recordOutsideConnectorRelease!(...args);
            }
          : Reflect.get(target, key, receiver),
    });
    const bytes = { get: async (k: string) => stored.get(k), put: async (k: string, v: Uint8Array) => void stored.set(k, v) };
    const store = () => storeOutsideConnectorRelease({
      admin, actor: person, bytes, provider: 'retried', compiledProviders: new Set(), body: upload({ provider: 'retried' }),
    });
    await expect(store()).rejects.toThrow('directory unreachable');
    const { release, stored: recorded } = await store();
    expect(stored.has(outsideConnectorReleaseKey('retried', release.digest))).toBe(true);
    expect(recorded).toBe(true);
    const rows = (await host.admin.auditLog(person, { action: 'uploadOutsideConnectorRelease' }))
      .filter((r) => (r.after as { digest?: string }).digest === release.digest);
    expect(rows).toHaveLength(1);
    // Recorded now, the same upload again is a repeat.
    expect((await store()).stored).toBe(false);
  });

  // RFC §3, Q2: a connection chooses its release by digest, and moves between approved ones explicitly.
  describe('a connection chooses the release it runs', () => {
    const PROVIDER = 'pinbox';
    const acme = tenantId.parse(ulid());
    const bytes = { get: async (k: string) => stored.get(k), put: async (k: string, v: Uint8Array) => void stored.set(k, v) };
    /** An approved release of this provider, its manifest as `over` says. */
    const approvedRelease = async (over: Record<string, unknown>) => {
      const put = await call('PUT', `/connectors/outside/${PROVIDER}/releases`, upload({ provider: PROVIDER, ...over }));
      const { digest } = (await put.json()) as { digest: string };
      expect((await call('POST', `/connectors/outside/${PROVIDER}/releases/${digest}/approvals`, review(true))).status).toBe(201);
      return digest;
    };
    const connect = async (provider = PROVIDER) => {
      const id = connectionId.parse(ulid());
      await host.admin.createConnection(person, { id, tenantId: acme, vertical: 'todo', provider, label: provider, externalAccountRef: id, secret: { apiKey: 'k' } });
      return id;
    };
    const move = (id: string, from: string | null, to: string, actor: string = person, provider = PROVIDER) =>
      call('PUT', `/connectors/outside/${provider}/connections/${id}/release`, { from, to }, actor);
    const held = async (id: string) => (await host.admin.listConnections(person, { tenantId: acme })).find((c) => c.id === id)!.releaseDigest;
    const revoke = (digest: string, body: Record<string, unknown>) => call('POST', `/connectors/outside/${PROVIDER}/releases/${digest}/revoke`, body);

    beforeAll(async () => {
      await host.admin.createTenant(person, { id: acme, slug: 'acme-pinned', name: 'Acme' });
    });

    it('chooses, upgrades, rolls back, holds back a normal revoke, and leaves a release revoked as an emergency', async () => {
      const [v1, v2] = [await approvedRelease({ packageVersion: '1.0.0' }), await approvedRelease({ packageVersion: '1.1.0', outbound: ['api.docbox.example', 'eu.docbox.example'] })];
      const id = await connect();
      expect(await held(id)).toBeNull();

      // A service token moves nothing.
      expect((await move(id, null, v1, token)).status).toBe(403);
      const chosen = await move(id, null, v1);
      expect(chosen.status, await chosen.clone().text()).toBe(200);
      expect(await chosen.json()).toMatchObject({ connectionId: id, digest: v1, moved: true });
      // Asked again, it is already there, and nothing is written.
      expect(await (await move(id, null, v1)).json()).toMatchObject({ moved: false });
      // A caller that read another digest moves nothing.
      const stale = await move(id, 'f'.repeat(64), v2);
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ reason: OUTSIDE_CONNECTOR_SELECTION_MOVED_REASON });

      const blocked = await revoke(v1, { reason: 'superseded' });
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toMatchObject({ reason: OUTSIDE_CONNECTOR_SELECTED_REASON, detail: expect.stringContaining(id) });
      expect((await call('POST', `/connectors/outside/${PROVIDER}/releases/${v1}/admission`)).status).toBe(200);

      expect((await move(id, v1, v2)).status).toBe(200);
      expect((await move(id, v2, v1)).status).toBe(200);
      expect(await held(id)).toBe(v1);
      expect(await host.admin.auditLog(person, { tenantId: acme, action: 'selectOutsideConnectorRelease' })).toHaveLength(3);

      // Revoked as an emergency while held: refused at every use, and the connection can still leave it.
      expect((await revoke(v1, { reason: 'leaks', emergency: true })).status).toBe(200);
      expect((await call('POST', `/connectors/outside/${PROVIDER}/releases/${v1}/admission`)).status).toBe(403);
      expect((await move(id, v1, v2)).status).toBe(200);
      const back = await move(id, v2, v1);
      expect(back.status).toBe(403);
      expect(await back.json()).toMatchObject({ reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON });
      expect(await held(id)).toBe(v2);
    });

    it('refuses a move whose release asks for other grants or credential fields, naming them', async () => {
      const [v1, v2] = [await approvedRelease({ packageVersion: '2.0.0' }), await approvedRelease({ packageVersion: '3.0.0', grants: ['files:land', 'files:read'] })];
      const id = await connect();
      expect((await move(id, null, v1)).status).toBe(200);
      const refused = await move(id, v1, v2);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ reason: OUTSIDE_CONNECTOR_INCOMPATIBLE_REASON, detail: expect.stringContaining('the standing grants (files:land → files:land, files:read)') });
      expect(await held(id)).toBe(v1);
    });

    it('finds no connection of another provider, none revoked, and none that does not exist', async () => {
      const v1 = await approvedRelease({ packageVersion: '4.0.0' });
      const [other, gone] = [await connect('docbox'), await connect()];
      await host.admin.revokeConnection(person, gone);
      for (const id of [other, gone, connectionId.parse(ulid())]) expect((await move(id, null, v1)).status).toBe(404);
    });

    it('answers 409 when the release is revoked between its admission and the move', async () => {
      const v1 = await approvedRelease({ packageVersion: '5.0.0' });
      const id = await connect();
      const admin = new Proxy(host.admin, {
        get: (target, key, receiver) =>
          key === 'selectOutsideConnectorRelease'
            ? async (...args: Parameters<NonNullable<HostAdmin['selectOutsideConnectorRelease']>>) => {
                expect((await revoke(v1, { reason: 'withdrawn' })).status).toBe(200);
                return target.selectOutsideConnectorRelease!(...args);
              }
            : Reflect.get(target, key, receiver),
      });
      await expect(selectOutsideConnectorRelease({ admin, actor: person, bytes, provider: PROVIDER, connectionId: id, from: null, to: v1 }))
        .rejects.toMatchObject({ extensions: { reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON } });
    });

    it.each([
      { what: 'the protocol major', over: { protocolMajor: 2 }, says: 'the protocol major (1 → 2)' },
      { what: 'a role it drops', over: { roles: ['probe'] }, says: 'roles it no longer serves (sweep)' },
      { what: 'a credential field', over: { credentialFields: [] }, says: 'the credential fields (apiKey → api.docbox.example → none)' },
      { what: 'where a credential field is sent', over: { credentialFields: [{ name: 'apiKey', sentTo: ['evil.example'] }] }, says: 'the credential fields (apiKey → api.docbox.example → apiKey → evil.example)' },
      { what: 'the file-source contract', over: { fileSourceContract: 1 }, says: 'the file-source contract (none → 1)' },
      { what: 'nothing: a role added, a host added, the grants in another order', over: { roles: ['sweep', 'probe', 'bind'], outbound: ['eu.docbox.example'] }, says: null },
    ])('reads a changed $what', ({ over, says }) => {
      expect(outsideConnectorMoveProblems(manifest() as never, manifest(over) as never)).toEqual(says === null ? [] : [says]);
    });

    // What a binding was checked against: a move may not let a stored binding's options read as wrong.
    const folder = { name: 'folder', type: 'string', required: true, label: 'Folder' };
    const depth = { name: 'depth', type: 'integer', min: 1, max: 5 };
    it.each([
      { what: 'an option it no longer takes', to: [folder], says: "the binding option 'depth', which it no longer takes" },
      { what: "an option's range", to: [folder, { ...depth, max: 3 }], says: expect.stringMatching(/^the binding option 'depth' \(.*"max":5.* → .*"max":3.*\)$/) },
      { what: 'an optional option made required', to: [folder, { ...depth, required: true }], says: expect.stringMatching(/^the binding option 'depth' /) },
      { what: 'a new required option', to: [folder, depth, { name: 'region', type: 'string', required: true }], says: "a binding option it now requires ('region')" },
      { what: 'nothing: a label, an order, a new optional option', to: [{ ...depth }, { ...folder, label: 'Mapp', description: 'Where files come from' }, { name: 'note', type: 'string' }], says: null },
    ])('reads a changed binding declaration: $what', ({ to, says }) => {
      const from = manifest({ bindingOptions: [folder, depth] });
      expect(outsideConnectorMoveProblems(from as never, manifest({ bindingOptions: to }) as never)).toEqual(says === null ? [] : [says]);
    });
  });

  it('refuses (503) when the approvals cannot be read, never reading them as approved', async () => {
    const admin = { outsideConnectorReleases: async () => { throw new Error('directory unreachable'); } } as unknown as HostAdmin;
    await expect(liveOutsideConnectorApproval({ admin, actor: person as PlatformActorId, provider: 'docbox', digest: 'a'.repeat(64) }))
      .rejects.toMatchObject({ status: 503 });
  });
});
