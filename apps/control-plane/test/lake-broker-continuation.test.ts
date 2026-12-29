import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, undrainedReadOf } from '@substrat-run/kernel';
import { kickPlatformDrain } from '../src/worker.js';
import { BROKER_LAKE_KICK } from '../src/delivery-broker-switch.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * G (#3473), A6 (#3472): where the broker owns a scope's lake and the drain is retired for it, a run the
 * broker did not ask for holds every event. So a broker's ask that fills a batch goes on as the broker's,
 * or the rest of the scope's events would wait for the broker's next ask.
 */
describe('a broker-owned lake with the drain retired, more events than one batch', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const kicks = (env as unknown as { PLATFORM_DRAIN_KICK: DurableObjectNamespace }).PLATFORM_DRAIN_KICK;
  const object = () => kicks.get(kicks.idFromName(kickCoalescerName(t, s)));
  const lake: string[] = [];

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    const slug = `lake-broker-${t.toLowerCase()}`;
    const vertical = `acme/${slug}`;
    await host.admin.createTenant(staff, { id: t, slug, name: 'Lake broker' });
    await host.admin.registerVertical(staff, { slug: vertical, name: 'Lake broker', source: 'cli', ownerTenant: t });
    // A version that hands everything to the broker, the sweeper's report included: the one the drain is retired for.
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: vertical, version: '1.0.0', manifestDigest: `m-${version}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `broker-${version.toLowerCase()}`, manifestJson: JSON.stringify({ platformBroker: true, platformBrokerSweepHandOff: true }),
    });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindScopeVersion(staff, t, s, version);
    await runInDurableObject(object(), (o) => {
      const self = o as unknown as { env: Record<string, unknown> & { SCOPE: DurableObjectNamespace; CONTROL_PLANE: DurableObjectNamespace } };
      const own = self.env;
      // Built in the object's own context, which is the only one its calls may use.
      const at = () => new CloudflareScopeHost({ scope: own.SCOPE as never, controlPlane: own.CONTROL_PLANE as never });
      self.env = {
        ...self.env,
        // The scope's deployment, answering the lake's two calls from the scope itself.
        DISPATCH: { get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
          const request = new Request(input as string, init);
          const url = new URL(request.url);
          if (url.pathname === '/internal/undrained-events') {
            const offset = Number(url.searchParams.get('offset') ?? 0);
            const read = await at().admin.readUndrainedEvents(staff, t, s, Number(url.searchParams.get('limit')), ...(offset > 0 ? [{ offset }] : []));
            return Response.json(undrainedReadOf(read));
          }
          if (url.pathname === '/internal/mark-drained') {
            const body = (await request.json()) as { eventIds: string[] };
            return Response.json({ drained: await at().admin.markEventsDrained(staff, t, s, body.eventIds) });
          }
          return new Response('not here', { status: 404 });
        } }) },
        PLATFORM_SECRET: 's',
        DELIVERY_BROKER_LAKE: t,
        DELIVERY_DRAIN_RETIRED: t,
        SUBSTRAT_OUTBOX_STREAM: { send: async (rows: { id: string }[]) => void lake.push(...rows.map((r) => r.id)) },
      };
    });
  });

  it('ships every event from the broker’s one ask', async () => {
    const ids = Array.from({ length: 450 }, () => ulid());
    await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), async (_o, state) => {
      state.storage.sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload)
         SELECT value, 'test.happened', 1, '2026-12-10T10:00:00.000Z', ?, ?, ?, 'thing', 'x1', 'none', '{}' FROM json_each(?)`,
        t, s, JSON.stringify(ulid()), JSON.stringify(ids),
      );
    });
    expect(await kickPlatformDrain({ PLATFORM_DRAIN_KICK: kicks }, { tenantId: t, scopeId: s }, ['events', BROKER_LAKE_KICK])).not.toBe('lost');
    // Each run at once rather than at its window's end, until the object has nothing left to do.
    await vi.waitFor(
      async () => {
        const state = await runInDurableObject(object(), async (_o, { storage }) => {
          const held = await storage.get<{ dirty: boolean }>('state');
          if (held) await storage.put('state', { ...held, lastStartedAt: 0 });
          return held;
        });
        if (state) await runDurableObjectAlarm(object());
        expect(state).toBeUndefined();
      },
      { timeout: 10_000, interval: 20 },
    );
    expect(lake).toEqual(ids);
  });
});
