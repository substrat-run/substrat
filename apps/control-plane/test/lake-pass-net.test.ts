import { env } from 'cloudflare:test';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { outboxPruneHour, ulid } from '@substrat-run/kernel';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * K-69 (#3540), `LAKE_PASS_NET=compare`, through the real scheduled handler: the pass visits and prunes
 * every scope as before, asks only a scope whose lake the broker owns to judge its alarm prune beside it,
 * and writes one line counting what a pass leaving such scopes to their alarms would have skipped. Under
 * `on` (#3540 c), an owned scope whose version carries the push mark is called in its own hour only.
 */
const staff = platformActorId.parse(ulid());
const tenant = tenantId.parse(ulid());
const tail = tenant.toLowerCase().slice(-10);
// `owned`: its lake the broker's and its version recorded as handing off. `unmarked`: its lake switched
// to the broker, its version not recorded (a rollback to one looks the same). `unselected`: not named.
// `handIn` and `handOut`: owned, and their version carries the push mark that lets the pass hand over the
// prune; `handIn`'s prune hour is now, `handOut`'s is not.
const apps = {
  owned: `acme/lake-${tail}`,
  unmarked: `acme/unmarked-${tail}`,
  unselected: `acme/other-${tail}`,
  handIn: `acme/hand-in-${tail}`,
  handOut: `acme/hand-out-${tail}`,
};
const DAY = 86_400_000;
const scopes = {} as Record<keyof typeof apps, ScopeId>;

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  await host.admin.createTenant(staff, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'T' });
  for (const [kind, slug] of Object.entries(apps) as [keyof typeof apps, string][]) {
    const versionId = ulid();
    await host.admin.registerVertical(staff, { slug, name: kind, source: 'cli', ownerTenant: tenant });
    await host.admin.publishVersion(staff, {
      id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: `m-${versionId}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${kind}-${versionId.toLowerCase()}`,
      manifestJson: JSON.stringify({
        platformBroker: true,
        ...(kind === 'unmarked' ? {} : { platformBrokerSweepHandOff: true }),
        ...(kind === 'handIn' || kind === 'handOut' ? { platformLakePruneHandOff: true } : {}),
      }),
    });
    await host.admin.setVerticalServing(staff, slug, { versionId, ref: `${kind}-${tail}`, doClasses: [], migrationTag: 'v1' });
    let s = scopeId.parse(ulid());
    if (kind === 'handIn' || kind === 'handOut') {
      while ((outboxPruneHour(s) === new Date().getUTCHours()) !== (kind === 'handIn')) s = scopeId.parse(ulid());
    }
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, tenant, s);
    scopes[kind] = s;
  }
});
afterEach(() => void vi.restoreAllMocks());

/** The pass, with every vertical's deployment answering its prune; the bodies it was sent, by scope. */
const pass = async (settings: Record<string, string>) => {
  const prunes = new Map<string, Record<string, unknown>[]>();
  const b = {
    ...env,
    DIRECTORY_BACKUPS: undefined,
    PLATFORM_SECRET: 'test-secret',
    SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
    DELIVERY_BROKER_LAKE: [apps.owned, apps.unmarked, apps.handIn, apps.handOut].map((app) => `${tenant}:${app}`).join(','),
    ...settings,
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const request = new Request(input as string, init);
          const { pathname } = new URL(request.url);
          if (pathname === '/internal/platform-requests') return Response.json({ requests: [], next: null, pending: 0 });
          if (pathname === '/internal/undrained-events') return Response.json([]);
          if (pathname === '/internal/prune-drained') {
            const body = (await request.json()) as Record<string, unknown>;
            prunes.set(body.scopeId as string, [...(prunes.get(body.scopeId as string) ?? []), body]);
            if (body.handOff) return Response.json({ pruned: 0, handedOver: true });
            return Response.json(body.alarmCompare ? { pruned: 3, alarm: { state: 'ran' } } : { pruned: 3 });
          }
          return new Response('not here', { status: 404 });
        },
      }),
    },
  };
  const logged: unknown[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void logged.push(args));
  const errors: unknown[] = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errors.push(args));
  await worker.scheduled({} as ScheduledController, b as never);
  const lines = (from: unknown[]) =>
    from.flatMap((args) => {
      const first = (args as unknown[])[0];
      if (typeof first !== 'string' || !first.includes('"lake-pass-net"')) return [];
      return [JSON.parse(first) as Record<string, unknown>];
    });
  return { prunes, line: lines(logged), refused: lines(errors) };
};

it('asks only an owned scope to compare, prunes every scope once as before, and counts it on one line', async () => {
  const { prunes, line } = await pass({ LAKE_PASS_NET: `compare:${apps.owned},${apps.unmarked}` });
  for (const kind of Object.keys(apps) as (keyof typeof apps)[]) {
    const sent = prunes.get(scopes[kind]) ?? [];
    expect(sent, kind).toHaveLength(1);
    expect(sent[0]!.alarmCompare, kind).toBe(kind === 'owned' ? true : undefined);
  }
  expect(line).toEqual([
    expect.objectContaining({
      mode: 'compare',
      scopes: 2,
      owned: 1,
      wouldSkip: 1,
      versionsRead: 2,
      alarm: expect.objectContaining({ ran: 1, noAnswer: 0 }),
    }),
  ]);
});

it('compares nothing and writes no line unset, and reads `on` without the owner\'s day as compare, with a line that says so', async () => {
  for (const [settings, compared] of [[{}, false], [{ LAKE_PASS_NET: `on:${apps.owned},${apps.handIn}`, LAKE_PASS_NET_COMPARED_SINCE: new Date(Date.now() - 6 * DAY).toISOString().slice(0, 10) }, true]] as const) {
    const { prunes, line, refused } = await pass(settings);
    expect([...prunes.values()].flat().some((body) => 'handOff' in body)).toBe(false);
    expect(prunes.get(scopes.owned)).toEqual([expect.objectContaining({ ...(compared ? { alarmCompare: true } : {}) })]);
    expect(line).toEqual(compared ? [expect.objectContaining({ mode: 'compare' })] : []);
    expect(refused).toEqual(compared ? [expect.objectContaining({ refused: expect.stringMatching(/LAKE_PASS_NET_COMPARED_SINCE/) })] : []);
  }
});

it('under `on`, hands a marked scope its prune in its own hour, calls none outside it, and compares an unmarked one', async () => {
  const { prunes, line, refused } = await pass({
    LAKE_PASS_NET: `on:${apps.owned},${apps.handIn},${apps.handOut}`,
    LAKE_PASS_NET_COMPARED_SINCE: new Date(Date.now() - 8 * DAY).toISOString().slice(0, 10),
  });
  expect(refused).toEqual([]);
  expect(prunes.get(scopes.handIn)).toEqual([expect.objectContaining({ due: true, handOff: { versionId: expect.any(String), leaseMs: 26 * 3_600_000 } })]);
  expect(prunes.get(scopes.handOut)).toBeUndefined();
  expect(prunes.get(scopes.owned)).toEqual([expect.objectContaining({ alarmCompare: true })]);
  expect(line).toEqual([expect.objectContaining({ mode: 'on', owned: 3, on: { skipped: 1, unmarked: 1, taken: 1, refused: 0, failed: 0, refusals: {} } })]);
});
