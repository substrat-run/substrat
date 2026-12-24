import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { mountPlatformSurface, type VerticalScopeHost } from '@substrat-run/vertical-host';
import {
  CONNECTION_BINDING_APPLIED,
  CONNECTION_BINDING_REFUSED,
  CONNECTION_BIND_KIND,
  CONNECTION_REVOKED,
  CONNECTION_REVOKE_KIND,
  CONNECTION_REVOKE_REFUSED,
  CONNECTION_UNBIND_KIND,
  CONNECT_LINK_REVOKED,
  CONNECT_LINK_REVOKE_KIND,
  MAIL_IN_ADDRESS_KIND,
  CONNECT_LINK_REVOKE_REFUSED,
  MAIL_IN_ADDRESS_APPLIED,
  MAIL_IN_ADDRESS_REFUSED,
  RELAY_WRITE_KINDS,
  connectLinkId,
  connectionId,
  moduleManifest,
  permissionKey,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  tenantId,
  type PlatformRequest,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  assertAllowed,
  requestConnectLinkRevoke,
  requestConnectionBind,
  requestConnectionRevoke,
  requestConnectionUnbind,
  requestMailInAddressChange,
  ulid,
  undeclaredOperations,
  webCryptoSecretBox,
  type ConsumerHandler,
  type OperationHandler,
} from '@substrat-run/kernel';
import {
  RELAY_INTENT_RETRY_BASE_MS,
  VerticalClient,
  drainScopePlatformRequests,
  relayWriteIntentHandlers,
  type RelayWriteIntentDeps,
} from '../src/index.js';

/**
 * #3374 (d)(1) end to end: an operation asks for a relay write by writing, the drain runs the relay's
 * core for the scope it read the row from, and the outcome comes back as an event a consumer of the
 * vertical receives. A real SQLite host behind the real platform surface, as the email intent's suite;
 * the relay cores are fakes that record what they were handed, since each has its own suite.
 */

type Env = { PLATFORM_SECRET: string };
const SECRET = 'sekret';
const MANAGE = permissionKey.parse('drive:manage');
const OUTCOMES = [
  CONNECTION_BINDING_APPLIED,
  CONNECTION_BINDING_REFUSED,
  CONNECTION_REVOKED,
  CONNECTION_REVOKE_REFUSED,
  CONNECT_LINK_REVOKED,
  CONNECT_LINK_REVOKE_REFUSED,
  MAIL_IN_ADDRESS_APPLIED,
  MAIL_IN_ADDRESS_REFUSED,
];

const ask = (write: (ctx: Parameters<OperationHandler>[0], input: never) => string) =>
  (async (ctx, input: never) => {
    assertAllowed(await ctx.check(MANAGE));
    return write(ctx, input);
  }) as OperationHandler<never, unknown>;

const driveMod = {
  manifest: moduleManifest.parse({
    id: '@test/drive',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'drive:manage', description: 'manage the drive' }],
    events: { emits: [], consumes: OUTCOMES.map((type) => ({ type, schemaVersion: 1 })) },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'drive',
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE heard (type TEXT NOT NULL, payload TEXT NOT NULL)' }],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'drive/bind': ask((ctx, input) => requestConnectionBind(ctx, input)),
    'drive/unbind': ask((ctx, input) => requestConnectionUnbind(ctx, input)),
    'drive/revoke': ask((ctx, input) => requestConnectionRevoke(ctx, input)),
    'drive/revoke-link': ask((ctx, input) => requestConnectLinkRevoke(ctx, input)),
    'drive/mail-in': ask((ctx, input) => requestMailInAddressChange(ctx, input)),
    'drive/heard': ((ctx) => ctx.sql.query<{ type: string; payload: string }>('SELECT type, payload FROM heard')) as OperationHandler<never, unknown>,
  }),
  consumers: Object.fromEntries(
    OUTCOMES.map((type) => [
      type,
      ((ctx, event) => {
        ctx.sql.exec('INSERT INTO heard (type, payload) VALUES (?, ?)', [event.type, JSON.stringify(event.payload)]);
      }) as ConsumerHandler,
    ]),
  ),
};

