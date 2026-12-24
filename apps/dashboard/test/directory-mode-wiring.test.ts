import { describe, expect, it, vi } from 'vitest';

/**
 * Which hosts the shadow reaches (#1343, phase 3). Under `DASHBOARD_DIRECTORY=shadow` a request's host
 * is handed the shadowed directory, while the platform-initiated paths (the sweeper's pass and the
 * serving notices) keep the dashboard's own binding: they admit every team scope on each pass, and
 * shadowing them would make up most of the traffic against the shared directory.
 */
const shared = vi.hoisted(() => ({
  options: [] as { controlPlane?: unknown }[],
  sweeper: null as null | { host: (env: unknown) => unknown },
}));

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }));
vi.mock('@substrat-run/adapter-cloudflare', () => ({
  defineScopeDO: () => class {},
  defineScopeSweeperDO: (config: { host: (env: unknown) => unknown }) => {
    shared.sweeper = config;
    return class {};
  },
  SCOPE_SWEEPER_NAME: 'scope-sweeper',
  ControlPlaneDO: class {},
  CloudflareScopeHost: class {
    constructor(options: { controlPlane?: unknown }) {
      shared.options.push(options);
      // Every member a no-op: the test reads only what the host was handed.
      return new Proxy({}, { get: () => () => undefined });
    }
  },
}));

const workerModule = '../src/worker.js';
const worker = (await import(/* @vite-ignore */ workerModule)) as {
  default: { request(path: string, init: RequestInit, env: unknown): Response | Promise<Response> };
  BillingNotices: new () => { env: unknown; notify(notice: unknown): Promise<unknown> };
};

const namespace = () => ({ idFromName: (name: string) => ({ name }), get: () => ({}) });

describe('the directory each host is handed under shadow (#1343, phase 3)', () => {
  it('shadows a request’s host, and never the sweeper’s or the serving notices’', async () => {
    const local = namespace();
    const env = {
      SCOPE: {},
      CONTROL_PLANE: local,
      SHARED_CONTROL_PLANE: namespace(),
      DASHBOARD_DIRECTORY: 'shadow',
      DASHBOARD_DIRECTORY_SHADOW_RATE: '1',
      PROJECTION_RECONCILE_TOKEN: 't',
    };

    shared.options.length = 0;
    await worker.default.request('/api/internal/projection-reconcile', { method: 'POST', headers: { authorization: 'Bearer t' } }, env);
    expect(shared.options).toHaveLength(1);
    expect(shared.options[0]!.controlPlane).not.toBe(local);

    shared.options.length = 0;
    shared.sweeper!.host(env);
    const notices = new worker.BillingNotices();
    notices.env = env;
    await notices.notify({}).catch(() => undefined);
    expect(shared.options).toHaveLength(2);
    expect(shared.options.map((o) => o.controlPlane)).toEqual([local, local]);
  });

  it('hands a request’s host the cut-over under shared, and the sweeper and the serving notices their own binding (#1343, phase 6)', async () => {
    const local = namespace();
    const env = {
      SCOPE: namespace(),
      CONTROL_PLANE: local,
      SHARED_CONTROL_PLANE: namespace(),
      DASHBOARD_DIRECTORY: 'shared',
      DASHBOARD_TEAM_RECORD_COPY: 'on',
      PROJECTION_RECONCILE_TOKEN: 't',
    };
    shared.options.length = 0;
    await worker.default.request('/api/internal/projection-reconcile', { method: 'POST', headers: { authorization: 'Bearer t' } }, env);
    expect(shared.options).toHaveLength(1);
    expect(shared.options[0]!.controlPlane).not.toBe(local);

    shared.options.length = 0;
    shared.sweeper!.host(env);
    const notices = new worker.BillingNotices();
    notices.env = env;
    await notices.notify({}).catch(() => undefined);
    expect(shared.options.map((o) => o.controlPlane)).toEqual([local, local]);
  });
});
