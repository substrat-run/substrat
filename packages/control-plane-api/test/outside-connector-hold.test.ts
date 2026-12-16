import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { OUTSIDE_CONNECTOR_MANIFEST_MODULE, connectionId, platformActorId, tenantId as tenantIdSchema } from '@substrat-run/contracts';
import { OUTSIDE_CONNECTOR_DELIVERY_HOLD_MS, manualClock, ulid, webCryptoSecretBox, type ScopeHost } from '@substrat-run/kernel';
import {
  DEV_ACTOR_HEADER,
  OUTSIDE_CONNECTOR_DELIVERIES_OWED_REASON,
  OUTSIDE_CONNECTOR_NOT_APPROVED_REASON,
  UNSAFE_devPlatformActorAuth,
  callOutsideConnector,
  outsideConnectorDispatchHandler,
  revokeOutsideConnectorRelease,
  type OutsideConnectorRelease,
  type OutsideConnectorTransport,
  type PlatformRequestContext,
} from '../src/index.js';

/**
 * #2614 (outside-connectors.md §3): the provider's hold around a release. Every call writes its start
 * before it reads the approval, a revoke waits for the starts written before it, and a delivery runs
 * the release its first attempt was stamped with until it settles. Over the pure host, with the
 * fixture release run in this process as its script would run it.
 */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'outside-connector');
const PROVIDER = 'fixturebox';
const review = {
  reason: 'reviewed the fixture bundle',
  sourceReferences: [{ repository: 'https://example.test/acme/fixturebox-connector', commit: 'c'.repeat(40) }],
  isolationReview: {
    egressLimitedToDeclaredHosts: { met: true, evidence: 'it reaches no network' },
    credentialBehindRelay: { met: true, evidence: 'it is handed no credential' },
    resourceLimitsEnforced: { met: true, evidence: 'the test runs it in its own process' },
  },
};

