import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, queueView, scopeId, tenantId } from '@substrat-run/contracts';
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
 * #3877: the app's delivery-broker queue, through the control plane, under the dead letter's rule:
 * the tenant's own credential is given each waiting message's content, staff never are, whatever the
 * deployment answered, and each read leaves an access row saying which. The environment a read
 * reaches is `brokerEnvironmentOf`'s, shared with the dead letter and held by its test. The
 * deployment's door is vertical-host's `broker-queue.test.ts`.
 */
describe('/tenants/:tenantId/scopes/:scopeId/broker/queue (#3877)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const A = tenantId.parse(ulid());
  const B = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  let asTenant: Record<string, string>;
  let asOtherTenant: Record<string, string>;

  /** The deployment's answer: a waiting delivery WITH content, whatever it was asked, so the plane's strip is what is tested. */
  const delivery = {
    messageId: ulid(),
    receiver: 'default',
    kind: 'event',
    type: 'order.placed',
    scopeId: s,
    committedAt: '2026-11-28T10:00:00.000Z',
    key: null,
    attempts: 2,
    receivedAt: '2026-11-28T10:00:01.000Z',
    wait: 'paused',
    nextAt: '2026-11-28T10:05:00.000Z',
    lastStatus: 503,
    traceId: null,
    invocationId: null,
    ttlEndsAt: null,
    repeatSafe: true,
    lastError: 'receiver said: no mailbox for Ada',
    body: '{"payload":"{\\"name\\":\\"Ada\\"}"}',
  };
  const queue = {
    totals: { depth: 1, oldestAt: '2026-11-28T10:00:01.000Z', pausedReceivers: 1, deadLetters: 0 },
    held: 0,
    receivers: [
      { receiver: 'default', pending: 1, retrying: 1, dead: 0, oldestAt: '2026-11-28T10:00:01.000Z', state: 'paused', blockedUntil: '2026-11-28T10:05:00.000Z', failures: 4 },
    ],
    deliveries: [delivery],
  };
  const asked: boolean[] = [];
  const moves: string[] = [];
  let broker = true;
  const deployment = {
    moveBrokerQueue: async (_t: string, move: { verb: string; target: Record<string, string> }) => {
      moves.push(`${move.verb} ${Object.values(move.target).join(' ')}`);
      return broker ? { moved: move.verb === 'resume' ? 1 : 0 } : null;
    },
    // As vertical-host answers: the page its own `queueView` makes, `content` key and all.
    brokerQueue: async (_t: string, _q: unknown, content: boolean) => {
      asked.push(content);
      return broker ? { ...queueView(queue, true), content } : null;
    },
  } as unknown as VerticalClient;

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const read = (headers: Record<string, string>, tenant = A) => app.request(`/tenants/${tenant}/scopes/${s}/broker/queue`, { headers });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-broker-queue-'));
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
    asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: A, principal: principalId.parse(ulid()) }) };
    asOtherTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: B }) };
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("shows a mail's addresses and never its text, even to the tenant's own credential", () => {
    const body = JSON.stringify({ id: '1', kind: 'send-email', payload: JSON.stringify({ to: 'ada@example.com', text: 's3cr3t' }) });
    const mail = { ...delivery, kind: 'intent', type: 'send-email', body };
    const [seen] = queueView({ ...queue, deliveries: [mail] }, true).deliveries;
    expect(seen!.body).toContain('ada@example.com');
    expect(seen!.body).not.toContain('s3cr3t');
  });

  it("gives the tenant's own credential content and staff none, records each read, and refuses another tenant at the pin", async () => {
    asked.length = 0;
    const tenant = await read(asTenant);
    expect(tenant.status).toBe(200);
    expect(await tenant.json()).toEqual({ ...queue, content: true, environment: 'prod' });

    const ops = (await (await read(asStaff)).json()) as { content: boolean; deliveries: Record<string, unknown>[]; receivers: unknown[] };
    expect(ops.content).toBe(false);
    expect(ops.receivers).toEqual(queue.receivers);
    expect(ops.deliveries[0]).not.toHaveProperty('body');
    expect(ops.deliveries[0]).not.toHaveProperty('lastError');
    expect(JSON.stringify(ops)).not.toContain('Ada');
    expect(ops.deliveries[0]).toMatchObject({ messageId: delivery.messageId, wait: 'paused', lastStatus: 503 });

    expect((await read(asOtherTenant)).status).toBe(403);
    // Content was asked of the deployment only on the tenant's read; the other tenant reached nothing.
    expect(asked).toEqual([true, false]);

    const rows = (await host.admin.accessLog(staff, { method: 'brokerQueue' })).filter((r) => r.method === 'brokerQueue');
    expect(rows.map((r) => JSON.parse(r.params ?? 'null'))).toEqual([{ content: true }, { content: false }]);
    expect(rows.every((r) => r.tenantId === A && r.scopeId === s && r.resultCount === 1)).toBe(true);
    expect((await app.request(`/tenants/${A}/scopes/${s}/broker/queue?limit=0`, { headers: asTenant })).status).toBe(400);
  });

  it('resumes a receiver and sends a message now, recording each on the admin log with its actor whether or not anything moved', async () => {
    const move = (verb: string, headers: Record<string, string>, body: unknown, tenant = A) =>
      app.request(`/tenants/${tenant}/scopes/${s}/broker/queue/${verb}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    moves.length = 0;
    expect(await (await move('resume', asTenant, { receiver: 'default' })).json()).toEqual({ moved: 1 });
    expect(await (await move('send-now', asStaff, { messageId: delivery.messageId })).json()).toEqual({ moved: 0 });
    expect((await move('resume', asOtherTenant, { receiver: 'default' }, A)).status).toBe(403);
    expect((await move('send-now', asTenant, { receiver: 'default' })).status).toBe(400);
    expect(moves).toEqual(['resume default', `send-now ${delivery.messageId}`]);

    const resumed = await host.admin.auditLog(staff, { tenantId: A, scopeId: s, action: 'resumeBrokerReceiver' });
    const sent = await host.admin.auditLog(staff, { tenantId: A, scopeId: s, action: 'sendBrokerMessageNow' });
    expect(resumed.map((r) => [r.actor, r.after])).toEqual([[serviceActor, { receiver: 'default', moved: 1 }]]);
    expect(sent.map((r) => [r.actor, r.after])).toEqual([[staff, { messageId: delivery.messageId, moved: 0 }]]);
  });

  it('answers 404 when the app runs no broker', async () => {
    broker = false;
    try {
      expect((await read(asTenant)).status).toBe(404);
      expect((await app.request(`/tenants/${A}/scopes/${s}/broker/queue/resume`, { method: 'POST', headers: { ...asTenant, 'content-type': 'application/json' }, body: '{"receiver":"default"}' })).status).toBe(404);
    } finally {
      broker = true;
    }
  });
});
