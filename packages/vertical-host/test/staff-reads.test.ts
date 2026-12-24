// #4737: the reads an app declares it serves to staff, through the control plane.
import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts';
import { mountPlatformSurface, type StaffRead, type VerticalScopeHost } from '../src/index.js';

const SECRET = 'sekret';
const TENANT = '01JZ0000000000000000TEN001';
const SCOPE = '01JZ0000000000000000SCP001';
type Env = { PLATFORM_SECRET: string };
const ENV: Env = { PLATFORM_SECRET: SECRET };

function appWith(staffReads?: Record<string, StaffRead<Env>>) {
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => ({}) as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
    ...(staffReads ? { staffReads } : {}),
  });
  return app;
}

const at = (name: string, extra = '') => `/internal/staff-read/${name}?tenantId=${TENANT}&scopeId=${SCOPE}${extra}`;
const authed = { headers: { [PLATFORM_SECRET_HEADER]: SECRET } };

describe('mountPlatformSurface — declared staff reads (#4737)', () => {
  const seen: unknown[] = [];
  const reads: Record<string, StaffRead<Env>> = {
    'agent-feedback': async (env, read) => {
      seen.push({ secret: env.PLATFORM_SECRET === SECRET, ...read });
      return [{ id: 1 }, { id: 2 }];
    },
  };

  it('answers a declared read with its tenant, scope and query, and lists what it declares', async () => {
    const app = appWith(reads);
    const res = await app.request(at('agent-feedback', '&since=2026-12-01'), authed, ENV);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: 1 }, { id: 2 }]);
    expect(seen).toEqual([{ secret: true, tenantId: TENANT, scopeId: SCOPE, query: { since: '2026-12-01' } }]);
    const list = await app.request('/internal/staff-reads', authed, ENV);
    expect(await list.json()).toEqual({ reads: ['agent-feedback'] });
  });

  it('refuses a name it does not declare, an inherited name, a POST and a call without the secret', async () => {
    const app = appWith(reads);
    for (const name of ['nothing-here', 'constructor', 'toString']) {
      expect((await app.request(at(name), authed, ENV)).status).toBe(404);
    }
    expect((await appWith().request(at('agent-feedback'), authed, ENV)).status).toBe(404);
    expect((await app.request(at('agent-feedback'), { ...authed, method: 'POST' }, ENV)).status).toBe(404);
    expect((await app.request(at('agent-feedback'), {}, ENV)).status).toBe(403);
    expect((await app.request(`/internal/staff-read/agent-feedback?scopeId=${SCOPE}`, authed, ENV)).status).toBe(400);
  });
});
