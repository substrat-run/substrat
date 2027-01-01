import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth,
} from '../src/index.js';
import { createCfObservabilityReader } from '../src/cf-observability.js';
import { LOGS_EMPTY_REASON_HEADER, LOGS_INCOMPLETE_HEADER, LOGS_UNPLACED_HEADER, type RecentLogEvent } from '../src/observability.js';

/**
 * The provider's logs, metrics and object namespaces are one account's. The routes that read them by
 * script name answer for this environment's own services: a script in one of its dispatch namespaces, or a
 * platform worker of its kind.
 */
const LIVE = 'apps';
const TEST = 'apps-test';
/** The trial environment's second namespace, as the outside connectors' is. */
const SECOND = 'outside-test';
/** What each dispatch namespace holds. `acme-todo` is in both. */
const SCRIPTS: Record<string, string[]> = { [LIVE]: ['acme-todo', 'acme-live'], [TEST]: ['acme-todo', 'acme-trial'], [SECOND]: ['outside-quiet', 'outside-ran'] };
/** What ran inside the window: `acme-removed` is in no namespace any more. */
const RAN = [
  { service: 'acme-todo', namespace: LIVE, requests: 5 },
  { service: 'acme-todo', namespace: TEST, requests: 7 },
  { service: 'acme-trial', namespace: TEST, requests: 2 },
  { service: 'acme-removed', namespace: LIVE, requests: 1 },
  { service: 'outside-ran', namespace: SECOND, requests: 3 },
  { service: 'substrat-router', namespace: null, requests: 9 },
  { service: 'substrat-router-test', namespace: null, requests: 4 },
  { service: 'substrat-outside-connector-egress-test', namespace: null, requests: 6 },
];
const line = (service: string | null, message: string, namespace?: string) =>
  ({ timestamp: 1, service, message, ...(namespace ? { namespace } : {}) }) as RecentLogEvent;
const LINES = [
  line('acme-todo', 'live line', LIVE),
  line('acme-todo', 'trial line', TEST),
  line('acme-todo', 'names no namespace'),
  line('acme-trial', 'of the trial app', TEST),
  line('outside-ran', 'outside', SECOND),
  line('substrat-router', 'router'),
  line('substrat-router-test', 'test router'),
  line('substrat-outside-connector-egress-test', 'outside egress'),
  line(null, 'names no service'),
  line(null, 'names our namespace alone', LIVE),
];

let dir: string;
let host: SqliteScopeHost;
const staff = platformActorId.parse(ulid());
const asStaff = { [DEV_ACTOR_HEADER]: staff };
const secret = 'environment-services-secret-0123456789abcdef';

const listScripts = vi.fn(async (namespace: string): Promise<readonly string[]> => SCRIPTS[namespace]!);
/** What the readers were asked for; a refused name reaches none of them. */
const read: string[] = [];

const planeOf = (dispatchNamespace: string) =>
  createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    authenticateTenantService: tenantTokenAuth(secret, staff),
    platformRuntime: { provider: 'cloudflare', accountId: 'acct', dispatchNamespace },
    listNamespaceScripts: () => listScripts(dispatchNamespace),
    ...(dispatchNamespace === TEST ? { furtherNamespaces: [{ name: SECOND, listScripts: () => listScripts(SECOND) }] } : {}),
    observability: {
      serviceMetrics: async () => RAN.map((r) => ({ ...r, errors: 0, subrequests: 0, cpuTimeP50: 0, cpuTimeP99: 0 })),
      serviceMetricsSeries: async ({ services }) =>
        RAN.filter((r) => !services || services.includes(r.service)).map((r) => ({ ...r, start: '', bucketMinutes: 60, errors: 0 })),
      recentLogs: async ({ services }) => {
        read.push('logs');
        return { events: LINES.filter((l) => !services || services.includes(l.service!)), incomplete: false };
      },
    },
    doNamespaces: {
      list: async () => {
        read.push('objects');
        return [...new Set(Object.values(SCRIPTS).flat())].map((script) => ({ id: `ns-${script}`, className: 'ScopeDO', script, name: null, useSqlite: true }));
      },
    },
  });
