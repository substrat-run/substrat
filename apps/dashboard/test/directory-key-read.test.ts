import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { connectionId, platformActorId, tenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type SecretBox } from '@substrat-run/kernel';
import { directoryFor } from '../src/directory-shadow.js';

/**
 * `secretBox` in `GET /api/internal/directory-inventory` (K-74): whether the dashboard holds the key its
 * directory's secrets were sealed under. Driven through the WORKER over a SQLite host.
 */
const shared = vi.hoisted(() => ({ host: null as unknown }));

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
const first = webCryptoSecretBox('k1', new Uint8Array(32).fill(1));
const other = webCryptoSecretBox('k2', new Uint8Array(32).fill(2));
const TOKEN = 'inventory-credential';

let dir: string;
let open: SqliteScopeHost | undefined;

/** The one directory, served by a host holding `secretBox`. */
async function hostWith(secretBox?: SecretBox): Promise<SqliteScopeHost> {
  await open?.close();
  open = new SqliteScopeHost({ dir, ...(secretBox ? { secretBox } : {}) });
  shared.host = open;
  return open;
}

/** A team that is not active, so the identity half asks nobody, with one secret sealed under `first`. */
async function sealOne(): Promise<void> {
  const { admin } = await hostWith(first);
  const id = tenantId.parse(ulid());
  await admin.createTenant(staff, { id, slug: 'acme', name: 'Acme' });
  await admin.createConnection(staff, {
    id: connectionId.parse(ulid()), tenantId: id, vertical: 'dashboard', provider: 'acme', label: 'acme', scopes: [], secret: { accessToken: 'a' },
  });
  await admin.setTenantStatus(staff, id, 'deleting');
}

const read = async (query = '', authorization = `Bearer ${TOKEN}`) =>
  app.request(`/api/internal/directory-inventory${query}`, { headers: { authorization } }, {
    SCOPE: {},
    CONTROL_PLANE: { idFromName: (n: string) => n, get: () => ({ directoryInventory: async () => ({}) }) },
    DIRECTORY_INVENTORY_TOKEN: TOKEN,
  });
const secretBoxOf = async (query = '') => ((await (await read(query)).json()) as { secretBox?: unknown }).secretBox;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-directory-key-'));
});

afterEach(async () => {
  await open?.close();
  open = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe('the dashboard’s key, in the directory inventory (K-74)', () => {
  it.each([
    ['no key', undefined, { keyHeld: false, wouldSeal: false }],
    ['the key its secrets were sealed under', first, { keyHeld: true, wouldSeal: true }],
    ['another key', other, { keyHeld: true, wouldSeal: false }],
  ])('%s', async (_name, box, answer) => {
    await sealOne();
    await hostWith(box);
    expect(await secretBoxOf()).toEqual(answer);
  });

  it('a directory that holds no secret yet takes any key, and the read seeds nothing', async () => {
    await hostWith(first);
    expect(await secretBoxOf()).toEqual({ keyHeld: true, wouldSeal: true });
    await hostWith(other);
    expect(await secretBoxOf()).toEqual({ keyHeld: true, wouldSeal: true });
  });

  it('is on the first page only, and nowhere without the credential', async () => {
    const { admin } = await hostWith(first);
    expect(await secretBoxOf(`?cursor=${ulid()}`)).toBeUndefined();
    expect((await read('', 'Bearer wrong')).status).toBe(404);
    expect(await admin.accessLog(staff, { method: 'secretBoxCanaryPreflight' })).toEqual([]);
  });

  it.each([
    ['shadow', { DASHBOARD_DIRECTORY_SHADOW_RATE: '1' }],
    ['shared', { DASHBOARD_TEAM_RECORD_COPY: 'on' }],
  ])('with the directory in %s mode, the dashboard’s own directory answers for its key', async (mode, env) => {
    const directory = (name: string) => {
      const stub = { readSecretBoxCanary: async () => `${name} canary`, oldestWrappedSecret: async () => `${name} oldest` };
      return { idFromName: (n: string) => n, get: () => stub } as unknown as DurableObjectNamespace;
    };
    const ns = directoryFor({ ...env, DASHBOARD_DIRECTORY: mode, CONTROL_PLANE: directory('own'), SHARED_CONTROL_PLANE: directory('shared'), SCOPE: directory('scope') } as never);
    const stub = ns.get(ns.idFromName('control-plane')) as unknown as Record<string, () => Promise<unknown>>;
    expect(await stub.readSecretBoxCanary!()).toBe('own canary');
    expect(await stub.oldestWrappedSecret!()).toBe('own oldest');
  });
});
