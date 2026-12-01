import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  mintTenantToken,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
} from '../src/index.js';

/**
 * #3474: the app's delivery-broker dead letter, through the control plane. The rule is the plane's,
 * not the caller's: the tenant's own credential is given content, staff never are, whatever the
 * deployment answered. A resend or a discard leaves an admin-log row naming who asked; a read leaves
 * an access row saying whether content was given. The deployment's door is vertical-host's
 * `broker-dead-letters.test.ts`.
 */
describe('/tenants/:tenantId/scopes/:scopeId/broker/dead-letters (#3474)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const A = tenantId.parse(ulid());
  const B = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const person = principalId.parse(ulid());
  let asTenant: Record<string, string>;
  let asOtherTenant: Record<string, string>;

  /** The deployment's answer: a dead letter WITH content, whatever it was asked, so the plane's strip is what is tested. */
  const entry = {
    messageId: ulid(),
    receiver: 'default',
    kind: 'event',
    type: 'order.placed',
    scopeId: s,
    committedAt: '2026-11-28T10:00:00.000Z',
    key: null,
    attempts: 5,
    lastStatus: 500,
    deadAt: '2026-11-28T10:05:00.000Z',
    expiresAt: '2026-12-12T10:05:00.000Z',
    resends: 0,
    lastError: 'receiver said: bad address for Ada',
    body: '{"payload":"{\\"name\\":\\"Ada\\"}"}',
  };
  const asked: { content: boolean; environment?: string }[] = [];
  const moves: string[] = [];
  let broker = true;
  const deployment = {
    brokerDeadLetters: async (_t: string, _q: unknown, content: boolean, environment?: string) => {
      asked.push({ content, ...(environment === undefined ? {} : { environment }) });
      return broker ? { entries: [entry], content } : null;
    },
    moveBrokerDeadLetter: async (_t: string, verb: string, target: { messageId: string }, environment?: string) => {
      moves.push(`${verb} ${target.messageId}${environment === undefined ? '' : ` @${environment}`}`);
      return broker ? { moved: 1 } : null;
    },
  } as unknown as VerticalClient;

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const read = (headers: Record<string, string>, tenant = A) =>
    app.request(`/tenants/${tenant}/scopes/${s}/broker/dead-letters`, { headers });
  const move = (verb: 'resend' | 'discard', headers: Record<string, string>, body: unknown = { messageId: entry.messageId }) =>
    app.request(`/tenants/${A}/scopes/${s}/broker/dead-letters/${verb}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-broker-dead-letters-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      tenantTokenSecret: TENANT_SECRET,
      resolveVertical: async () => deployment,
    });
    for (const [tenant, slug] of [[A, 'acme'], [B, 'tenant-b']] as const) {
      await host.admin.createTenant(staff, { id: tenant, slug, name: slug });
    }
    await host.provisionScope(staff, { tenantId: A, scopeId: s, vertical: 'acme/shop' });
    await host.admin.activateScope(staff, A, s);
    asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: A, principal: person }) };
    asOtherTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: B }) };
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("gives the tenant's own credential content, and staff none even when the deployment sent it", async () => {
    asked.length = 0;
    const tenant = await read(asTenant);
    expect(tenant.status).toBe(200);
    // #3639: production's broker, said so; the deployment is asked as before, naming no environment.
    expect(await tenant.json()).toEqual({ content: true, entries: [entry], environment: 'prod' });

    const ops = await read(asStaff);
    expect(ops.status).toBe(200);
    const page = (await ops.json()) as { content: boolean; entries: Record<string, unknown>[] };
    expect(page.content).toBe(false);
    expect(page.entries).toHaveLength(1);
    expect(page.entries[0]).not.toHaveProperty('body');
    expect(page.entries[0]).not.toHaveProperty('lastError');
    expect(JSON.stringify(page)).not.toContain('Ada');
    expect(page.entries[0]).toMatchObject({ messageId: entry.messageId, type: 'order.placed', lastStatus: 500, attempts: 5 });
    // The deployment was asked for content only on the tenant's read.
    expect(asked).toEqual([{ content: true }, { content: false }]);

    const rows = (await host.admin.accessLog(staff, { method: 'brokerDeadLetters' })).filter((r) => r.method === 'brokerDeadLetters');
    expect(rows.map((r) => JSON.parse(r.params ?? 'null'))).toEqual([{ content: true }, { content: false }]);
    expect(rows.every((r) => r.tenantId === A && r.scopeId === s && r.resultCount === 1)).toBe(true);
  });

  it("refuses another tenant's credential at the path pin, before the deployment is asked", async () => {
    asked.length = 0;
    expect((await read(asOtherTenant)).status).toBe(403);
    expect((await move('resend', asOtherTenant)).status).toBe(403);
    expect(asked).toEqual([]);
  });

  it('records each resend and discard on the admin log with its actor, whether or not a delivery moved', async () => {
    moves.length = 0;
    expect(await (await move('resend', asTenant)).json()).toEqual({ moved: 1 });
    expect(await (await move('discard', asStaff, { messageId: entry.messageId, receiver: 'default' })).json()).toEqual({ moved: 1 });
    expect(moves).toEqual([`resend ${entry.messageId}`, `discard ${entry.messageId}`]);
    const resent = await host.admin.auditLog(staff, { tenantId: A, scopeId: s, action: 'resendBrokerDeadLetter' });
    const discarded = await host.admin.auditLog(staff, { tenantId: A, scopeId: s, action: 'discardBrokerDeadLetter' });
    expect(resent.map((r) => [r.actor, r.after])).toEqual([[serviceActor, { messageId: entry.messageId, moved: 1 }]]);
    expect(discarded.map((r) => [r.actor, r.after])).toEqual([[staff, { messageId: entry.messageId, receiver: 'default', moved: 1 }]]);
    expect((await move('resend', asTenant, { receiver: 'default' })).status).toBe(400);
  });

  it("reads and moves a named environment's broker through its scope, and says which (#3639)", async () => {
    const staging = scopeId.parse(ulid());
    await host.provisionScope(staff, {
      tenantId: A,
      scopeId: staging,
      vertical: 'acme/shop',
      kind: 'preview',
      slug: previewScopeSlug('acme/shop', 'staging'),
      forkedFrom: s,
      forkedAt: new Date().toISOString(),
    });
    await host.admin.activateScope(staff, A, staging);
    asked.length = 0;
    moves.length = 0;
    // A preview the directory does not name an environment reads production's, as before.
    expect(await (await app.request(`/tenants/${A}/scopes/${staging}/broker/dead-letters`, { headers: asTenant })).json()).toMatchObject({
      environment: 'prod',
    });
    await host.admin.defineEnvironment(staff, { tenantId: A, vertical: 'acme/shop', name: 'staging' });
    expect(await (await app.request(`/tenants/${A}/scopes/${staging}/broker/dead-letters`, { headers: asTenant })).json()).toMatchObject({
      environment: 'staging',
    });
    expect(asked).toEqual([{ content: true }, { content: true, environment: 'staging' }]);
    const resent = await app.request(`/tenants/${A}/scopes/${staging}/broker/dead-letters/resend`, {
      method: 'POST',
      headers: { ...asTenant, 'content-type': 'application/json' },
      body: JSON.stringify({ messageId: entry.messageId }),
    });
    expect(await resent.json()).toEqual({ moved: 1 });
    expect(moves).toEqual([`resend ${entry.messageId} @staging`]);
    const audit = await host.admin.auditLog(staff, { tenantId: A, scopeId: staging, action: 'resendBrokerDeadLetter' });
    expect(audit.map((r) => r.after)).toEqual([{ environment: 'staging', messageId: entry.messageId, moved: 1 }]);
    const reads = (await host.admin.accessLog(staff, { method: 'brokerDeadLetters' })).filter((r) => r.scopeId === staging);
    expect(reads.map((r) => JSON.parse(r.params ?? 'null'))).toEqual([{ content: true }, { content: true, environment: 'staging' }]);

    // Archived, the preview keeps its data and its broker, and the environment keeps its name: still that broker's.
    await host.admin.archiveScope(staff, A, staging);
    asked.length = 0;
    expect(await (await app.request(`/tenants/${A}/scopes/${staging}/broker/dead-letters`, { headers: asTenant })).json()).toMatchObject({
      environment: 'staging',
    });
    expect(asked).toEqual([{ content: true, environment: 'staging' }]);
  });

  it('answers 404 when the app runs no broker, and moves and records nothing', async () => {
    broker = false;
    try {
      expect((await read(asTenant)).status).toBe(404);
      const before = (await host.admin.auditLog(staff, { tenantId: A, scopeId: s, action: 'resendBrokerDeadLetter' })).length;
      expect((await move('resend', asTenant)).status).toBe(404);
      expect((await host.admin.auditLog(staff, { tenantId: A, scopeId: s, action: 'resendBrokerDeadLetter' })).length).toBe(before);
    } finally {
      broker = true;
    }
  });
});

describe('VerticalClient.deliveryComparison for a named environment (#3639)', () => {
  const answering = (body: unknown) =>
    new VerticalClient({ fetch: (async () => Response.json(body)) as unknown as typeof fetch, platformSecret: 'secret' });
  const T = tenantId.parse(ulid());

  it("refuses an answer that does not say it is the environment's, and takes production's as before", async () => {
    // A deployment from before #3639 ignores `environment` and answers production's comparison.
    await expect(answering({ tenantId: T, app: 'shop' }).deliveryComparison(T, undefined, 'staging')).rejects.toMatchObject({ status: 501 });
    expect(await answering({ tenantId: T, app: 'shop', environment: 'staging' }).deliveryComparison(T, undefined, 'staging')).toMatchObject({
      environment: 'staging',
    });
    expect(await answering({ tenantId: T, app: 'shop' }).deliveryComparison(T)).toEqual({ tenantId: T, app: 'shop' });
  });
});