const CONN = connectionId.parse(ulid());
const LINK = connectLinkId.parse(ulid());
/** A mail-in address as the lifecycle answers one: the tag is the capability the journal must never hold. */
const ADDRESS = { address: 'mail+capability-tag-7f3@in.example', createdAt: '2000-01-01T00:00:00.000Z' };

describe('the relay writes, asked for by writing (#3374 (d)(1))', () => {
  let dir: string | undefined;
  let host: SqliteScopeHost | undefined;
  afterEach(async () => {
    await host?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    host = undefined;
    dir = undefined;
  });

  const world = async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-relay-intents-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)) });
    host.registerModule(driveMod);
    const staff = platformActorId.parse(ulid());
    const t: TenantId = tenantId.parse(ulid());
    const s: ScopeId = scopeId.parse(ulid());
    const clerk: PrincipalId = principalId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `drive-${ulid().toLowerCase()}`, name: 'Drive' });
    await host.admin.grantEntitlement(staff, t, 'drive');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'drive' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.defineRole(staff, t, { key: 'clerk', permissions: [MANAGE], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: clerk, roleKey: 'clerk', node: { tenantId: t, scopeId: s } });

    const app = new Hono<{ Bindings: Env }>();
    mountPlatformSurface<Env>(app, {
      platformSecret: (env) => env.PLATFORM_SECRET,
      hostFor: () => host as unknown as VerticalScopeHost,
      roles: [],
      ownerRoleKey: 'clerk',
    });
    const client = new VerticalClient({
      fetch: ((input: RequestInfo, init?: RequestInit) => app.request(input, init, { PLATFORM_SECRET: SECRET })) as typeof fetch,
      platformSecret: SECRET,
    });

    let clock = new Date();
    const calls: { core: string; input: unknown }[] = [];
    const deps: RelayWriteIntentDeps = {
      bind: async (input) => {
        calls.push({ core: 'bind', input });
        return { connectionId: input.connectionId, scopeId: input.scopeId, options: input.options ?? {}, boundAt: clock.toISOString() };
      },
      unbind: async (input) => {
        calls.push({ core: 'unbind', input });
        return { connectionId: input.connectionId, scopeId: input.scopeId, unbound: true as const };
      },
      revoke: async (input) => {
        calls.push({ core: 'revoke', input });
        return { connectionId: input.connectionId, scopeId: input.scopeId, revoked: true as const };
      },
      revokeLink: async (input) => {
        calls.push({ core: 'revokeLink', input });
        return { link: { id: input.linkId, status: 'revoked' } } as never;
      },
      mailIn: async (input) => {
        calls.push({ core: 'mailIn', input });
        return input.action === 'revoke' ? null : ADDRESS;
      },
      currentMailIn: async () => ADDRESS,
      now: () => clock,
      maxAttempts: 3,
    };
    const drain = () =>
      drainScopePlatformRequests(
        client,
        { tenantId: t, scopeId: s, vertical: 'drive', scope: { kind: 'app', forkedFrom: null }, lifecycle: { scope: 'active', tenant: 'active' } },
        relayWriteIntentHandlers(deps),
      );
    const stub = await host.getScope(clerk, t, s);
    const heard = async () =>
      (await stub.invoke<{ type: string; payload: string }[]>('drive/heard')).map((h) => ({ type: h.type, ...(JSON.parse(h.payload) as object) }));
    const intent = async (id: string) => (await host!.listPlatformRequestHistory(t, s)).find((r) => r.id === id)!;
    return { stub, t, s, clerk, deps, calls, drain, heard, intent, advance: (ms: number) => (clock = new Date(clock.getTime() + ms)) };
  };

  it.each([
    ['drive/bind', { connectionId: CONN, options: { folder: 'inbox' } }, 'bind', CONNECTION_BINDING_APPLIED, (w: { t: TenantId; s: ScopeId; clerk: PrincipalId }) => ({ tenantId: w.t, scopeId: w.s, connectionId: CONN, options: { folder: 'inbox' }, boundBy: w.clerk })],
    ['drive/unbind', { connectionId: CONN }, 'unbind', CONNECTION_BINDING_APPLIED, (w: { t: TenantId; s: ScopeId; clerk: PrincipalId }) => ({ tenantId: w.t, scopeId: w.s, connectionId: CONN, unboundBy: w.clerk })],
    ['drive/revoke', { connectionId: CONN }, 'revoke', CONNECTION_REVOKED, (w: { t: TenantId; s: ScopeId; clerk: PrincipalId }) => ({ tenantId: w.t, scopeId: w.s, connectionId: CONN, revokedBy: w.clerk })],
    ['drive/revoke-link', { linkId: LINK }, 'revokeLink', CONNECT_LINK_REVOKED, (w: { t: TenantId; s: ScopeId }) => ({ tenantId: w.t, scopeId: w.s, linkId: LINK })],
    ['drive/mail-in', { action: 'request', allowlist: ['@acme.example'] }, 'mailIn', MAIL_IN_ADDRESS_APPLIED, (w: { t: TenantId; s: ScopeId; clerk: PrincipalId }) => ({ tenantId: w.t, scopeId: w.s, action: 'request', createdBy: w.clerk, allowlist: ['@acme.example'] })],
  ] as const)('%s: run for the scope it was read from, as the person whose check passed; the vertical hears it', async (op, input, core, type, expected) => {
    const w = await world();
    const id = await w.stub.invoke<string>(op, input);
    expect(w.calls).toEqual([]); // nothing leaves inside the operation

    expect(await w.drain()).toMatchObject({ drained: 1, done: 1 });
    expect(w.calls).toEqual([{ core, input: expected(w) }]);
    expect(await w.intent(id)).toMatchObject({ status: 'done', attempts: 1 });
    expect(await w.heard()).toEqual([expect.objectContaining({ type, request: id, attempts: 1, code: null, status: null, gaveUp: false })]);
    expect(await w.drain()).toMatchObject({ drained: 0 });
  });

  it("a relay's refusal is final; a transient failure waits, and is given up at the bound with an event", async () => {
    const w = await world();
    w.deps.bind = async () => {
      throw Object.assign(new Error('unknown connection'), { status: 404, code: 'not_found' });
    };
    const refused = await w.stub.invoke<string>('drive/bind', { connectionId: CONN });
    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect(await w.intent(refused)).toMatchObject({ status: 'failed', lastError: 'unknown connection', failure: { origin: 'platform', code: 'not_found' } });
    expect(await w.heard()).toEqual([
      expect.objectContaining({ type: CONNECTION_BINDING_REFUSED, request: refused, action: 'bind', code: 'not_found', status: 404, gaveUp: false }),
    ]);

    let tries = 0;
    w.deps.revokeLink = async () => {
      tries++;
      throw Object.assign(new Error('the directory did not answer'), { status: 503 });
    };
    const flaky = await w.stub.invoke<string>('drive/revoke-link', { linkId: LINK });
    expect(await w.drain()).toMatchObject({ pending: 1 });
    // Inside the first wait: deferred, not tried, and no attempt counted.
    w.advance(RELAY_INTENT_RETRY_BASE_MS / 2);
    await w.drain();
    expect([tries, (await w.intent(flaky)).attempts]).toEqual([1, 1]);

    w.advance(RELAY_INTENT_RETRY_BASE_MS);
    await w.drain();
    w.advance(RELAY_INTENT_RETRY_BASE_MS * 2);
    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect(tries).toBe(3);
    expect(await w.intent(flaky)).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/^gave up after 3 attempts/) });
    expect((await w.heard()).at(-1)).toEqual(
      expect.objectContaining({ type: CONNECT_LINK_REVOKE_REFUSED, request: flaky, linkStatus: null, status: 503, gaveUp: true, attempts: 3 }),
    );
  });

  it("a connection's revoke is told revoked only when the relay answered it: a refusal and a give-up are each a revoke-refused (#4828)", async () => {
    const w = await world();
    w.deps.revoke = async () => {
      throw Object.assign(new Error('unknown connection'), { status: 404, code: 'not_found' });
    };
    const refused = await w.stub.invoke<string>('drive/revoke', { connectionId: CONN });
    expect(await w.drain()).toMatchObject({ failed: 1 });
    expect(await w.intent(refused)).toMatchObject({ status: 'failed', failure: { origin: 'platform', code: 'not_found' } });

    w.deps.revoke = async () => {
      throw Object.assign(new Error('connection still reads live after its revoke; ask again'), { status: 503 });
    };
    const stuck = await w.stub.invoke<string>('drive/revoke', { connectionId: CONN });
    for (let i = 0; i < 3; i++) {
      await w.drain();
      w.advance(RELAY_INTENT_RETRY_BASE_MS * 4);
    }
    expect(await w.intent(stuck)).toMatchObject({ status: 'failed', attempts: 3 });
    expect(await w.heard()).toEqual([
      expect.objectContaining({ type: CONNECTION_REVOKE_REFUSED, request: refused, connectionId: CONN, code: 'not_found', status: 404, gaveUp: false }),
      expect.objectContaining({ type: CONNECTION_REVOKE_REFUSED, request: stuck, connectionId: CONN, status: 503, gaveUp: true, attempts: 3 }),
    ]);
  });

  it("the mail-in address never reaches the scope's journal; a rotation's repeat does not rotate again", async () => {
    const w = await world();
    const requested = await w.stub.invoke<string>('drive/mail-in', { action: 'request' });
    // The live address predates this ask, so the rotation runs.
    const rotated = await w.stub.invoke<string>('drive/mail-in', { action: 'rotate' });
    expect(await w.drain()).toMatchObject({ done: 2 });
    expect(w.calls.map((c) => (c.input as { action: string }).action)).toEqual(['request', 'rotate']);

    const journal = JSON.stringify([await w.intent(requested), await w.intent(rotated), await w.heard()]);
    expect(journal).not.toContain('capability-tag');
    expect(await w.intent(rotated)).toMatchObject({ result: { action: 'rotate', active: true } });

    // The scope's live address is newer than this ask: it was rotated since (its first settle lost, or
    // another door), so the scope already has what it asked for.
    w.deps.currentMailIn = async () => ({ ...ADDRESS, createdAt: '9999-01-01T00:00:00.000Z' });
    const repeat = await w.stub.invoke<string>('drive/mail-in', { action: 'rotate' });
    expect(await w.drain()).toMatchObject({ done: 1 });
    expect(w.calls).toHaveLength(2);
    expect((await w.heard()).at(-1)).toEqual(expect.objectContaining({ type: MAIL_IN_ADDRESS_APPLIED, request: repeat, action: 'rotate', active: true }));
  });
});

