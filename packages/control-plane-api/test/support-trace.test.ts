import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId, type SupportGrantEntry, type TraceView } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  firstBuilderAuth,
  mintTenantToken,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';
import type { ObservabilityReader } from '../src/observability.js';

/**
 * D-92 Q3: an app's developer reads a tenant's trace under a support grant the tenant gave. The
 * tenant gives, lists and revokes on its own path; the developer reads with its own team's
 * credential, only while a grant opens the read, only the app's own hops, and every read is a row
 * in the tenant's admin log before anything is read.
 */
const TENANT_SECRET = 'test-tenant-token-secret';
const PUSH_SECRET = 'test-push-token-secret';
const staff = platformActorId.parse(ulid());
const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
const [CUSTOMER, DEV, OTHER] = [ulid(), ulid(), ulid()].map((t) => tenantId.parse(t));
const scopeApp = scopeId.parse(ulid());
const scopeNotes = scopeId.parse(ulid());
const APP = `support-ticket0-${ulid().toLowerCase()}`;
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const AT = Date.now() - 10 * 60_000;
const call = ulid(AT);

const line = (timestamp: number, source: Record<string, unknown>) => ({ timestamp, source, $metadata: { service: 'svc' } });
/** The trace in the customer's tenant: its request to the granted app, the app's operation, and a peer call into another app. */
const LINES = [
  line(AT + 400, { router: 'request', tenantId: CUSTOMER, scopeId: scopeApp, vertical: APP, hostname: 'help.example.test', status: 201, durationMs: 380, traceId: TRACE }),
  line(AT + 390, {
    substrat: 'invocation', tenantId: CUSTOMER, scopeId: scopeApp, vertical: APP, invocationId: call, operation: 'ticket0/reply',
    status: 201, threw: false, durationMs: 360, level: 'info', eventCount: 0, traceId: TRACE,
  }),
  line(AT + 150, {
    substrat: 'invocation', tenantId: CUSTOMER, scopeId: scopeNotes, vertical: 'notes', invocationId: ulid(AT + 50), operation: 'notes/add',
    status: 200, threw: false, durationMs: 70, level: 'info', eventCount: 0, parentInvocationId: call, traceId: TRACE,
  }),
];

describe('support grants and the trace read under one (D-92 Q3)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const lineReads: string[] = [];
  const as: Record<string, Record<string, string>> = {};
  const reader = {
    serviceMetrics: async () => [],
    async traceLines(input: { tenantId: string }) {
      lineReads.push(input.tenantId);
      return { events: input.tenantId === CUSTOMER ? LINES : [], incomplete: false };
    },
  } as unknown as ObservabilityReader;
  const api = () =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
      observability: reader,
    });
  const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
  const give = async (who = as.customer!) => {
    const res = await api().request(`/tenants/${CUSTOMER}/support-grants`, {
      method: 'POST',
      headers: { ...who, 'content-type': 'application/json' },
      body: JSON.stringify({ vertical: APP, readsFrom: iso(-86_400_000), expiresAt: iso(86_400_000), reason: 'case 42' }),
    });
    return { status: res.status, grant: res.status === 201 ? ((await res.json()) as SupportGrantEntry) : null };
  };
  const read = async (grantId: string, who: Record<string, string>, grantor: string = CUSTOMER) => {
    const q = new URLSearchParams({ grantorTenantId: grantor, grantId, traceId: TRACE, at: new Date(AT).toISOString() });
    const res = await api().request(`/observability/support-trace?${q}`, { headers: who });
    const body = (await res.json()) as { trace?: TraceView; refusal?: string };
    return { status: res.status, body };
  };
  const readRows = () => host.admin.auditLog(staff, { tenantId: CUSTOMER, action: 'readUnderSupportGrant' });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-support-'));
    host = new SqliteScopeHost({ dir });
    for (const [t, slug] of [[CUSTOMER, 'acme'], [DEV, 'dev'], [OTHER, 'other']] as const) {
      await host.admin.createTenant(staff, { id: t, slug: `${slug}-${t.toLowerCase()}`, name: slug });
      as[slug === 'acme' ? 'customer' : slug] = {
        [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: t, principal: principalId.parse(ulid()) }),
      };
    }
    await host.admin.registerVertical(staff, { slug: APP, name: 'Ticket0', source: 'cli', ownerTenant: DEV });
    await host.provisionScope(staff, { tenantId: CUSTOMER, scopeId: scopeApp, vertical: APP });
    await host.provisionScope(staff, { tenantId: CUSTOMER, scopeId: scopeNotes, vertical: 'notes' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('the tenant gives, lists and revokes its grants on its own path, and no other team may', async () => {
    const { status, grant } = await give();
    expect([status, grant?.granteeTenantId]).toEqual([201, DEV]);
    const list = await api().request(`/tenants/${CUSTOMER}/support-grants?active=true`, { headers: as.customer! });
    expect(((await list.json()) as { entries: SupportGrantEntry[] }).entries.map((g) => g.id)).toContain(grant!.id);
    expect((await give(as.dev!)).status).toBe(403);
    const del = await api().request(`/tenants/${CUSTOMER}/support-grants/${grant!.id}`, { method: 'DELETE', headers: as.dev! });
    expect(del.status).toBe(403);
    const revoked = await api().request(`/tenants/${CUSTOMER}/support-grants/${grant!.id}`, { method: 'DELETE', headers: as.customer! });
    expect(((await revoked.json()) as SupportGrantEntry).revokedAt).not.toBeNull();
  });

  it("the developer reads the tenant's trace under the grant: the app's own hops only, recorded in the tenant's log", async () => {
    const { grant } = await give();
    const before = (await readRows()).length;
    const res = await read(grant!.id, as.dev!);
    expect(res.status).toBe(200);
    expect(lineReads.at(-1)).toBe(CUSTOMER);
    expect(res.body.trace!.hops.map((h) => [h.kind, h.scopeId])).toEqual([['request', scopeApp], ['operation', scopeApp]]);
    const rows = await readRows();
    expect(rows.length).toBe(before + 1);
    expect(rows.at(-1)).toMatchObject({ tenantId: CUSTOMER, vertical: APP, after: { grantId: grant!.id, granteeTenantId: DEV, traceId: TRACE } });
  });

  it('opens nothing for another team, a revoked grant, the tenant itself or staff, and reads no line', async () => {
    const { grant } = await give();
    const n = lineReads.length;
    const rows = (await readRows()).length;
    const other = await read(grant!.id, as.other!);
    expect([other.status, other.body.refusal]).toEqual([403, 'unknown']);
    expect((await read(grant!.id, as.customer!)).status).toBe(400);
    expect((await read(grant!.id, { [DEV_ACTOR_HEADER]: staff })).status).toBe(403);
    await host.admin.revokeSupportGrant!(staff, CUSTOMER, grant!.id);
    const revoked = await read(grant!.id, as.dev!);
    expect([revoked.status, revoked.body.refusal]).toEqual([403, 'revoked']);
    expect([lineReads.length, (await readRows()).length]).toEqual([n, rows]);
  });
});
