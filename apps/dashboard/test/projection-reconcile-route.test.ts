import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, principalId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MODULES, provisionDashboard } from '../src/index.js';

/**
 * `POST /api/internal/projection-reconcile` (#1343, phase 1): the staff walk that re-projects
 * each active team's permissions into its dashboard scope. Driven through the WORKER over a
 * SQLite host, with the Cloudflare host's `reconcileTenantProjection` (which the SQLite host
 * has no counterpart of) recorded instead of run.
 */
const shared = vi.hoisted(() => ({
  host: null as unknown,
  reconcile: null as unknown as (tenantId: string) => Promise<void>,
}));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: () => class {},
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor() {
      return new Proxy(shared.host as object, {
        get(t, key) {
          if (key === 'registerModule') return () => undefined;
          if (key === 'reconcileTenantProjection') return (id: string) => shared.reconcile(id);
          const v = Reflect.get(t, key) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    }
  },
}));

const workerModule = '../src/worker.js';
const { default: app } = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
};

const staff = platformActorId.parse(ulid());
const TOKEN = 'reconcile-credential';

let dir: string;
let host: SqliteScopeHost;
let reconciled: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-projection-reconcile-'));
  host = new SqliteScopeHost({ dir });
  for (const m of MODULES) host.registerModule(m);
  shared.host = host;
  reconciled = [];
  shared.reconcile = async (id) => void reconciled.push(id);
});

afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

async function team(): Promise<TenantId> {
  const id = tenantId.parse(ulid());
  await provisionDashboard(host, { tenantId: id, scopeId: scopeId.parse(ulid()), owner: principalId.parse(ulid()), slug: `t-${id.slice(-6).toLowerCase()}`, name: 'Team' });
  return id;
}

const reconcile = (env: Record<string, unknown>, query = '', authorization: string | null = `Bearer ${TOKEN}`) =>
  app.request(`/api/internal/projection-reconcile${query}`, { method: 'POST', headers: authorization ? { authorization } : {} }, { SCOPE: {}, CONTROL_PLANE: {}, ...env });

describe('POST /api/internal/projection-reconcile (#1343, phase 1)', () => {
  it('does not exist without its own credential: unset, missing, wrong, or the inventory’s', async () => {
    const on = { SCOPE_LOCAL_PERMISSIONS: '1' };
    for (const [env, auth] of [
      [on, `Bearer ${TOKEN}`],
      [{ ...on, PROJECTION_RECONCILE_TOKEN: TOKEN }, null],
      [{ ...on, PROJECTION_RECONCILE_TOKEN: TOKEN }, 'Bearer wrong'],
      [{ ...on, DIRECTORY_INVENTORY_TOKEN: TOKEN }, `Bearer ${TOKEN}`],
    ] as const) {
      expect((await reconcile(env, '', auth)).status).toBe(404);
    }
    expect(reconciled).toEqual([]);
  });

  it('with scope-local permissions off, says so and reaches no team rather than counting them converged', async () => {
    await team();
    const res = await reconcile({ PROJECTION_RECONCILE_TOKEN: TOKEN });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: false, reason: expect.stringContaining('still reads its stored copy') });
    expect(reconciled).toEqual([]);
  });

  it('re-projects each active team a page at a time, leaves inactive ones alone, and names a team that did not converge', async () => {
    const [a, b, gone] = [await team(), await team(), await team()];
    await host.admin.setTenantStatus(staff, gone, 'deleting');
    shared.reconcile = async (id) => {
      reconciled.push(id);
      if (id === b) throw new Error('projection reached 0 of 1 scopes');
    };
    const env = { PROJECTION_RECONCILE_TOKEN: TOKEN, SCOPE_LOCAL_PERMISSIONS: '1' };

    const all = (await (await reconcile(env, '?limit=50')).json()) as Record<string, unknown>;
    expect(all).toEqual({
      enabled: true,
      reconciled: 2,
      converged: 1,
      inactive: 1,
      failed: [{ teamId: b, detail: 'projection reached 0 of 1 scopes' }],
      nextCursor: null,
    });
    expect([...reconciled].sort()).toEqual([a, b].sort());

    // A full page hands back the cursor to resume from, and the next page starts after it.
    const ids = [a, b, gone].sort();
    const first = (await (await reconcile(env, '?limit=2')).json()) as { nextCursor: string | null };
    expect(first.nextCursor).toBe(ids[1]);
    const rest = (await (await reconcile(env, `?limit=2&cursor=${first.nextCursor}`)).json()) as { nextCursor: string | null; reconciled: number; inactive: number };
    expect(rest.nextCursor).toBeNull();
    expect(rest.reconciled + rest.inactive).toBe(1);
  });
});
