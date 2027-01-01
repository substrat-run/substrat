import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { relayConnectionUpsert, ConnectionRelayError, PREVIEW_CONNECTIONS_REFUSAL } from '../src/index.js';

/**
 * The connection relay (connections.md §3.5.2) — a tenant admin hands a provider
 * credential over from the vertical's own UI, and the platform seals it into the
 * connection store. The properties under test are the relay's, not the store's
 * (the store is contract-tested): the vertical is re-derived from the directory
 * rather than trusted from the caller, upsert rotates in place so grants survive,
 * attribution names the tenant principal on both paths, and the plaintext never
 * reaches the audit log.
 */
describe('relayConnectionUpsert — /internal/connections/upsert logic', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const relayActor = platformActorId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const t1 = tenantId.parse(ulid());
  const s1 = scopeId.parse(ulid());
  const bare = scopeId.parse(ulid()); // provisioned with no vertical
  const t2 = tenantId.parse(ulid());
  const s2 = scopeId.parse(ulid());
  const admin = principalId.parse(ulid()); // the office-admin whose act this is

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-conn-relay-'));
    host = new SqliteScopeHost({
      dir,
      secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)),
    });
    await host.admin.createTenant(staff, { id: t1, slug: 'acme', name: 'Acme' });
    await host.provisionScope(staff, { tenantId: t1, scopeId: s1, vertical: 'acme-crm' });
    await host.provisionScope(staff, { tenantId: t1, scopeId: bare });
    await host.admin.createTenant(staff, { id: t2, slug: 'other', name: 'Other' });
    await host.provisionScope(staff, { tenantId: t2, scopeId: s2, vertical: 'other-vert' });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const request = (over: Record<string, unknown> = {}) => ({
    tenantId: t1,
    scopeId: s1,
    provider: 'scrive',
    label: 'Acme Scrive (prod)',
    secret: { apiToken: 'oauth1-token-SECRET', apiSecret: 'oauth1-secret-SECRET' },
    grants: ['protocol:record-signature'],
    createdBy: admin,
    ...over,
  });

  it('creates on first call: vertical from the directory, principal attribution, grant applied', async () => {
    const result = await relayConnectionUpsert(host, relayActor, request());
    expect(result.created).toBe(true);
    expect(result.granted).toEqual(['protocol:record-signature']);

    const [conn] = await host.admin.listConnections(staff, { tenantId: t1, provider: 'scrive' });
    expect(conn).toMatchObject({
      id: result.connectionId,
      // Re-derived from the scope record — the request never named it.
      vertical: 'acme-crm',
      label: 'Acme Scrive (prod)',
      status: 'active',
      // §3.5.1 — the tenant admin who authorized the connect, never the platform actor.
      createdBy: admin,
    });

    const log = await host.admin.auditLog(staff, { tenantId: t1 });
    const grant = log.find((e) => e.action === 'grantToConnection');
    expect(grant?.after).toMatchObject({
      connectionId: result.connectionId,
      permission: 'protocol:record-signature',
    });
  });

  it('rotates in place on the second call: same id, rotatedBy in the audit, grants intact', async () => {
    const [before] = await host.admin.listConnections(staff, { tenantId: t1, provider: 'scrive' });
    const result = await relayConnectionUpsert(
      host,
      relayActor,
      request({ secret: { apiToken: 'rotated-token-SECRET', apiSecret: 'rotated-secret-SECRET' } }),
    );
    expect(result.created).toBe(false);
    expect(result.connectionId).toBe(before!.id);

    // Still exactly one live connection — rotation is never revoke + create.
    const after = await host.admin.listConnections(staff, { tenantId: t1, provider: 'scrive' });
    expect(after).toHaveLength(1);

    const log = await host.admin.auditLog(staff, { tenantId: t1 });
    const rotated = log.find((e) => e.action === 'updateConnectionSecret');
    expect(rotated?.after).toMatchObject({ id: before!.id, rotatedBy: admin });
  });

  it('answers the webhook address when the request asks for it, and stores the credential when it cannot be read', async () => {
    const read = (webhookAddress: () => Promise<string | null>, over: Record<string, unknown> = { webhookAddress: true }) =>
      relayConnectionUpsert(host, relayActor, request(over), { webhookAddress });
    expect(await read(async () => 'https://cp.example/connectors/webhooks/x')).toMatchObject({ created: false, webhookAddress: 'https://cp.example/connectors/webhooks/x' });
    expect(await read(async () => null)).toMatchObject({ webhookAddress: null });
    // Not asked, an answer a server on an older contract parses strictly is what it was.
    for (const result of [await read(async () => 'https://cp.example/x', {}), await read(async () => { throw new Error('no directory'); }), await relayConnectionUpsert(host, relayActor, request({ webhookAddress: true }))]) {
      expect(Object.keys(result).sort()).toEqual(['connectionId', 'created', 'granted']);
    }
    expect(JSON.stringify(await host.admin.auditLog(staff, { tenantId: t1 }))).not.toContain('/connectors/webhooks/');
  });

  it('never lets the credential reach the audit log, on either path', async () => {
    const log = await host.admin.auditLog(staff, { tenantId: t1 });
    expect(JSON.stringify(log)).not.toContain('SECRET');
  });

  it('a distinct external account is a new connection, not a rotation', async () => {
    const result = await relayConnectionUpsert(
      host,
      relayActor,
      request({ externalAccountRef: 'scrive-company-2', label: 'Second company' }),
    );
    expect(result.created).toBe(true);
    const all = await host.admin.listConnections(staff, { tenantId: t1, provider: 'scrive' });
    expect(all).toHaveLength(2);
  });

  it('refuses a scope with no vertical bound (404)', async () => {
    await expect(
      relayConnectionUpsert(host, relayActor, request({ scopeId: bare })),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("cannot plant a credential across tenants: another tenant's scope reads as absent (K-3)", async () => {
    await expect(
      relayConnectionUpsert(host, relayActor, request({ scopeId: s2 })),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('refuses a malformed body with a named field (400), before touching the host', async () => {
    await expect(
      relayConnectionUpsert(host, relayActor, request({ secret: {} })),
    ).rejects.toThrow(ConnectionRelayError);
    await expect(relayConnectionUpsert(host, relayActor, request({ secret: {} }))).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      relayConnectionUpsert(host, relayActor, request({ createdBy: undefined })),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('every grant the relay applied is pinned to the calling tenant and its vertical', async () => {
    // The store's own guards (tenant match, scope-vertical match) are contract-tested;
    // here we prove the relay only ever fed them the calling scope's node, by reading
    // what actually landed in the audit.
    const log = await host.admin.auditLog(staff, { tenantId: t1 });
    const grants = log.filter((e) => e.action === 'grantToConnection');
    expect(grants.length).toBeGreaterThan(0);
    for (const g of grants) {
      expect(g.tenantId).toBe(t1);
      expect(g.vertical).toBe('acme-crm');
    }
  });
  // -- the connect-time gate (#605) -----------------------------------------

  it('refuses a credential the provider rejects, and writes NOTHING', async () => {
    const before = await host.admin.listConnections(staff, { tenantId: t2, provider: 'scrive' });
    expect(before).toHaveLength(0);

    await expect(
      relayConnectionUpsert(host, relayActor, request({ tenantId: t2, scopeId: s2 }), {
        probeCandidate: async () => ({
          ok: false,
          refused: true,
          accountRef: null,
          accountLabel: null,
          facts: [{ label: 'Environment', value: 'testbed (api-testbed.scrive.com)' }],
          error: 'No valid access credentials were provided.',
        }),
      }),
    ).rejects.toMatchObject({ status: 422, message: 'No valid access credentials were provided.' });

    // The whole point: the store is untouched, so "connected" never became true.
    expect(await host.admin.listConnections(staff, { tenantId: t2, provider: 'scrive' })).toHaveLength(0);
  });

  it('a refused ROTATION leaves the live credential exactly as it was', async () => {
    // Its own tenant: the shared t1 already holds several live scrive rows from the
    // multi-account tests above, and `openConnection` refuses to pick among them.
    const tR = tenantId.parse(ulid());
    const sR = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: tR, slug: 'rotate', name: 'Rotate' });
    await host.provisionScope(staff, { tenantId: tR, scopeId: sR, vertical: 'acme-crm' });
    const created = await relayConnectionUpsert(host, relayActor, request({ tenantId: tR, scopeId: sR }));
    const before = await host.admin.openConnection(tR, 'acme-crm', 'scrive');

    await expect(
      relayConnectionUpsert(
        host,
        relayActor,
        request({ tenantId: tR, scopeId: sR, secret: { apiToken: 'typo', apiSecret: 'typo' } }),
        {
          probeCandidate: async () => ({
            ok: false,
            refused: true,
            accountRef: null,
            accountLabel: null,
            facts: [],
            error: 'refused',
          }),
        },
      ),
    ).rejects.toMatchObject({ status: 422 });

    // Writing first would have replaced a working credential with a broken one — the
    // reason the probe runs BEFORE the store, not after.
    const after = await host.admin.openConnection(tR, 'acme-crm', 'scrive');
    expect(after?.secret).toEqual(before?.secret);
    expect(after?.id).toBe(created.connectionId);
  });

  it('stores when the provider cannot be reached — unverifiable is not refused', async () => {
    const t3 = tenantId.parse(ulid());
    const s3 = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t3, slug: 'outage', name: 'Outage' });
    await host.provisionScope(staff, { tenantId: t3, scopeId: s3, vertical: 'acme-crm' });

    const result = await relayConnectionUpsert(host, relayActor, request({ tenantId: t3, scopeId: s3 }), {
      // A timeout says nothing about the credential. Rejecting here would make a provider
      // outage look like every tenant's keys going bad, and would block the rotation
      // someone is attempting BECAUSE things are broken.
      probeCandidate: async () => ({
        ok: false,
        refused: false,
        accountRef: null,
        accountLabel: null,
        facts: [],
        error: 'connect timeout',
      }),
    });

    expect(result.created).toBe(true);
    expect(result.probe).toMatchObject({ ok: false, refused: false });
    // Stored, but NOT marked healthy — unverified must not look like verified.
    const [row] = await host.admin.listConnections(staff, { tenantId: t3, provider: 'scrive' });
    expect(row?.lastOkAt).toBeNull();
  });

  it('records health when the pre-flight succeeded, so a verified connection reads as used', async () => {
    const t4 = tenantId.parse(ulid());
    const s4 = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t4, slug: 'verified', name: 'Verified' });
    await host.provisionScope(staff, { tenantId: t4, scopeId: s4, vertical: 'acme-crm' });

    const result = await relayConnectionUpsert(host, relayActor, request({ tenantId: t4, scopeId: s4 }), {
      probeCandidate: async () => ({
        ok: true,
        refused: false,
        accountRef: '30338661',
        accountLabel: 'Acme AB',
        facts: [],
        error: null,
      }),
    });

    expect(result.probe?.accountLabel).toBe('Acme AB');
    const [row] = await host.admin.listConnections(staff, { tenantId: t4, provider: 'scrive' });
    // A real successful call happened with this credential moments before the row existed.
    expect(row?.lastOkAt).not.toBeNull();
  });

  // -- a deployment that cannot store at all (#603) --------------------------

  it('answers 503 naming the missing key when the host has no SecretBox — and never probes', async () => {
    // The prod incident: SECRET_BOX_KEY was unset, `createConnection` refused (correctly),
    // and the relay's plain throw reached the generic 500 handler — so the operator saw a
    // bug in their credential where the plane had a boot-time fact to report.
    const boxless = mkdtempSync(join(tmpdir(), 'substrat-conn-relay-nobox-'));
    const noBox = new SqliteScopeHost({ dir: boxless });
    const tn = tenantId.parse(ulid());
    const sn = scopeId.parse(ulid());
    await noBox.admin.createTenant(staff, { id: tn, slug: 'nobox', name: 'No box' });
    await noBox.provisionScope(staff, { tenantId: tn, scopeId: sn, vertical: 'acme-crm' });

    let probed = false;
    const err = await relayConnectionUpsert(
      noBox,
      relayActor,
      request({ tenantId: tn, scopeId: sn }),
      {
        probeCandidate: async () => {
          probed = true;
          return { ok: true, refused: false, accountRef: null, accountLabel: null, facts: [], error: null };
        },
      },
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConnectionRelayError);
    expect((err as ConnectionRelayError).status).toBe(503);
    expect((err as ConnectionRelayError).message).toMatch(/SECRET_BOX_KEY/);
    // Refused BEFORE the outbound call: a host that can never keep the answer has no
    // business handing the plaintext to the provider to learn it.
    expect(probed).toBe(false);
    expect(await noBox.admin.listConnections(staff, { tenantId: tn })).toHaveLength(0);

    await noBox.close();
    rmSync(boxless, { recursive: true, force: true });
  });
});

