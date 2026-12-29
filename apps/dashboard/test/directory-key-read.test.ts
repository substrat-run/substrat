import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { connectionId, platformActorId, tenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type SecretBox } from '@substrat-run/kernel';

/**
 * `BillingNotices.holdsDirectoryKey` (K-74): what the control plane is told when staff ask whether the
 * dashboard holds the key its directory's secrets were sealed under. Over a SQLite host.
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
const { BillingNotices } = (await import(/* @vite-ignore */ workerModule)) as {
  BillingNotices: new () => { env: unknown; holdsDirectoryKey(actor: string): Promise<unknown> };
};

const staff = platformActorId.parse(ulid());
const first = webCryptoSecretBox('k1', new Uint8Array(32).fill(1));
const other = webCryptoSecretBox('k2', new Uint8Array(32).fill(2));

let dir: string;
let open: SqliteScopeHost | undefined;

/** The one directory, served by a host holding `secretBox`. */
async function hostWith(secretBox?: SecretBox): Promise<SqliteScopeHost> {
  await open?.close();
  open = new SqliteScopeHost({ dir, ...(secretBox ? { secretBox } : {}) });
  shared.host = open;
  return open;
}

/** One secret in the directory, sealed under `first`. */
async function sealOne(): Promise<void> {
  const { admin } = await hostWith(first);
  const id = tenantId.parse(ulid());
  await admin.createTenant(staff, { id, slug: 'acme', name: 'Acme' });
  await admin.createConnection(staff, {
    id: connectionId.parse(ulid()), tenantId: id, vertical: 'dashboard', provider: 'acme', label: 'acme', scopes: [], secret: { accessToken: 'a' },
  });
}

const ask = (env: Record<string, unknown> = {}, actor: string = staff) => {
  const entrypoint = new BillingNotices();
  entrypoint.env = { SCOPE: {}, CONTROL_PLANE: {}, ...env };
  return entrypoint.holdsDirectoryKey(actor);
};
const receipts = () => open!.admin.accessLog(staff, { method: 'secretBoxCanaryPreflight' });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-directory-key-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await open?.close();
  open = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe('whether the dashboard holds its directory’s key (K-74)', () => {
  it.each([
    ['no key', undefined, 'no'],
    ['the key its secrets were sealed under', first, 'yes'],
    ['another key', other, 'no'],
  ])('%s', async (_name, box, answer) => {
    await sealOne();
    await hostWith(box);
    expect(await ask()).toBe(answer);
    expect(await receipts()).toMatchObject([{ actor: staff }]);
  });

  it('a directory that holds no secret yet takes any key, and the read seeds nothing', async () => {
    await hostWith(first);
    expect(await ask()).toBe('yes');
    await hostWith(other);
    expect(await ask()).toBe('yes');
  });

  it.each([
    ['the shared directory decides', { DASHBOARD_DIRECTORY: 'shared' }, staff],
    ['the key is not one', { SECRET_BOX_KEY: 'too-short' }, staff],
    ['nobody is named', {}, 'not-an-actor'],
  ])('cannot say, never no, when %s', async (_name, env, actor) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await sealOne();
    await hostWith(other);
    expect(await ask(env, actor)).toBe('cannot-say');
    expect(await receipts()).toEqual([]);
  });
});
