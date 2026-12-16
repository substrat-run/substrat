import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  OUTSIDE_CONNECTOR_CALL_LIMITS,
  OUTSIDE_CONNECTOR_MANIFEST_MODULE,
  outsideConnectorScriptName,
  platformActorId,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import {
  DEV_ACTOR_HEADER,
  OUTSIDE_CONNECTOR_NOT_DEPLOYED_REASON,
  UNSAFE_devPlatformActorAuth,
  callOutsideConnector,
  createOutsideConnectorScriptUploader,
  outsideConnectorWorkerTransport,
  readOutsideConnectorRelease,
  type OutsideConnectorNamespace,
  type OutsideConnectorRelease,
} from '../src/index.js';

/**
 * #2614 (RFC §4, Q1): an approved release runs as a script of its own per digest. Approval puts it up
 * (never one recording an isolation condition unmet), the deploy route puts it up again, the uploader
 * sends its modules with no binding at all, and the transport dispatches into it under the call's
 * limits with the relay's parameter naming the one connection.
 */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'outside-connector');
const PROVIDER = 'fixturebox';
const fixtureModule = (name: string) => ({ name, contentBase64: btoa(readFileSync(join(FIXTURE, name), 'utf8')) });
const review = (unmet = false) => ({
  reason: 'reviewed the fixture bundle',
  sourceReferences: [{ repository: 'https://example.test/acme/fixturebox-connector', commit: 'b'.repeat(40) }],
  isolationReview: {
    egressLimitedToDeclaredHosts: { met: !unmet, evidence: 'the relay admits only the manifest hosts' },
    credentialBehindRelay: { met: true, evidence: 'the relay injects it' },
    resourceLimitsEnforced: { met: true, evidence: 'the dispatch sets them' },
  },
});

