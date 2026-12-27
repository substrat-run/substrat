import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { connectionId, type ConnectionId, permissionKey, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  createControlPlaneApi, DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth, tenantTokenAuth, firstBuilderAuth,
  pushTokenBuilderAuth, mintPushToken, pushActorFor,
} from '../src/index.js';
import type { ConnectionInspector } from '../src/index.js';
import { NO_SCOPE_BINDINGS_REASON } from '@substrat-run/control-plane-client';

// Real directory and scope tuples: the route must check the delivered grant, not just
// accept a request or find a grant on a different scope. No provider credentials are read.
describe('poll connector binding door', () => {
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid()), other = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid()), wrongVertical = scopeId.parse(ulid()), preview = scopeId.parse(ulid());
  const createdBy = principalId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: actor, 'content-type': 'application/json' };
  const input = { operation: 'maintenance/record-plan', permission: 'plan:record', organizationId: null, currency: 'SEK', window: null, horizonYears: 50 };
  let dir: string, host: SqliteScopeHost, connection: ConnectionId, fortnox: ConnectionId, m365: ConnectionId;
  let app: ReturnType<typeof createControlPlaneApi>;
  const bind = vi.fn<NonNullable<ConnectionInspector['bindScope']>>();
  const bindings = vi.fn<NonNullable<ConnectionInspector['bindings']>>();
  const path = (id = connection, t = tenant, s = scope) => `/tenants/${t}/connections/${id}/bindings/${s}`;
  const write = (body: unknown = input, url = path(), auth = headers) => app.request(url, { method: 'PUT', headers: auth, body: JSON.stringify(body) });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'connection-bindings-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    await host.admin.createTenant(actor, { id: tenant, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(actor, { id: other, slug: 'other', name: 'Other' });
    await host.provisionScope(actor, { tenantId: tenant, scopeId: scope, vertical: 'acme-crm' });
    await host.provisionScope(actor, { tenantId: tenant, scopeId: wrongVertical, vertical: 'other-crm' });
    await host.provisionScope(actor, { tenantId: tenant, scopeId: preview, vertical: 'acme-crm', kind: 'preview' });
    await host.admin.activateScope(actor, tenant, scope);
    await host.admin.activateScope(actor, tenant, wrongVertical);
    connection = connectionId.parse(ulid());
    await host.admin.createConnection(actor, { id: connection, scopes: [], tenantId: tenant, vertical: 'acme-crm', provider: 'planima', label: 'Planima', secret: { apiToken: 'never-return-this' }, createdBy });
    fortnox = connectionId.parse(ulid());
    await host.admin.createConnection(actor, { id: fortnox, scopes: [], tenantId: tenant, vertical: 'acme-crm', provider: 'fortnox', label: 'Fortnox', secret: { apiToken: 'never-return-this-either' }, createdBy });
    m365 = connectionId.parse(ulid());
    await host.admin.createConnection(actor, { id: m365, scopes: [], tenantId: tenant, vertical: 'acme-crm', provider: 'microsoft365', label: 'Microsoft 365', secret: { clientSecret: 'never-return-this-too' }, createdBy });
    bind.mockImplementation(async (_h, row, target) => {
      const value = { ...target, boundAt: '2026-10-15T12:00:00.000Z' };
      await host.admin.putConnectorState(row.id, `${row.provider}:binding:${target.scopeId}`, value);
      return value;
    });
    bindings.mockImplementation(async (_h, row) => (await host.admin.listConnectorState(row.id, `${row.provider}:binding:`)).map((r) => r.value as Awaited<ReturnType<NonNullable<ConnectionInspector['bindScope']>>>));
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth('tenant-secret', actor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth('push-secret')),
      tenantTokenSecret: 'tenant-secret',
      connectionInspectors: { planima: { bindScope: bind, bindings }, fortnox: { bindScope: bind, bindings }, microsoft365: { bindScope: bind, bindings } },
    });
  });
  afterAll(async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); });

  it('refuses a missing grant without creating a binding or granting authority', async () => {
    const response = await write();
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('plan:record');
    expect(bind).not.toHaveBeenCalled();
    expect(await host.admin.listConnectionGrants(actor, tenant)).toEqual([]);
  });
  it('refuses a foreign connection, mismatched vertical, and preview', async () => {
    expect((await write(input, path(connection, other))).status).toBe(404);
    expect((await write(input, path(connection, tenant, wrongVertical))).status).toBe(409);
    expect((await write(input, path(connection, tenant, preview))).status).toBe(403);
    expect(bind).not.toHaveBeenCalled();
  });
  it('rejects caller-supplied tenant/vertical, reversed windows, and fractional horizons', async () => {
    for (const body of [{ ...input, vertical: 'forged' }, { ...input, tenantId: other }, { ...input, window: { fromYear: 2050, toYear: 2026 } }, { ...input, horizonYears: 1.5 }]) {
      expect((await write(body)).status).toBe(400);
    }
    expect(bind).not.toHaveBeenCalled();
  });
  it('does not accept Planima-only configuration for Fortnox', async () => {
    expect((await write(input, path(fortnox))).status).toBe(400);
    expect(bind).not.toHaveBeenCalled();
  });
  it('keeps binding reads and writes staff/service-only', async () => {
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers, body: JSON.stringify({ tenantId: tenant }) });
    expect(minted.status).toBe(201);
    const token = (await minted.json() as { token: string }).token;
    const push = await mintPushToken('push-secret', { actor: await pushActorFor(tenant), tenantId: tenant, tenantSlug: 'acme' });
    for (const credential of [token, push]) {
      const auth = { [SERVICE_TOKEN_HEADER]: credential, 'content-type': 'application/json' };
      expect((await write(input, path(), auth as typeof headers)).status).toBe(403);
      expect((await app.request(path().slice(0, -scope.length - 1), { headers: auth })).status).toBe(403);
    }
    expect(bind).not.toHaveBeenCalled();
  });
  it('binds only after the scoped grant, derives identity, and logs actor and target', async () => {
    await host.admin.grantToConnection(actor, { connectionId: connection, permission: permissionKey.parse('plan:record'), node: { tenantId: tenant, scopeId: scope }, grantedBy: actor });
    const response = await write();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ...input, tenantId: tenant, scopeId: scope, vertical: 'acme-crm' });
    expect(bind).toHaveBeenCalledTimes(1);
    const read = await app.request(`/tenants/${tenant}/connections/${connection}/bindings`, { headers });
    expect(read.status).toBe(200);
    const text = await read.text();
    expect(JSON.parse(text)).toHaveLength(1);
    expect(text).not.toContain('never-return-this');
    const log = (await host.admin.auditLog(actor, { tenantId: tenant })).filter((r) => r.action === 'bindConnectionScope');
    expect(log.map((r) => r.after?.phase)).toEqual(['intent', 'applied']);
    expect(log[0]).toMatchObject({ actor, scopeId: scope, after: { connectionId: connection, permission: 'plan:record' } });
  });
  it('will not write a binding when recording its audit intent fails', async () => {
    const before = bind.mock.calls.length;
    const audit = vi.spyOn(host.admin, 'recordConnectionBindingChange').mockRejectedValueOnce(new Error('audit unavailable'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await write();
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ detail: expect.stringMatching(/^nothing was bound: .*\(reference [^)]+\): audit unavailable$/) });
      expect(bind.mock.calls.length).toBe(before);
    } finally { audit.mockRestore(); log.mockRestore(); }
  });
  it('reports an applied binding with an audit warning when the outcome log fails', async () => {
    const original = host.admin.recordConnectionBindingChange;
    const audit = vi.spyOn(host.admin, 'recordConnectionBindingChange').mockImplementation(async (actor, entry) => {
      if (entry.phase === 'applied') throw new Error('outcome unavailable');
      return original(actor, entry);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await write();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ scopeId: scope, auditWarning: 'outcome unavailable' });
    } finally { audit.mockRestore(); log.mockRestore(); }
  });
  it('binds Fortnox through the same gate and preserves unrelated connector state', async () => {
    await host.admin.grantToConnection(actor, { connectionId: fortnox, permission: permissionKey.parse('ledger:record'), node: { tenantId: tenant, scopeId: scope }, grantedBy: actor });
    await host.admin.putConnectorState(fortnox, 'unrelated', { keep: true });
    const response = await write({ operation: 'ledger/record-period', permission: 'ledger:record' }, path(fortnox));
    expect(response.status).toBe(200);
    expect(await host.admin.getConnectorState(fortnox, 'unrelated')).toEqual({ keep: true });
  });
  it('refuses a Fortnox kind change on a held binding as a 409, before any write or audit', async () => {
    const own = scopeId.parse(ulid());
    await host.provisionScope(actor, { tenantId: tenant, scopeId: own, vertical: 'acme-crm' });
    await host.admin.activateScope(actor, tenant, own);
    await host.admin.grantToConnection(actor, { connectionId: fortnox, permission: permissionKey.parse('ledger:record'), node: { tenantId: tenant, scopeId: own }, grantedBy: actor });
    await host.admin.putConnectorState(fortnox, `fortnox:binding:${own}`, { scopeId: own, operation: 'ledger/record-period', permission: 'ledger:record' });
    const before = bind.mock.calls.length;
    const audited = (await host.admin.auditLog(actor, { tenantId: tenant })).length;
    const response = await write({ operation: 'invoices/record', permission: 'ledger:record', kind: 'supplier-invoice' }, path(fortnox, tenant, own));
    expect(response.status).toBe(409);
    expect(await response.text()).toContain('one Fortnox landing kind per scope; use a separate scope for the other kind (ledger to supplier-invoice)');
    expect(bind.mock.calls.length).toBe(before);
    expect((await host.admin.auditLog(actor, { tenantId: tenant })).length).toBe(audited);
  });
  // #2101: a Microsoft 365 binding names its channel folder, and only it may.
  it('requires a folder for Microsoft 365, refuses one elsewhere, and hands it to the connector', async () => {
    await host.admin.grantToConnection(actor, { connectionId: m365, permission: permissionKey.parse('docs:land'), node: { tenantId: tenant, scopeId: scope }, grantedBy: actor });
    const docs = { operation: 'docs/land', permission: 'docs:land' };
    const before = bind.mock.calls.length;
    for (const body of [docs, { ...docs, folder: '' }, { ...docs, folder: 'General', currency: 'SEK' }]) {
      expect((await write(body, path(m365))).status).toBe(400);
    }
    expect((await write({ ...input, folder: 'General' })).status).toBe(400);
    expect(bind.mock.calls.length).toBe(before);
    const response = await write({ ...docs, folder: 'General' }, path(m365));
    expect(response.status).toBe(200);
    expect(bind.mock.calls.at(-1)?.[2]).toMatchObject({ ...docs, folder: 'General', tenantId: tenant, scopeId: scope, vertical: 'acme-crm' });
    const log = (await host.admin.auditLog(actor, { tenantId: tenant })).filter((r) => r.action === 'bindConnectionScope' && r.after?.connectionId === m365);
    expect(log.map((r) => r.after?.folder)).toEqual(['General', 'General']);
  });
  // A connector's bind that throws an uncoded error (Graph refusing the site, a sign-in that
  // failed) answered the generic 500 with no detail. It says which connector failed, and why.
  it('answers a connector failure as a 502 naming the connector, a reference and the cause', async () => {
    await host.admin.grantToConnection(actor, { connectionId: m365, permission: permissionKey.parse('docs:land'), node: { tenantId: tenant, scopeId: scope }, grantedBy: actor });
    bind.mockRejectedValueOnce(new Error('Graph answered 403 accessDenied'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await write({ operation: 'docs/land', permission: 'docs:land', folder: 'General' }, path(m365));
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        detail: expect.stringMatching(/^the microsoft365 connector could not bind scope \w+ \(reference [^)]+\): Graph answered 403 accessDenied$/),
      });
    } finally { log.mockRestore(); }
  });
  // A provider that holds no scope bindings (here one with no inspector, as mail and e-signing are); one live connection of it.
  let scrive: ConnectionId | undefined;
  const unbindable = async () => {
    if (scrive) return scrive;
    scrive = connectionId.parse(ulid());
    await host.admin.createConnection(actor, { id: scrive, scopes: [], tenantId: tenant, vertical: 'acme-crm', provider: 'scrive', label: 'Scrive', secret: { apiToken: 'never-return-this-at-all' }, createdBy });
    return scrive;
  };
  it('reads no bindings, as 200 and an empty list, for a provider that holds none', async () => {
    const response = await app.request(`/tenants/${tenant}/connections/${await unbindable()}/bindings`, { headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });
  it('refuses a binding for a provider that holds none as a conflict with its own reason, before any write or audit', async () => {
    const id = await unbindable();
    const response = await write(input, path(id));
    expect(response.status).toBe(409);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(await response.json()).toMatchObject({ reason: NO_SCOPE_BINDINGS_REASON, detail: expect.stringContaining("'scrive'") });
    expect((await host.admin.auditLog(actor, { tenantId: tenant })).filter((r) => r.action === 'bindConnectionScope' && r.after?.connectionId === id)).toEqual([]);
  });
  it('preserves unavailable targets alongside held and missing permission results', async () => {
    const held = { ...input, tenantId: tenant, scopeId: scope, vertical: 'acme-crm', boundAt: '2026-10-15T12:00:00.000Z' };
    const missing = { ...held, scopeId: wrongVertical };
    const unavailable = { ...held, scopeId: preview };
    const read = vi.spyOn(host, 'connectionGrantsInScope').mockImplementation(async (_tenant, target) => {
      if (target === preview) throw new Error('scope not active (status: suspended)');
      return target === scope ? [{ connectionId: connection, permission: permissionKey.parse(input.permission) }] : [];
    });
    bindings.mockResolvedValueOnce([held, missing, unavailable]);
    try {
      const response = await app.request(`/tenants/${tenant}/connections/${connection}/bindings`, { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([
        { ...held, permissionHeld: true },
        { ...missing, permissionHeld: false },
        { ...unavailable, permissionInspectionError: 'scope not active (status: suspended)' },
      ]);
    } finally { read.mockRestore(); }
  });
});
