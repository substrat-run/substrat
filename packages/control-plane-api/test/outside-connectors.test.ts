import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { OUTSIDE_CONNECTOR_MANIFEST_MODULE, platformActorId, type PlatformActorId } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import {
  DEV_ACTOR_HEADER,
  OUTSIDE_CONNECTOR_ISOLATION_UNMET_REASON,
  OUTSIDE_CONNECTOR_NOT_APPROVED_REASON,
  PLATFORM_ENTRY_MODULE,
  UNSAFE_devPlatformActorAuth,
  bundleDigestOf,
  liveOutsideConnectorApproval,
  outsideConnectorReleaseKey,
  storeOutsideConnectorRelease,
} from '../src/index.js';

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
    host = new SqliteScopeHost({ dir });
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
    { what: 'a module the platform adds, which the digest leaves out', path: 'docbox', body: upload({}, [{ name: PLATFORM_ENTRY_MODULE, contentBase64: b64('x') }]), status: 422 },
    { what: 'no manifest', path: 'docbox', body: { modules: [{ name: 'index.js', contentBase64: b64(SOURCE) }] }, status: 422 },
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

  it('refuses (503) when the approvals cannot be read, never reading them as approved', async () => {
    const admin = { auditLog: async () => { throw new Error('directory unreachable'); } } as unknown as HostAdmin;
    await expect(liveOutsideConnectorApproval({ admin, actor: person as PlatformActorId, provider: 'docbox', digest: 'a'.repeat(64) }))
      .rejects.toMatchObject({ status: 503 });
  });
});