/**
 * #2005: previews and forks cannot change a tenant's connections. A connection is keyed on
 * (tenant, vertical, provider), so a copy of a scope shares the install's — the relay refuses
 * one before the probe and before the store, and the install's credential is left as it was.
 * The same function is what a consent round's callback writes through, so this is also the
 * write-time check that a round started before the change cannot get past.
 */
describe('relayConnectionUpsert — a preview or a fork cannot change a connection (#2005)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const actor = platformActorId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const install = scopeId.parse(ulid());
  const admin = principalId.parse(ulid());
  const copies: [string, Record<string, unknown>][] = [
    ['a preview fork', { kind: 'preview', forkedFrom: install, forkedAt: new Date().toISOString() }],
    ['a clean-room preview', { kind: 'preview' }],
    ['a fork', { forkedFrom: install, forkedAt: new Date().toISOString() }],
  ];
  const copyIds = new Map<string, ReturnType<typeof scopeId.parse>>();
  const request = (s: string, secret = 'INSTALL-SECRET') => ({
    tenantId: t,
    scopeId: s,
    provider: 'scrive',
    secret: { apiToken: secret },
    grants: [],
    createdBy: admin,
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-conn-relay-inert-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    await host.admin.createTenant(staff, { id: t, slug: 'inert', name: 'Inert' });
    await host.provisionScope(staff, { tenantId: t, scopeId: install, vertical: 'acme-crm' });
    for (const [name, shape] of copies) {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'acme-crm', ...shape });
      copyIds.set(name, s);
    }
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('twin: the install creates its connection', async () => {
    expect((await relayConnectionUpsert(host, actor, request(install))).created).toBe(true);
  });

  for (const [name] of copies) {
    it(`${name}: refused 403 before the probe, and the install's credential is untouched`, async () => {
      const [before] = await host.admin.listConnections(staff, { tenantId: t, provider: 'scrive' });
      let probed = 0;
      const err = await relayConnectionUpsert(host, actor, request(copyIds.get(name)!, 'COPY-SECRET'), {
        probeCandidate: async () => (probed++, undefined),
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConnectionRelayError);
      expect(err).toMatchObject({ status: 403, message: PREVIEW_CONNECTIONS_REFUSAL });
      expect(probed).toBe(0);
      // No new row, no rotation: the one connection still opens to the install's secret.
      const after = await host.admin.listConnections(staff, { tenantId: t, provider: 'scrive' });
      expect(after).toEqual([before]);
      const opened = await host.admin.openConnection(t, 'acme-crm', 'scrive');
      expect(opened?.secret).toEqual({ apiToken: 'INSTALL-SECRET' });
    });
  }

  it('the next case along: the install still rotates its own connection afterwards', async () => {
    expect((await relayConnectionUpsert(host, actor, request(install, 'ROTATED'))).created).toBe(false);
  });
});