describe('who may ask for a relay write (#3374 (d)(1))', () => {
  const ctx = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), vertical: 'drive' };
  const rowOf = (kind: string, payload: unknown): PlatformRequest => ({
    id: platformRequestId.parse(ulid()),
    kind,
    payload,
    requestedBy: { system: 'schedule:drive/nightly' } as never,
    impersonation: null,
    status: 'pending',
    attempts: 0,
    lastError: null,
    failure: null,
    result: null,
    requestedAt: new Date().toISOString(),
    settledAt: null,
  });

  it('a write that records who asked is refused for a requester who is not a person; a revoke is not', async () => {
    const ran: string[] = [];
    const handlers = relayWriteIntentHandlers({
      bind: async () => (ran.push('bind'), {}) as never,
      unbind: async () => (ran.push('unbind'), {}) as never,
      revoke: async () => (ran.push('revoke'), {}) as never,
      revokeLink: async (input) => (ran.push('revokeLink'), { link: { id: input.linkId, status: 'revoked' } }) as never,
      mailIn: async () => (ran.push('mailIn'), null),
      currentMailIn: async () => null,
    });
    expect(Object.keys(handlers).sort()).toEqual([...RELAY_WRITE_KINDS].sort());

    const bind = await handlers[CONNECTION_BIND_KIND]!(ctx, rowOf(CONNECTION_BIND_KIND, { connectionId: CONN }));
    expect(bind).toMatchObject({ status: 'failed', failure: { code: 'forbidden' }, event: { type: CONNECTION_BINDING_REFUSED, payload: { status: 403 } } });
    // #4828: a connection's revoke records who asked, so a schedule or a consumer cannot end one.
    const ended = await handlers[CONNECTION_REVOKE_KIND]!(ctx, rowOf(CONNECTION_REVOKE_KIND, { connectionId: CONN }));
    expect(ended).toMatchObject({ status: 'failed', failure: { code: 'forbidden' }, event: { type: CONNECTION_REVOKE_REFUSED, payload: { status: 403, connectionId: CONN } } });

    const revoke = await handlers[CONNECT_LINK_REVOKE_KIND]!(ctx, rowOf(CONNECT_LINK_REVOKE_KIND, { linkId: LINK }));
    expect(revoke).toMatchObject({ status: 'done', event: { type: CONNECT_LINK_REVOKED } });
    expect(ran).toEqual(['revokeLink']);
  });
});