const ask = (path: string, namespace = LIVE) => planeOf(namespace).request(path, { headers: asStaff });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cp-env-services-'));
  host = new SqliteScopeHost({ dir });
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  read.length = 0;
  listScripts.mockClear();
});

describe.each([
  ['the log read', (name: string) => `/observability/logs?service=${name}`],
  ['the metrics series', (name: string) => `/observability/metrics-series?service=${name}`],
  ['the object namespaces', (name: string) => `/platform/do-namespaces?script=${name}`],
])('%s, by name', (_door, path) => {
  it.each([
    [LIVE, 'acme-todo'],
    [LIVE, 'acme-live'],
    [LIVE, 'substrat-router'],
    [TEST, 'acme-trial'],
    [TEST, 'substrat-router-test'],
    [TEST, 'substrat-outside-connector-egress-test'],
    [TEST, 'outside-quiet'],
    [TEST, 'outside-ran'],
  ])('in %s answers for its own %s', async (namespace, name) => {
    expect((await ask(path(name), namespace)).status).toBe(200);
  });

  it.each([
    [LIVE, 'acme-trial'],
    [LIVE, 'substrat-router-test'],
    [LIVE, 'substrat-outside-connector-egress-test'],
    [LIVE, 'outside-quiet'],
    [LIVE, 'outside-ran'],
    [TEST, 'acme-live'],
    [TEST, 'substrat-router'],
  ])('in %s refuses %s, in the words an unknown name gets, and reads nothing', async (namespace, name) => {
    const refusal = async (asked: string) => {
      const res = await ask(path(asked), namespace);
      return { status: res.status, detail: ((await res.json()) as { detail: string }).detail.replaceAll(asked, '…') };
    };
    const other = await refusal(name);
    expect(other).toEqual({ status: 404, detail: "not a service of this environment: '…'" });
    expect(await refusal('never-seen')).toEqual(other);
    expect(read).toEqual([]);
  });

  it('knows a script removed inside the window, by what it ran', async () => {
    expect((await ask(path('acme-removed'))).status).toBe(200);
    expect(listScripts).not.toHaveBeenCalled();
  });

  it('answers nothing where the environment’s scripts cannot be listed and nothing else shows the name', async () => {
    listScripts.mockRejectedValueOnce(new Error('the list is not whole'));
    expect((await ask(path('acme-live'))).status).toBe(503);
    expect(read).toEqual([]);
  });

  it('one namespace that cannot be listed hides no name another shows, and never makes a name unknown', async () => {
    listScripts.mockRejectedValueOnce(new Error('the list is not whole'));
    expect((await ask(path('outside-quiet'), TEST)).status).toBe(200);
    listScripts.mockRejectedValueOnce(new Error('the list is not whole'));
    expect((await ask(path('never-seen'), TEST)).status).toBe(503);
  });
});

it('refuses a log or series read of several services when one is not its own', async () => {
  for (const route of ['logs', 'metrics-series']) {
    expect((await ask(`/observability/${route}?service=acme-todo&service=acme-trial`)).status).toBe(404);
  }
});

