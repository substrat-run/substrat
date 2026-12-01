/**
 * A5 (#3471): `/internal/delivery-comparison`, the door the control plane's staff read reaches a
 * tenant's shadow comparison through: the broker this deployment binds as `SUBSTRAT_DELIVERY_BROKER`,
 * named for (tenant, app), behind the platform gate every `/internal` verb shares.
 */
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { mountPlatformSurface, type VerticalScopeHost } from '../src/index.js';

const SECRET = 'sekret';
type Env = Record<string, unknown>;

const mounted = (env: Env) => {
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (e) => e.PLATFORM_SECRET as string,
    hostFor: () => ({}) as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
  });
  return (tenant: string, secret = true, query = '') =>
    app.request(
      new Request(`http://vertical/internal/delivery-comparison?tenantId=${tenant}${query}`, {
        headers: secret ? { [PLATFORM_SECRET_HEADER]: SECRET } : {},
      }),
      undefined,
      { PLATFORM_SECRET: SECRET, ...env },
    );
};

/** A broker namespace whose objects answer `answer` (or what it makes of the options), recording the names and options asked for. */
const brokers = (answer: unknown) => {
  const named: string[] = [];
  const asked: unknown[] = [];
  return {
    named,
    asked,
    ns: {
      idFromName: (n: string) => (named.push(n), n),
      get: () => ({
        deliveryComparison: async (o: unknown) => (asked.push(o), typeof answer === 'function' ? (answer as (o: unknown) => unknown)(o) : answer),
      }),
    },
  };
};

describe('/internal/delivery-comparison (A5, #3471)', () => {
  it("answers the (tenant, app) broker's comparison, behind the platform gate", async () => {
    const t = ulid();
    const b = brokers({ tenantId: t, app: 'todo', scopes: 1 });
    const get = mounted({ SUBSTRAT_DELIVERY_BROKER: b.ns, SUBSTRAT_VERTICAL: 'todo' });
    expect((await get(t, false)).status).toBe(403);
    const res = await get(t);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ tenantId: t, app: 'todo', scopes: 1 });
    expect(b.named).toEqual([`${t}/todo`]);
  });

  it('says 404 with no broker bound, and 501 for a broker that records nothing', async () => {
    expect((await mounted({})(ulid())).status).toBe(404);
    expect((await mounted({ SUBSTRAT_DELIVERY_BROKER: brokers(null).ns })(ulid())).status).toBe(501);
  });

  describe('narrowed to one scope and a batch window (#3684)', () => {
    const scope = ulid();
    const since = '2026-12-01T09:00:00.000Z';

    it('hands the broker the scope and the bound as an instant, and passes on an answer that names both', async () => {
      const t = ulid();
      const b = brokers((o: { scopeId?: string; since?: string }) => ({ tenantId: t, app: 'todo', filter: { scopeId: o.scopeId, since: o.since } }));
      const res = await mounted({ SUBSTRAT_DELIVERY_BROKER: b.ns, SUBSTRAT_VERTICAL: 'todo' })(t, true, `&scopeId=${scope}&since=2026-12-01T10:00:00%2B01:00`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ tenantId: t, app: 'todo', filter: { scopeId: scope, since } });
      expect(b.asked).toEqual([{ scopeId: scope, since }]);
    });

    it('refuses, 501, a broker that answers without the filters it was asked for, whole or in part', async () => {
      const t = ulid();
      // A broker from before #3684: it ignores the options and compares everything.
      const old = mounted({ SUBSTRAT_DELIVERY_BROKER: brokers({ tenantId: t, app: 'todo', scopes: 3 }).ns, SUBSTRAT_VERTICAL: 'todo' });
      for (const q of [`&scopeId=${scope}`, `&since=${since}`]) {
        const res = await old(t, true, q);
        expect(res.status).toBe(501);
        expect(await res.text()).toContain('#3684');
      }
      const half = mounted({ SUBSTRAT_DELIVERY_BROKER: brokers({ tenantId: t, filter: { scopeId: scope } }).ns });
      expect((await half(t, true, `&scopeId=${scope}&since=${since}`)).status).toBe(501);
      // Asked for nothing, the same broker's answer passes as before.
      expect((await old(t)).status).toBe(200);
    });

    it('refuses, 400, a bound that is no instant and a cursor beside a scope, asking no broker', async () => {
      const b = brokers({});
      const get = mounted({ SUBSTRAT_DELIVERY_BROKER: b.ns });
      for (const q of ['&since=2026-12-01', '&since=yesterday', `&scopeId=${scope}&cursor=${scope}`]) {
        expect((await get(ulid(), true, q)).status).toBe(400);
      }
      expect(b.asked).toEqual([]);
    });
  });
});