/**
 * #2100: a provider may finish its own credential on the platform side before it is probed and
 * stored — Microsoft 365 generates a connection's keypair here. What the relay owes it: the
 * previous secret on a rotation (so a keypair survives an edit), the probe seeing exactly what
 * is stored, and the provider's expiry landing on the row.
 */
describe('relayConnectionUpsert — a provider that prepares its own credential (#2100)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const actor = platformActorId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const admin = principalId.parse(ulid());

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-conn-prepare-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(9)) });
    await host.admin.createTenant(staff, { id: t, slug: 'prep', name: 'Prep' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'desk' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const request = (secret: Record<string, string>) => ({
    tenantId: t,
    scopeId: s,
    provider: 'mailbox',
    secret,
    grants: [],
    createdBy: admin,
  });
  const EXPIRES = '2027-10-07T12:00:00.000Z';

  it('stores what the provider prepared, probes that, and records its expiry', async () => {
    const seen: { previous: unknown; probed: unknown }[] = [];
    let probedSecret: unknown;
    const result = await relayConnectionUpsert(host, actor, request({ clientId: 'app-1' }), {
      prepareCandidate: () => async (candidate, previous) => {
        seen.push({ previous, probed: undefined });
        return { secret: { ...candidate, privateKey: 'KEY-1' }, expiresAt: EXPIRES };
      },
      probeCandidate: async (_provider, secret) => {
        probedSecret = secret;
        return { ok: false, refused: false, accountRef: null, accountLabel: null, facts: [], error: 'not yet' };
      },
    });
    expect(seen[0]!.previous).toBeUndefined();
    expect(probedSecret).toEqual({ clientId: 'app-1', privateKey: 'KEY-1' });
    expect((await host.admin.openConnection(t, 'desk', 'mailbox'))?.secret).toEqual({ clientId: 'app-1', privateKey: 'KEY-1' });
    const [row] = await host.admin.listConnections(staff, { tenantId: t, provider: 'mailbox' });
    expect(row!.id).toBe(result.connectionId);
    expect(row!.expiresAt).toBe(EXPIRES);
  });

  it('hands the provider the live secret on a rotation, so what must survive an edit can', async () => {
    let previous: Record<string, string> | undefined;
    await relayConnectionUpsert(host, actor, request({ clientId: 'app-2' }), {
      prepareCandidate: () => async (candidate, prev) => {
        previous = prev;
        return { secret: { ...candidate, privateKey: prev?.privateKey ?? 'NEW' } };
      },
    });
    expect(previous).toEqual({ clientId: 'app-1', privateKey: 'KEY-1' });
    expect((await host.admin.openConnection(t, 'desk', 'mailbox'))?.secret).toEqual({ clientId: 'app-2', privateKey: 'KEY-1' });
  });

  it("a provider's preparation that refuses stores nothing, and the live credential stays", async () => {
    await relayConnectionUpsert(host, actor, request({ clientId: 'kept' }), { prepareCandidate: () => undefined });
    // A key the provider says cannot replace this connection's (#3189: another Stripe account).
    await expect(
      relayConnectionUpsert(host, actor, request({ clientId: 'elsewhere' }), {
        prepareCandidate: () => async () => {
          throw new ConnectionRelayError('this key belongs to another account; connect it as a new connection', 422);
        },
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect((await host.admin.openConnection(t, 'desk', 'mailbox'))?.secret).toEqual({ clientId: 'kept' });
    expect(await host.admin.listConnections(staff, { tenantId: t, provider: 'mailbox' })).toHaveLength(1);
  });

  it('a provider with nothing to add leaves the candidate as given', async () => {
    await relayConnectionUpsert(host, actor, request({ clientId: 'app-3' }), { prepareCandidate: () => undefined });
    expect((await host.admin.openConnection(t, 'desk', 'mailbox'))?.secret).toEqual({ clientId: 'app-3' });
  });

  it("a provider's null expiry clears the one the connection held; an absent one keeps it", async () => {
    const expiryOf = async () => (await host.admin.listConnections(staff, { tenantId: t, provider: 'mailbox' }))[0]!.expiresAt;
    await relayConnectionUpsert(host, actor, request({ clientId: 'app-4' }), {
      prepareCandidate: () => async (candidate) => ({ secret: candidate, expiresAt: EXPIRES }),
    });
    expect(await expiryOf()).toBe(EXPIRES);
    await relayConnectionUpsert(host, actor, request({ clientId: 'app-5' }), {
      prepareCandidate: () => async (candidate) => ({ secret: candidate }),
    });
    expect(await expiryOf()).toBe(EXPIRES);
    // A certificate swapped for a client secret: the expiry described the certificate, now gone.
    await relayConnectionUpsert(host, actor, request({ clientId: 'app-6', clientSecret: 'S' }), {
      prepareCandidate: () => async (candidate) => ({ secret: candidate, expiresAt: null }),
    });
    expect(await expiryOf()).toBeNull();
  });

  it('a provider that prepares nothing rotates a credential the deployment can no longer open', async () => {
    // The same directory under a sealing key it did not seal the live secret with.
    const rekeyed = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k2', new Uint8Array(32).fill(7)) });
    try {
      await expect(rekeyed.admin.openConnection(t, 'desk', 'mailbox')).rejects.toThrow();
      // Twin: a provider that does prepare needs the old secret, and says so rather than guessing.
      await expect(
        relayConnectionUpsert(rekeyed, actor, request({ clientId: 'app-7' }), {
          prepareCandidate: () => async (candidate) => ({ secret: candidate }),
        }),
      ).rejects.toThrow();
      await relayConnectionUpsert(rekeyed, actor, request({ clientId: 'app-7' }), { prepareCandidate: () => undefined });
      expect((await rekeyed.admin.openConnection(t, 'desk', 'mailbox'))?.secret).toEqual({ clientId: 'app-7' });
    } finally {
      await rekeyed.close();
    }
  });
});

/**
 * #3211: a provider whose credential does not say which account it reaches (a Stripe key) is keyed
 * on the account its probe names. Before, every paste rotated the one unkeyed row, so another
 * account's key replaced the credential state written under the first account was read with.
 */
describe('relayConnectionUpsert — a provider keyed on the account its probe names (#3211)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const actor = platformActorId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const admin = principalId.parse(ulid());

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-conn-keyed-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(5)) });
    await host.admin.createTenant(staff, { id: t, slug: 'keyed', name: 'Keyed' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'shop' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const request = (key: string, over: Record<string, unknown> = {}) => ({
    tenantId: t,
    scopeId: s,
    provider: 'paykey',
    secret: { key },
    grants: [],
    createdBy: admin,
    ...over,
  });
  // The provider names the account a key reaches: `A-1` and `A-2` are account A's keys.
  const probe = (accountRef: string | null) => ({ ok: true, refused: false, accountRef, accountLabel: null, facts: [], error: null });
  const previous: (Record<string, string> | undefined)[] = [];
  const keyed = {
    accountFromProbe: (provider: string) => provider === 'paykey',
    probeCandidate: async (_p: string, secret: Record<string, string>) => probe(`acct_${secret.key!.split('-')[0]}`),
    prepareCandidate: () => async (candidate: Record<string, string>, prev: Record<string, string> | undefined) => {
      previous.push(prev);
      return { secret: candidate };
    },
  };
  const live = async () => host.admin.listConnections(staff, { tenantId: t, provider: 'paykey' });

  it('a first key is stored under the account its probe names', async () => {
    const result = await relayConnectionUpsert(host, actor, request('A-1'), keyed);
    expect(result.created).toBe(true);
    expect(await live()).toEqual([expect.objectContaining({ id: result.connectionId, externalAccountRef: 'acct_A' })]);
  });

  it("a key for the same account rotates that account's connection in place", async () => {
    const [before] = await live();
    const result = await relayConnectionUpsert(host, actor, request('A-2'), keyed);
    expect(result).toMatchObject({ created: false, connectionId: before!.id });
    // Its preparation was shown the credential it replaces: the same account's.
    expect(previous.at(-1)).toEqual({ key: 'A-1' });
    expect((await host.admin.openConnection(t, 'shop', 'paykey', 'acct_A'))?.secret).toEqual({ key: 'A-2' });
  });

  it("a key for another account becomes a connection of its own, and the first account's is untouched", async () => {
    const result = await relayConnectionUpsert(host, actor, request('B-1'), keyed);
    expect(result.created).toBe(true);
    expect(previous.at(-1)).toBeUndefined();
    expect((await live()).map((c) => c.externalAccountRef).sort()).toEqual(['acct_A', 'acct_B']);
    expect((await host.admin.openConnection(t, 'shop', 'paykey', 'acct_A'))?.secret).toEqual({ key: 'A-2' });
    expect((await host.admin.openConnection(t, 'shop', 'paykey', 'acct_B'))?.secret).toEqual({ key: 'B-1' });
  });

  const unnamed: [string, Partial<typeof keyed>, number][] = [
    ['names no account', { probeCandidate: async () => probe(null) }, 422],
    ['cannot be reached', { probeCandidate: async () => ({ ...probe(null), ok: false, error: 'timed out' }) }, 503],
    ['is refused', { probeCandidate: async () => ({ ...probe(null), ok: false, refused: true, error: 'bad key' }) }, 422],
    ['is not registered', { probeCandidate: async () => undefined }, 503],
  ];
  for (const [what, over, status] of unnamed) {
    it(`a key whose probe ${what} stores nothing (${status})`, async () => {
      const before = await live();
      await expect(relayConnectionUpsert(host, actor, request('C-1'), { ...keyed, ...over })).rejects.toMatchObject({ status });
      expect(await live()).toEqual(before);
    });
  }

  it("an account the caller names must be the probe's", async () => {
    await expect(relayConnectionUpsert(host, actor, request('A-3', { externalAccountRef: 'acct_B' }), keyed)).rejects.toMatchObject({
      status: 422,
      message: expect.stringMatching(/belongs to paykey account acct_A, not acct_B/),
    });
    expect((await host.admin.openConnection(t, 'shop', 'paykey', 'acct_B'))?.secret).toEqual({ key: 'B-1' });
  });

  it('a connection made before the provider keyed on its probe is rotated as it was, and none is made beside it', async () => {
    const t2 = tenantId.parse(ulid());
    const s2 = scopeId.parse(ulid());
    await host.admin.createTenant(staff, { id: t2, slug: 'legacy', name: 'Legacy' });
    await host.provisionScope(staff, { tenantId: t2, scopeId: s2, vertical: 'shop' });
    const old = await relayConnectionUpsert(host, actor, request('A-1', { tenantId: t2, scopeId: s2 }));
    const result = await relayConnectionUpsert(host, actor, request('B-1', { tenantId: t2, scopeId: s2 }), keyed);
    expect(result).toMatchObject({ created: false, connectionId: old.connectionId });
    // The preparation judges it (Stripe's refuses another account's key), shown the unkeyed row's secret.
    expect(previous.at(-1)).toEqual({ key: 'A-1' });
    expect(await host.admin.listConnections(staff, { tenantId: t2, provider: 'paykey' })).toEqual([
      expect.objectContaining({ id: old.connectionId, externalAccountRef: null }),
    ]);
  });
});