// #3473: the readiness read attributes a relay write's receipt by its `deliveryPath` alone, so a settled
// one carries exactly the drain context's, beside what the write keeps, and none without one.
describe("a relay write's receipt records the drain's delivery path (#3473)", () => {
  const handlers = relayWriteIntentHandlers({
    bind: async (input) => ({ connectionId: input.connectionId, scopeId: input.scopeId, options: {}, boundAt: '2026-12-03T10:00:00.000Z' }),
    unbind: async (input) => ({ connectionId: input.connectionId, scopeId: input.scopeId, unbound: true as const }),
    revoke: async (input) => ({ connectionId: input.connectionId, scopeId: input.scopeId, revoked: true as const }),
    revokeLink: async (input) => ({ link: { id: input.linkId, status: 'revoked' } }) as never,
    mailIn: async () => ADDRESS,
    currentMailIn: async () => null,
  });
  const row = (kind: string, payload: unknown): PlatformRequest => ({
    id: platformRequestId.parse(ulid()),
    kind,
    payload,
    requestedBy: principalId.parse(ulid()),
    impersonation: null,
    status: 'pending',
    attempts: 0,
    lastError: null,
    failure: null,
    result: null,
    requestedAt: new Date().toISOString(),
    settledAt: null,
  });
  const writes = [
    [CONNECTION_BIND_KIND, { connectionId: CONN }, { connectionId: CONN }],
    [CONNECTION_UNBIND_KIND, { connectionId: CONN }, { unbound: true }],
    [CONNECTION_REVOKE_KIND, { connectionId: CONN }, { connectionId: CONN, revoked: true }],
    [CONNECT_LINK_REVOKE_KIND, { linkId: LINK }, { linkId: LINK, status: 'revoked' }],
    [MAIL_IN_ADDRESS_KIND, { action: 'request' }, { action: 'request', active: true }],
  ] as const;
  const cases = writes.flatMap(([kind, payload, kept]) =>
    (['broker-kick', 'drain', undefined] as const).map((deliveryPath) => [kind, deliveryPath, payload, kept] as const),
  );

  it.each(cases)('%s settled with delivery path %s', async (kind, deliveryPath, payload, kept) => {
    const ctx = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), vertical: 'drive', ...(deliveryPath ? { deliveryPath } : {}) };
    const outcome = await handlers[kind]!(ctx, row(kind, payload));
    expect(outcome).toMatchObject({ status: 'done', result: kept });
    if (deliveryPath) expect(outcome.result).toMatchObject({ deliveryPath });
    else expect(outcome.result).not.toHaveProperty('deliveryPath');
  });
});