describe('what an answer holds', () => {
  const messages = async (res: Response) => ((await res.json()) as RecentLogEvent[]).map((l) => l.message);

  it('leaves out the other environment’s lines of a script named the same, and says the page may be short', async () => {
    const res = await ask('/observability/logs?service=acme-todo');
    expect(res.headers.get(LOGS_INCOMPLETE_HEADER)).toBe('1');
    expect(res.headers.get(LOGS_UNPLACED_HEADER)).toBe('1');
    expect(await messages(res)).toEqual(['live line']);
  });

  it('counts no line as unplaced where each says whose it is, a platform worker’s naming no namespace included', async () => {
    for (const service of ['acme-trial', 'substrat-router-test']) {
      const res = await ask(`/observability/logs?service=${service}`, TEST);
      expect(await messages(res)).toHaveLength(1);
      expect([LOGS_INCOMPLETE_HEADER, LOGS_UNPLACED_HEADER].map((h) => res.headers.get(h))).toEqual([null, null]);
    }
  });

  it('a page of an app’s lines that name no namespace is empty, incomplete and counted, and gives no other reason', async () => {
    const placed = LINES.splice(0, 2);
    try {
      const res = await ask('/observability/logs?service=acme-todo');
      expect(await messages(res)).toEqual([]);
      expect([LOGS_INCOMPLETE_HEADER, LOGS_UNPLACED_HEADER, LOGS_EMPTY_REASON_HEADER].map((h) => res.headers.get(h))).toEqual(['1', '1', null]);
    } finally {
      LINES.unshift(...placed);
    }
  });

  it('keeps a log read that names no service to its own services', async () => {
    const res = await ask('/observability/logs');
    // The app's line that names no namespace, and the one that names no service either.
    expect(res.headers.get(LOGS_UNPLACED_HEADER)).toBe('2');
    expect(await messages(res)).toEqual(['live line', 'router', 'names our namespace alone']);
    expect(await messages(await ask('/observability/logs', TEST))).toEqual(['trial line', 'of the trial app', 'outside', 'test router', 'outside egress']);
    // Nothing is looked up for it: each line says whose it is.
    expect(listScripts).not.toHaveBeenCalled();
  });

  it.each(['metrics', 'metrics-series'])('keeps %s to its own rows', async (route) => {
    const rows = async (namespace: string) =>
      ((await (await ask(`/observability/${route}`, namespace)).json()) as { service: string; requests: number }[]).map((r) => [r.service, r.requests]);
    expect(await rows(LIVE)).toEqual([['acme-todo', 5], ['acme-removed', 1], ['substrat-router', 9]]);
    expect(await rows(TEST)).toEqual([
      ['acme-todo', 7], ['acme-trial', 2], ['outside-ran', 3], ['substrat-router-test', 4], ['substrat-outside-connector-egress-test', 6],
    ]);
  });

  it('leaves the other environment out of a team’s reads of its own app too', async () => {
    const team = tenantId.parse(ulid());
    const id = ulid();
    await host.admin.createTenant(staff, { id: team, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug: 'acme/todo', name: 'Todo', source: 'cli', ownerTenant: team });
    await host.admin.publishVersion(staff, {
      id, verticalSlug: 'acme/todo', version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: 'acme-todo',
    });
    const headers = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: team }) };
    const asTeam = (path: string) => planeOf(LIVE).request(path, { headers });
    for (const route of ['metrics', 'metrics-series']) {
      expect(await (await asTeam(`/observability/${route}`)).json()).toMatchObject([{ service: 'acme-todo', requests: 5 }]);
    }
    expect(await messages(await asTeam('/observability/logs?service=acme-todo'))).toEqual(['live line']);
    // Another's name is answered with nothing, as before: a team is not told what else there is.
    expect(await (await asTeam('/observability/logs?service=acme-trial')).json()).toEqual([]);
  });

  it('counts only its own calls when it says why an empty log is empty', async () => {
    const quiet = RAN.splice(0, 1);
    const lines = LINES.splice(0, 3);
    try {
      const res = await ask('/observability/logs?service=acme-todo');
      expect(res.headers.get(LOGS_EMPTY_REASON_HEADER)).toBe('no-calls');
    } finally {
      RAN.unshift(...quiet);
      LINES.unshift(...lines);
    }
  });
});

it('the Cloudflare reader hands on the namespace a line names, and none where it names none', async () => {
  const event = (id: string, workers: object) => ({ timestamp: 1, source: {}, $metadata: { id, service: 'acme-todo' }, $workers: workers });
  vi.stubGlobal('fetch', async () =>
    Response.json({ success: true, result: { events: { events: [event('a', { dispatchNamespace: LIVE }), event('b', {})] } } }));
  try {
    const { events } = await createCfObservabilityReader({ accountId: 'acct', apiToken: 'tok' }).recentLogs({ services: ['acme-todo'], hours: 1, limit: 10 });
    expect(events.map((e) => e.namespace)).toEqual([LIVE, undefined]);
  } finally {
    vi.unstubAllGlobals();
  }
});
