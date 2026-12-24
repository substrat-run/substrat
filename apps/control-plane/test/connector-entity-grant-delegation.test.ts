import { describe, expect, it } from 'vitest';
import { connectionId, permissionKey, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { VerticalClient } from '@substrat-run/control-plane-api';
import { connectorGrantThrough } from '../src/worker.js';

/**
 * #4857: a connection grant on one entity, delivered to the deployment serving the scope. It rides a
 * route of its own: a deployment built before it would read an entity on `/internal/connector-grant`
 * as absent and seat the key on the whole scope, so it answers 404 instead, which is refused here.
 */
describe('connectorGrantThrough (#4857)', () => {
  const a = {
    connectionId: connectionId.parse(ulid()),
    tenantId: tenantId.parse(ulid()),
    scopeId: scopeId.parse(ulid()),
    vertical: 'acme-drive',
    permission: permissionKey.parse('drive:land-source'),
  };
  const folder = { entityType: 'folder', entityId: 'inbox' };
  const recording = (status: number) => {
    const calls: { path: string; body: unknown }[] = [];
    const client = new VerticalClient({
      fetch: (async (url: unknown, init?: RequestInit) => {
        calls.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify(status === 200 ? { granted: a.permission } : { error: 'not found' }), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      }) as unknown as typeof fetch,
      platformSecret: 'secret',
    });
    return { client, calls };
  };

  it('sends a narrowed grant only to its own route, and a scope-wide one to the old route without an entity', async () => {
    const narrowed = recording(200);
    await connectorGrantThrough(narrowed.client, { ...a, entity: folder });
    const wide = recording(200);
    await connectorGrantThrough(wide.client, a);
    expect([...narrowed.calls, ...wide.calls]).toEqual([
      { path: '/internal/connector-entity-grant', body: { connectionId: a.connectionId, scopeId: a.scopeId, permission: a.permission, tenantId: a.tenantId, entity: folder } },
      { path: '/internal/connector-grant', body: { connectionId: a.connectionId, scopeId: a.scopeId, permission: a.permission, tenantId: a.tenantId } },
    ]);
  });

  it("refuses a narrowed grant to a deployment built before the route, having asked nothing else of it", async () => {
    const old = recording(404);
    await expect(connectorGrantThrough(old.client, { ...a, entity: folder })).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/redeployed/),
    });
    expect(old.calls.map((c) => c.path)).toEqual(['/internal/connector-entity-grant']);
  });
});
