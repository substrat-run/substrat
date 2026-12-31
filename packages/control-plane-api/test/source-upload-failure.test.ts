import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { connectionId, platformActorId, principalId, tenantId, type ConnectionId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, UNSAFE_devPlatformActorAuth, createControlPlaneApi, readSourceUploadFailure, recordSourceUploadFailure, tenantTokenAuth } from '../src/index.js';

/**
 * #4315: a failed upload call leaves a trace a later success does not clear: the step, the HTTP status and
 * the time, in the connection's own connector state (no table, no migration), readable by staff only.
 */
describe('the last upload failure of a connection', () => {
  const actor = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: actor, 'content-type': 'application/json' };
  let dir: string, host: SqliteScopeHost, connection: ConnectionId;
  let app: ReturnType<typeof createControlPlaneApi>;
  const read = (auth: Record<string, string> = headers) => app.request(`/tenants/${tenant}/connections/${connection}/source-upload-failure`, { headers: auth });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'upload-failure-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    await host.admin.createTenant(actor, { id: tenant, slug: 'acme', name: 'Acme' });
    connection = connectionId.parse(ulid());
    await host.admin.createConnection(actor, { id: connection, scopes: [], tenantId: tenant, vertical: 'files', provider: 'planima', label: 'Files', secret: { apiToken: 'never-return-this' }, createdBy: principalId.parse(ulid()) });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth('tenant-secret', actor), tenantTokenSecret: 'tenant-secret' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the step, the status and the time of a failure, a later success does not clear it, and staff alone read it', async () => {
    expect(await (await read()).json()).toEqual({ failure: null });
    const at = { id: connection, tenantId: tenant };
    await recordSourceUploadFailure(host.admin, at, { ok: false, error: 'upload status: the storage refused the credential (HTTP 403)', step: 'status', status: 403 }, '2026-12-27T10:00:00.000Z');
    await recordSourceUploadFailure(host.admin, at, { ok: true }, '2026-12-27T10:00:05.000Z');
    const answer = await read();
    expect(await answer.json()).toEqual({ failure: { step: 'status', status: 403, at: '2026-12-27T10:00:00.000Z' } });
    // The health line is the class text; the trace is three fields and no free text.
    expect(JSON.stringify(await readSourceUploadFailure(host.admin, at))).not.toMatch(/credential|https?:/i);
    await recordSourceUploadFailure(host.admin, at, { ok: false, error: 'upload start: the storage did not answer in time', step: 'start' }, '2026-12-27T10:01:00.000Z');
    expect(await (await read()).json()).toEqual({ failure: { step: 'start', at: '2026-12-27T10:01:00.000Z' } });
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers, body: JSON.stringify({ tenantId: tenant }) });
    const token = ((await minted.json()) as { token: string }).token;
    expect((await read({ [SERVICE_TOKEN_HEADER]: token })).status).toBe(403);
  });
});
