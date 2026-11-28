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
  return (tenant: string, secret = true) =>
    app.request(
      new Request(`http://vertical/internal/delivery-comparison?tenantId=${tenant}`, { headers: secret ? { [PLATFORM_SECRET_HEADER]: SECRET } : {} }),
      undefined,
      { PLATFORM_SECRET: SECRET, ...env },
    );
};

/** A broker namespace whose objects answer `answer`, recording the names asked for. */
const brokers = (answer: unknown) => {
  const named: string[] = [];
  return {
    named,
    ns: { idFromName: (n: string) => (named.push(n), n), get: () => ({ deliveryComparison: async () => answer }) },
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
});