describe("the provider's hold around an outside connector release (#2614)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const stored = new Map<string, Uint8Array>();
  const bytes = { get: async (k: string) => stored.get(k), put: async (k: string, v: Uint8Array) => void stored.set(k, v) };
  const person = platformActorId.parse(ulid());
  const route = (method: string, path: string, body?: unknown) =>
    app.request(path, { method, headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  /** An approved release of its own: the version differs, so the digest does. */
  const approved = async (version: string) => {
    const manifest = JSON.parse(readFileSync(join(FIXTURE, OUTSIDE_CONNECTOR_MANIFEST_MODULE), 'utf8')) as Record<string, unknown>;
    const put = await route('PUT', `/connectors/outside/${PROVIDER}/releases`, {
      modules: [
        { name: 'worker.js', contentBase64: btoa(readFileSync(join(FIXTURE, 'worker.js'), 'utf8')) },
        { name: OUTSIDE_CONNECTOR_MANIFEST_MODULE, contentBase64: btoa(JSON.stringify({ ...manifest, packageVersion: version })) },
      ],
    });
    expect(put.status, await put.clone().text()).toBeLessThan(300);
    const { digest } = (await put.json()) as { digest: string };
    expect((await route('POST', `/connectors/outside/${PROVIDER}/releases/${digest}/approvals`, review)).status).toBe(201);
    return digest;
  };
  /** The release answers: its modules written out, its entry imported. */
  const run: OutsideConnectorTransport = async (release: OutsideConnectorRelease, request: Request) => {
    const at = join(dir, 'releases', release.digest);
    for (const m of release.modules) {
      mkdirSync(dirname(join(at, m.name)), { recursive: true });
      writeFileSync(join(at, m.name), m.content);
    }
    const entry = (await import(/* @vite-ignore */ pathToFileURL(join(at, release.manifest.entry)).href)) as { default: { fetch(r: Request): Promise<Response> } };
    return entry.default.fetch(request);
  };
  // The real time, moved only by the case that ages a stamp past its horizon.
  const clock = manualClock(new Date());
  const tenant = tenantIdSchema.parse(ulid());
  const connection = connectionId.parse(ulid());
  const choose = async (from: string | null, to: string) =>
    expect(await host.admin.selectOutsideConnectorRelease!(person, { connectionId: connection, from, to, approvalId: 'A1' })).toBe(true);
  const revoke = (digest: string, emergency: boolean) =>
    revokeOutsideConnectorRelease({ admin: host.admin, actor: person, provider: PROVIDER, digest, reason: 'withdrawn', emergency, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))) });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-outside-hold-'));
    host = new SqliteScopeHost({ dir, clock: clock.read, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
      outsideConnectorReleases: { bytes },
    });
    await host.admin.createTenant(person, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'Acme' });
    await host.admin.createConnection(person, { id: connection, tenantId: tenant, vertical: 'docs', provider: PROVIDER, label: 'Fixturebox', secret: { apiKey: 'k' } });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a call started after a revoke, and has the revoke wait for a call started before it', async () => {
    const digest = await approved('2.0.1');
    const probe = (transport: OutsideConnectorTransport) =>
      callOutsideConnector({
        admin: host.admin, actor: person, bytes, provider: PROVIDER, digest, transport,
        call: { role: 'probe', provider: PROVIDER, connection: { id: connection, tenantId: tenant, vertical: 'docs', provider: PROVIDER, externalAccountRef: 'acct-1', expiresAt: null, secret: {} }, state: [] },
      });
    // A call reaches the script and is held there.
    let reached!: () => void;
    const inScript = new Promise<void>((r) => (reached = r));
    let letGo!: () => void;
    const held = new Promise<void>((r) => (letGo = r));
    const first = probe(async (release, request) => {
      reached();
      await held;
      return run(release, request);
    });
    await inScript;
    expect(await host.admin.outsideConnectorStartsPending!(PROVIDER, digest)).not.toBeNull();

    // The revoke is written at once, and does not answer while the earlier start is in flight.
    let answered = false;
    const revoked = revoke(digest, true).then((r) => ((answered = true), r));
    await new Promise((r) => setTimeout(r, 60));
    expect(answered).toBe(false);
    // A call started now reads the revoke and is refused; its start is gone as it is.
    await expect(probe(run)).rejects.toMatchObject({ status: 403, extensions: { reason: OUTSIDE_CONNECTOR_NOT_APPROVED_REASON } });
    expect(answered).toBe(false);

    // The earlier call finishes, and with its start gone the revoke answers.
    letGo();
    expect(await first).toMatchObject({ ok: true });
    await revoked;
    expect(answered).toBe(true);
    expect(await host.admin.outsideConnectorStartsPending!(PROVIDER, digest)).toBeNull();
  });

  it('runs every attempt of a delivery on the release its first was stamped with, and holds a revoke until it settles', async () => {
    const [stamped, next] = [await approved('2.0.2'), await approved('2.0.3')];
    const current = (await host.admin.listConnections(person, { tenantId: tenant }))[0]!.releaseDigest;
    await choose(current, stamped);
    const ran: string[] = [];
    let fail = true;
    const handler = outsideConnectorDispatchHandler(PROVIDER, {
      host,
      actor: person,
      bytes,
      transport: () => async (release, request) => {
        ran.push(release.digest);
        if (fail) throw new Error('the provider did not answer');
        return run(release, request);
      },
    });
    const scopeId = ulid();
    const ctx = { tenantId: tenant, scopeId, vertical: 'docs' } as unknown as PlatformRequestContext;
    const event = {
      id: ulid(), type: 'docs.requested', schemaVersion: 1, occurredAt: '2026-12-16T10:00:00.000Z', tenantId: tenant, scopeId,
      actor: { system: 'docs' }, entity: { entityType: 'doc', entityId: ulid() }, piiClass: 'none', payload: {},
    };
    const request = (id: string, attempts: number) =>
      ({ id, kind: `connector:${PROVIDER}`, attempts, payload: { executorId: 'docs', event } }) as unknown as Parameters<typeof handler>[1];
    const id = ulid();

    // The first attempt stamps the release the connection holds, and fails for the drain to retry.
    await expect(handler(ctx, request(id, 0))).rejects.toThrow(/did not answer/);
    // The connection moves; a normal revoke of the stamped release still waits on the delivery.
    await choose(stamped, next);
    await expect(revoke(stamped, false)).rejects.toMatchObject({ status: 409, extensions: { reason: OUTSIDE_CONNECTOR_DELIVERIES_OWED_REASON } });

    // The retry runs the stamped release, not the one the connection moved to, and settles the delivery.
    fail = false;
    expect(await handler(ctx, request(id, 1))).toMatchObject({ status: 'done' });
    expect(ran).toEqual([stamped, stamped]);
    expect(await revoke(stamped, false)).toMatchObject({ approvalId: expect.any(String) });

    // A delivery the drain gives up on settles on its last attempt, so it holds nothing back after.
    fail = true;
    const lastId = ulid();
    await expect(handler(ctx, request(lastId, 99))).rejects.toThrow(/did not answer/);
    // The connection leaves it too, so only the settled delivery could have held it.
    await choose(next, stamped);
    expect(await host.admin.revokeOutsideConnectorReleaseUnlessSelected!(person, {
      action: 'revoke', provider: PROVIDER, digest: next, approvalId: 'A1', reason: 'probe the guard', emergency: false,
    })).toEqual({ connections: [], deliveries: [] });

    // A retry that ends in a refusal the handler answers, not throws, settles the stamp an earlier attempt
    // wrote: here the scope is no longer production's by then.
    const fresh = await approved('2.0.4');
    await choose(stamped, fresh);
    const refusedId = ulid();
    await expect(handler(ctx, request(refusedId, 0))).rejects.toThrow(/did not answer/);
    expect(await handler({ ...ctx, connections: 'own' } as PlatformRequestContext, request(refusedId, 1))).toMatchObject({ status: 'failed' });
    await choose(fresh, stamped);
    expect(await host.admin.revokeOutsideConnectorReleaseUnlessSelected!(person, {
      action: 'revoke', provider: PROVIDER, digest: fresh, approvalId: 'A1', reason: 'probe the guard', emergency: false,
    })).toEqual({ connections: [], deliveries: [] });

    // An emergency revoke does not wait for the deliveries a release owes. The retry that meets it lets
    // the stamp go and stays pending rather than failing, so the connection moved after it delivers.
    const doomed = await approved('2.0.7');
    await choose(stamped, doomed);
    const owedId = ulid();
    await expect(handler(ctx, request(owedId, 0))).rejects.toThrow(/did not answer/);
    await revoke(doomed, true);
    fail = false;
    await expect(handler(ctx, request(owedId, 1))).rejects.toThrow(/waits for its connection to select a release that may run/);
    const good = await approved('2.0.8');
    await choose(doomed, good);
    ran.length = 0;
    expect(await handler(ctx, request(owedId, 2))).toMatchObject({ status: 'done' });
    expect(ran).toEqual([good]);
  });

  it("moves a delivery to the connection that replaced its own, redelivers nothing for a settle that failed, and holds nothing past its horizon", async () => {
    const [old, renewed] = [await approved('2.0.5'), await approved('2.0.6')];
    const current = (await host.admin.listConnections(person, { tenantId: tenant }))[0]!.releaseDigest;
    await choose(current, old);
    const ran: string[] = [];
    let fail = true;
    let settleFails = false;
    const admin = Object.assign(Object.create(host.admin) as typeof host.admin, {
      settleOutsideConnectorDelivery: (key: string) => (settleFails ? Promise.reject(new Error('reset')) : host.admin.settleOutsideConnectorDelivery!(key)),
    });
    const handler = outsideConnectorDispatchHandler(PROVIDER, {
      host: { admin } as unknown as ScopeHost,
      actor: person,
      bytes,
      transport: () => async (release, request) => {
        ran.push(release.digest);
        if (fail) throw new Error('the provider did not answer');
        return run(release, request);
      },
    });
    const scopeId = ulid();
    const ctx = { tenantId: tenant, scopeId, vertical: 'docs' } as unknown as PlatformRequestContext;
    const event = {
      id: ulid(), type: 'docs.requested', schemaVersion: 1, occurredAt: '2026-12-16T10:00:00.000Z', tenantId: tenant, scopeId,
      actor: { system: 'docs' }, entity: { entityType: 'doc', entityId: ulid() }, piiClass: 'none', payload: {},
    };
    const id = ulid();
    const request = (attempts: number) => ({ id, kind: `connector:${PROVIDER}`, attempts, payload: { executorId: 'docs', event } }) as unknown as Parameters<typeof handler>[1];
    const guard = (digest: string) =>
      host.admin.revokeOutsideConnectorReleaseUnlessSelected!(person, { action: 'revoke', provider: PROVIDER, digest, approvalId: 'A1', reason: 'probe the guard', emergency: false });

    // The first attempt stamps the old connection's release. The tenant then connects again.
    await expect(handler(ctx, request(0))).rejects.toThrow(/did not answer/);
    await host.admin.revokeConnection(person, connection);
    const replacement = connectionId.parse(ulid());
    await host.admin.createConnection(person, { id: replacement, tenantId: tenant, vertical: 'docs', provider: PROVIDER, label: 'Fixturebox', secret: { apiKey: 'k2' } });
    expect(await host.admin.selectOutsideConnectorRelease!(person, { connectionId: replacement, from: null, to: renewed, approvalId: 'A1' })).toBe(true);

    // The retry runs on the live connection's release, and the old one is no longer held by the delivery.
    // Its settle fails after the release accepted the event: the delivery is still done, never retried.
    fail = false;
    settleFails = true;
    expect(await handler(ctx, request(1))).toMatchObject({ status: 'done' });
    expect(ran).toEqual([old, renewed]);
    expect(await guard(old)).toEqual({ connections: [], deliveries: [] });

    // The stamp that settle left behind holds its release, until it is older than the drain could be retrying.
    expect(await guard(renewed)).toMatchObject({ deliveries: [expect.stringContaining(id)] });
    clock.advance(OUTSIDE_CONNECTOR_DELIVERY_HOLD_MS + 1);
    // Then any later start clears it, with no revoke of its release: the table does not grow with time.
    const stamps = () =>
      (host as unknown as { directory: { prepare(q: string): { get(): { n: number } } } }).directory.prepare('SELECT COUNT(*) AS n FROM outside_connector_deliveries').get().n;
    expect(stamps()).toBe(1);
    const start = await host.admin.beginOutsideConnectorStart!({ provider: PROVIDER, digest: renewed, connectionId: replacement, leaseMs: 1_000 });
    await host.admin.endOutsideConnectorStart!(start.startId);
    expect(stamps()).toBe(0);
    expect(await guard(renewed)).toMatchObject({ deliveries: [] });
  });
});
