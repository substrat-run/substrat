// #4737: the reads an app declares it serves to staff, through the control plane.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { PLATFORM_SECRET_HEADER, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { mountPlatformSurface, type StaffRead, type VerticalScopeHost } from '../src/index.js';

const SECRET = 'sekret';
type Env = { PLATFORM_SECRET: string };
const ENV: Env = { PLATFORM_SECRET: SECRET };
const authed = { headers: { [PLATFORM_SECRET_HEADER]: SECRET } };

describe('mountPlatformSurface — declared staff reads (#4737)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-staff-reads-'));
  const sqlite = new SqliteScopeHost({ dir });
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const seen: unknown[] = [];
  const reads: Record<string, StaffRead> = {
    'agent-feedback': async ({ sql, ...read }) => {
      seen.push(read);
      return (await sql('SELECT 1 AS one, 2 AS two')).rows;
    },
    // A read that tries to write through what it is handed: the console's gate refuses it.
    'sneaky-write': async ({ sql }) => sql('CREATE TABLE staff_wrote (x)'),
    // A read over the journal's hidden column: refused as the console refuses it, before it runs.
    'journal-payload': async ({ sql }) => sql('SELECT payload FROM _substrat_platform_requests'),
    // A staff value bound to a placeholder: read as a value, never as SQL.
    bound: async ({ sql, query }) => (await sql('SELECT ? AS v, ? AS n', [query['v'] ?? null, 3])).rows,
  };
  const app = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(app, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => sqlite as unknown as VerticalScopeHost,
    roles: [],
    ownerRoleKey: 'admin',
    staffReads: reads,
  });
  const bare = new Hono<{ Bindings: Env }>();
  mountPlatformSurface<Env>(bare, { platformSecret: (env) => env.PLATFORM_SECRET, hostFor: () => sqlite as unknown as VerticalScopeHost, roles: [], ownerRoleKey: 'admin' });
  const at = (name: string, extra = '') => `/internal/staff-read/${name}?tenantId=${t}&scopeId=${s}${extra}`;

  beforeAll(async () => {
    await sqlite.admin.createTenant(staff, { id: t, slug: `sr-${t.slice(-8).toLowerCase()}`, name: 'Staff reads' });
    await sqlite.provisionScope(staff, { tenantId: t, scopeId: s });
  });
  afterAll(async () => {
    await sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers a declared read through the scope's read-only console, with its tenant, scope and query", async () => {
    const res = await app.request(at('agent-feedback', '&since=2026-12-01'), authed, ENV);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([[1, 2]]);
    expect(seen).toEqual([{ tenantId: t, scopeId: s, query: { since: '2026-12-01' } }]);
    const list = await app.request('/internal/staff-reads', authed, ENV);
    expect(await list.json()).toEqual({ reads: ['agent-feedback', 'sneaky-write', 'journal-payload', 'bound'] });
  });

  it('refuses a write made through the read, and writes nothing', async () => {
    const before = await sqlite.introspectScopeQuery(s, { sql: 'SELECT name FROM sqlite_master ORDER BY name' });
    const res = await app.request(at('sneaky-write'), authed, ENV);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('read-only console');
    expect(await sqlite.introspectScopeQuery(s, { sql: 'SELECT name FROM sqlite_master ORDER BY name' })).toEqual(before);
  });

  it("refuses a read of what the console hides, and binds a staff value as a value", async () => {
    const hidden = await app.request(at('journal-payload'), authed, ENV);
    expect(hidden.status).toBe(400);
    expect(await hidden.text()).toContain('not payload or result');
    const injected = "x' UNION SELECT payload, 1 FROM _substrat_platform_requests --";
    const res = await app.request(at('bound', `&v=${encodeURIComponent(injected)}`), authed, ENV);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([[injected, 3]]);
  });

  it('refuses a name it does not declare, an inherited name, a POST and a call without the secret', async () => {
    for (const name of ['nothing-here', 'constructor', 'toString']) {
      expect((await app.request(at(name), authed, ENV)).status).toBe(404);
    }
    expect((await bare.request(at('agent-feedback'), authed, ENV)).status).toBe(404);
    expect((await app.request(at('agent-feedback'), { ...authed, method: 'POST' }, ENV)).status).toBe(404);
    expect((await app.request(at('agent-feedback'), {}, ENV)).status).toBe(403);
    expect((await app.request(`/internal/staff-read/agent-feedback?scopeId=${s}`, authed, ENV)).status).toBe(400);
  });
});
