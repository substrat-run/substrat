import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { createUlid, ulid, undrainedReadOf } from '@substrat-run/kernel';
import { kickPlatformDrain } from '../src/worker.js';
import { BROKER_LAKE_KICK, BROKER_LIVE_HOLD_MS } from '../src/delivery-broker-switch.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * G (#3473), A6 (#3472): where the broker owns a scope's lake and the drain is retired for it, a run the
 * broker did not ask for holds every young event. So a broker's ask that fills a batch goes on as the broker's,
 * or the rest of the scope's events would wait for the broker's next ask; and an event past the hold, which no
 * broker may have been told of, is asked for as the broker by any kick.
 */
describe('a broker-owned lake with the drain retired', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const kicks = (env as unknown as { PLATFORM_DRAIN_KICK: DurableObjectNamespace }).PLATFORM_DRAIN_KICK;
  const object = () => kicks.get(kicks.idFromName(kickCoalescerName(t, s)));
  const lake: string[] = [];
  const slug = `lake-broker-${t.toLowerCase()}`;
  const vertical = `acme/${slug}`;

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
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
        WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
        DELIVERY_BROKER_LAKE: t,
        DELIVERY_DRAIN_RETIRED: t,
        SUBSTRAT_OUTBOX_STREAM: { send: async (rows: { id: string }[]) => void lake.push(...rows.map((r) => r.id)) },
      };
    });
  });

  /** Writes `count` events of the instant `at`, each id carrying that instant as the spine's do, for the drain reads by id. */
  const write = async (count: number, at: number): Promise<string[]> => {
    const mint = createUlid();
    const ids = Array.from({ length: count }, () => mint(at));
    await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), async (_o, state) => {
      state.storage.sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload)
         SELECT value, 'test.happened', 1, ?, ?, ?, ?, 'thing', 'x1', 'none', '{}' FROM json_each(?)`,
        new Date(at).toISOString(), t, s, JSON.stringify(ulid()), JSON.stringify(ids),
      );
    });
    return ids;
  };
  /** Kick the object, then run it at once rather than at each window's end, until it has nothing left to do. */
  const runToEnd = async (wants: Parameters<typeof kickPlatformDrain>[2]) => {
    expect(await kickPlatformDrain({ PLATFORM_DRAIN_KICK: kicks }, { tenantId: t, scopeId: s }, wants)).not.toBe('lost');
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
  };
  const shipped = (ids: string[]) => lake.filter((id) => ids.includes(id));

  it('ships every event from the broker’s one ask', async () => {
    // Young, so a run that is not the broker's leaves them.
    const ids = await write(450, Date.now());
    await runToEnd(['events', BROKER_LAKE_KICK]);
    expect(shipped(ids)).toEqual(ids);
  });

  /** The pairs and counts the retired runs since `spy` wrote. */
  const linesOf = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.filter(([name]) => name === 'delivery-drain-retired-lake').map(([, line]) => line);
  const pair = { tenantId: t, app: vertical, scopeId: s };
  const longAgo = () => Date.now() - 2 * BROKER_LIVE_HOLD_MS;

  // What the scope holds is the same whether its broker was never told of an event or gave up on it (a dead letter).
  it('ships old events no broker asks for after one kick of the pass, past one batch, and names the pair on its line', async () => {
    const lines = vi.spyOn(console, 'log');
    const old = await write(250, longAgo());
    await runToEnd(['events']);
    expect(shipped(old)).toEqual(old);
    expect(linesOf(lines)).toEqual([{ ...pair, heldEvents: 200, overdueEvents: 200 }]);
    lines.mockRestore();
  });

  it('leaves a young event to the broker', async () => {
    const lines = vi.spyOn(console, 'log');
    const young = await write(1, Date.now());
    await runToEnd(['events']);
    expect(shipped(young)).toEqual([]);
    expect(linesOf(lines)).toEqual([{ ...pair, heldEvents: 1, overdueEvents: 0 }]);
    lines.mockRestore();
    await runToEnd(['events', BROKER_LAKE_KICK]);
    expect(shipped(young)).toEqual(young);
  });

  it('ships again what a staff redrain reopened', async () => {
    const old = await write(3, longAgo());
    await runToEnd(['events']);
    expect(shipped(old)).toEqual(old);
    // Strictly before, and never in the future: so a moment after the last stamp.
    await new Promise((done) => setTimeout(done, 5));
    expect(await host.admin.redrainEvents(staff, t, s, { drainedBefore: new Date().toISOString() })).toBeGreaterThanOrEqual(old.length);
    await runToEnd(['events']);
    expect(shipped(old)).toEqual([...old, ...old]);
  });
});