describe('an outside connector release as a script of its own (#2614)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const stored = new Map<string, Uint8Array>();
  const bytes = { get: async (k: string) => stored.get(k), put: async (k: string, v: Uint8Array) => void stored.set(k, v) };
  const person = platformActorId.parse(ulid());
  const deployed: OutsideConnectorRelease[] = [];
  let failDeploy = false;
  const deploy = async (release: OutsideConnectorRelease) => {
    if (failDeploy) throw new Error('the namespace refused the upload');
    deployed.push(release);
  };
  const apps = {} as Record<'with' | 'without', ReturnType<typeof createControlPlaneApi>>;
  const route = (which: 'with' | 'without', method: string, path: string, body?: unknown) =>
    apps[which].request(path, {
      method,
      headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  /** A release of its own per test: the manifest's version differs, so its digest does. */
  const upload = async (version: string) => {
    const manifest = JSON.parse(readFileSync(join(FIXTURE, OUTSIDE_CONNECTOR_MANIFEST_MODULE), 'utf8')) as Record<string, unknown>;
    const res = await route('with', 'PUT', `/connectors/outside/${PROVIDER}/releases`, {
      modules: [fixtureModule('worker.js'), { name: OUTSIDE_CONNECTOR_MANIFEST_MODULE, contentBase64: btoa(JSON.stringify({ ...manifest, packageVersion: version })) }],
    });
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return ((await res.json()) as { digest: string }).digest;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-outside-worker-'));
    host = new SqliteScopeHost({ dir });
    const base = { host, authenticate: UNSAFE_devPlatformActorAuth(), humanStaffActor: async (r: Request) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null) };
    apps.with = createControlPlaneApi({ ...base, outsideConnectorReleases: { bytes, deploy } });
    apps.without = createControlPlaneApi({ ...base, outsideConnectorReleases: { bytes } });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('puts an approved release up as its script, and never one whose review records a condition unmet', async () => {
    const digest = await upload('1.0.1');
    const res = await route('with', 'POST', `/connectors/outside/${PROVIDER}/releases/${digest}/approvals`, review());
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ deployed: true });
    expect(deployed.map((r) => r.digest)).toEqual([digest]);

    const unmet = await upload('1.0.2');
    const held = await route('with', 'POST', `/connectors/outside/${PROVIDER}/releases/${unmet}/approvals`, review(true));
    expect(await held.json()).toMatchObject({ deployed: null });
    expect(deployed.map((r) => r.digest)).toEqual([digest]);
    // Nor through the deploy route: the admission refuses it.
    expect((await route('with', 'POST', `/connectors/outside/${PROVIDER}/releases/${unmet}/deploy`)).status).toBe(403);
  });

  it('keeps an approval whose upload failed, says so, and deploys it through the route', async () => {
    const digest = await upload('1.0.3');
    failDeploy = true;
    const res = await route('with', 'POST', `/connectors/outside/${PROVIDER}/releases/${digest}/approvals`, review());
    failDeploy = false;
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ deployed: false, deployError: 'the namespace refused the upload' });
    const again = await route('with', 'POST', `/connectors/outside/${PROVIDER}/releases/${digest}/deploy`);
    expect(again.status).toBe(200);
    expect(deployed.at(-1)?.digest).toBe(digest);
    // A control plane with no namespace for them deploys nothing.
    expect((await route('without', 'POST', `/connectors/outside/${PROVIDER}/releases/${digest}/deploy`)).status).toBe(501);
  });

  it('uploads the modules as they were approved, under the digest name, with no binding', async () => {
    const digest = await upload('1.0.4');
    const release = await readOutsideConnectorRelease({ bytes, provider: PROVIDER, digest });
    const sent: { url: string; init: RequestInit }[] = [];
    const upload1 = createOutsideConnectorScriptUploader({
      accountId: 'acc',
      namespace: 'outside-connectors',
      apiToken: 'tok',
      fetch: (async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response('{}'))) as typeof fetch,
    });
    await upload1(release);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(`https://api.cloudflare.com/client/v4/accounts/acc/workers/dispatch/namespaces/outside-connectors/scripts/${outsideConnectorScriptName(digest)}`);
    const form = sent[0]!.init.body as FormData;
    const metadata = JSON.parse(await (form.get('metadata') as Blob).text()) as Record<string, unknown>;
    expect(metadata).toMatchObject({ main_module: 'worker.js', bindings: [] });
    for (const m of release.modules) expect(new Uint8Array(await (form.get(m.name) as Blob).arrayBuffer())).toEqual(m.content);

    const refusing = createOutsideConnectorScriptUploader({ accountId: 'acc', namespace: 'n', apiToken: 't', fetch: (async () => new Response('no', { status: 400 })) as unknown as typeof fetch });
    await expect(refusing(release)).rejects.toMatchObject({ status: 502 });
  });

  it('dispatches into the digest script under the call limits, naming the connection to the relay, and answers a missing script 503', async () => {
    const digest = await upload('1.0.5');
    expect((await route('with', 'POST', `/connectors/outside/${PROVIDER}/releases/${digest}/approvals`, review())).status).toBe(201);
    const asked: unknown[][] = [];
    let missing = false;
    const namespace: OutsideConnectorNamespace = {
      get: (...args) => {
        asked.push(args);
        return {
          fetch: async (request: Request) => {
            if (missing) throw new Error('Worker not found.');
            // The approved release itself answers, written out and imported.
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
    const tenantId = ulid();
    const connection = { id: ulid(), tenantId, vertical: 'docs', provider: PROVIDER, externalAccountRef: 'acct-1', expiresAt: null, secret: {} };
    const transport = outsideConnectorWorkerTransport(namespace, { tenantId, vertical: 'docs', connectionId: connection.id });
    const call = () =>
      callOutsideConnector({ admin: host.admin, actor: person, bytes, provider: PROVIDER, digest, call: { role: 'probe', provider: PROVIDER, connection, state: [] }, transport });

    expect(await call()).toMatchObject({ ok: true, result: { accountRef: 'acct-1' } });
    expect(asked).toEqual([
      [
        outsideConnectorScriptName(digest),
        {},
        {
          limits: { ...OUTSIDE_CONNECTOR_CALL_LIMITS },
          outbound: { OUTSIDE_CONNECTOR: { provider: PROVIDER, digest, vertical: 'docs', tenant: tenantId, connection: connection.id, hosts: ['api.fixturebox.example'] } },
        },
      ],
    ]);

    missing = true;
    await expect(call()).rejects.toMatchObject({ status: 503, extensions: { reason: OUTSIDE_CONNECTOR_NOT_DEPLOYED_REASON } });
  });
});
