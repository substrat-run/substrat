/**
 * A registration that declares `sweepNeverWaitedOut` reaches the sweep the worker runs: its failing
 * sweep records no wait, while another provider's does.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { connectionId, permissionKey, platformActorId, scopeId, tenantId, type ConnectionId } from '@substrat-run/contracts';
import { readSweepMarker, ulid, webCryptoSecretBox, type ScopeHost } from '@substrat-run/kernel';
import { connectionInspectorsFor, connectorSweepNeverWaitedOutFor } from '../src/connectors.js';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

describe("the connector pass's back-off", () => {
  it('records no wait for Fortnox and Planima, which declare it, and one for a provider that does not', async () => {
    expect([...connectorSweepNeverWaitedOutFor()].sort()).toEqual(['fortnox', 'planima']);

    await warmControlPlane(env.CONTROL_PLANE);
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      secretBox: webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0))),
    });
    await host.admin.createTenant(staff, { id: t, slug: `waits-${t.toLowerCase()}`, name: 'Waits' });
    await host.admin.registerVertical(staff, { slug: 'waits', name: 'Waits', source: 'cli' });
    // Each bound to one scope, so its sweep has something to poll.
    const bound = [
      ['fortnox', 'ledger/record-period', 'ledger:record', {}],
      ['planima', 'maintenance/record-plan', 'plan:record', { organizationId: null, currency: 'SEK', window: null, horizonYears: 50 }],
      ['woocommerce', 'shop/record-commerce', 'commerce:record', {}],
    ] as const;
    const stored: { id: ConnectionId; provider: string }[] = [];
    for (const [provider, operation, permission, more] of bound) {
      const id = connectionId.parse(ulid());
      await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'waits', provider, label: provider, scopes: [], secret: { token: 'x' } });
      const row = (await host.admin.listConnections(staff, { tenantId: t, provider }))[0]!;
      // The door a binding is written through, with the grant it asks for answered here.
      const door = {
        admin: host.admin,
        connectionGrantsInScope: async () => [{ connectionId: id, permission: permissionKey.parse(permission) }],
      } as unknown as ScopeHost;
      await connectionInspectorsFor({})[provider]!.bindScope!(door, row, {
        tenantId: t, scopeId: scopeId.parse(ulid()), vertical: 'waits', operation, permission, ...more,
      });
      stored.push({ id, provider });
    }

    // Without the box no credential opens, so every sweep fails before a provider is asked.
    await worker.scheduled({} as ScheduledController, { ...env, SECRET_BOX_KEY: undefined } as never);

    const failing = await Promise.all(stored.map(async (c) => [c.provider, (await readSweepMarker(host, { id: c.id, tenantId: t })).marker?.failing?.count]));
    expect(Object.fromEntries(failing)).toEqual({ fortnox: undefined, planima: undefined, woocommerce: 1 });
    // All three did run and fail: what differs is only what was recorded about the next.
    const rows = await host.admin.listSweepRuns(staff, { kind: 'connector', tenantId: t, outcome: 'failed' });
    expect(rows.map((r) => r.connectionId).sort()).toEqual(stored.map((c) => c.id).sort());
  });
});
