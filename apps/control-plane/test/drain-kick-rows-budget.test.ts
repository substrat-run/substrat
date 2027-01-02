/**
 * The rows one kicked drain writes, per table (K-73, K-24). A scope's own wake asks for a drain of its
 * intents through its app's door (`ScopePrompts`), which reads the scope's record; the drain then runs
 * from the scope's drain object. At rest that is the pulse, several an hour for every scope with a
 * schedule, so each row it writes is paid that often. The door's record is carried into the run, so the
 * record is read once and the access log holds one `getScopeRecord` row for it, beside the run's own
 * `getTenant`, which a drain that lists nothing does not read (K-73). The broker verdict the door read
 * goes with the record, so it is read once too. Counted as a Durable Object counts them, index entries included
 * (`tools/vitest/rows-written.ts`), so a write that creeps back names its table here.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { PLATFORM_SWEEP_ACTOR } from '@substrat-run/control-plane-api';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PlatformDrainKickDO, drainScopeAnswer, effectiveDeliveryOfScope, takeCarried, takeCarriedRecord, verdictKeyOf } from '../src/worker.js';
import { CARRIED_RECORD_MS } from '../src/constants.js';
import { BROKER_LAKE_KICK } from '../src/delivery-broker-switch.js';
import { warmControlPlane } from './do-warmup.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
let slug = '';
/** What the scope's deployment was asked, so the run is seen reaching it. */
const asked: string[] = [];
/** The scope's queue holds nothing: the drain lists an empty page. */
let emptyQueue = false;
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const drains = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));

/** The scope's deployment, answering one pending pulse as the scope sweeper leaves it. */
const bindings = () => ({
  ...env,
  DIRECTORY_BACKUPS: undefined,
  WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
  SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
  DISPATCH: { get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
    const { pathname } = new URL(new Request(input as string, init).url);
    // Inside the pulse window, where the drain records a pulse (`schedulePulseDue`), so the test does not
    // depend on the minute it runs in.
    const at = new Date(Date.now() - (Date.now() % 600_000) + 1000).toISOString();
    asked.push(pathname);
    // The pulse once: a listing after it was taken finds nothing, as the scope's queue would.
    if (pathname === '/internal/platform-requests' && (emptyQueue || asked.filter((p) => p === pathname).length > 1)) {
      return Response.json({ requests: [], next: null, pending: 0 });
    }
    if (pathname === '/internal/platform-requests') {
      return Response.json({ requests: [{ id: ulid(), kind: 'sweep-runs', payload: { version: null, entries: [{ kind: 'schedule', operation: 'x/tick', outcome: 'skipped', at }] }, requestedBy: { system: 'scope-sweeper' }, impersonation: null, status: 'pending', attempts: 0, lastError: null, failure: null, result: null, requestedAt: at, settledAt: null }], next: null, pending: 1 });
    }
    if (pathname === '/internal/platform-requests/settle') return Response.json({ ok: true });
    if (pathname === '/internal/undrained-events') return Response.json([]);
    return new Response('not here', { status: 404 });
  } }) },
});

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  slug = `pulse-${ulid().toLowerCase()}`;
  const versionId = ulid();
  await host().admin.registerVertical(staff, { slug, name: 'Pulse', source: 'cli' });
  await host().admin.publishVersion(staff, { id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: '{}' });
  await host().admin.setVerticalServing(staff, slug, { versionId, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
  await host().admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
});

const PULSE = {
  asked: ['/internal/platform-requests', '/internal/platform-requests/settle', '/internal/platform-requests/route-due'],
  logged: ['getScopeRecord', 'getTenant'],
  // The access log: two reads, three rows each (the row, its key and its index by tenant). The pulse's
  // own sweep-run row, which is what the drain is for. The drain object's state, kept and cleared.
  rows: { 'control-plane:_substrat_access_log': 6, 'control-plane:_substrat_sweep_runs': 6, 'kv:state': 2 },
  verdicts: 1,
};
it.each([
  // `ScopePrompts` reads the record to admit the ask, and hands it to the door.
  ['a pulse, through the door handed the record', true, false, PULSE],
  // The router's kick and the relay's: the door reads the record itself, once.
  ['a pulse, through the door that reads the record', false, false, PULSE],
  // K-73: nothing listed, so nothing to hold and no tenant read.
  ['an empty queue', true, true, {
    asked: ['/internal/platform-requests'],
    logged: ['getScopeRecord'],
    rows: { 'control-plane:_substrat_access_log': 3, 'kv:state': 2 },
    verdicts: 1,
  }],
])('one kicked drain of %s writes its rows, per table, within budget', async (_name, handed, empty, expected) => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  emptyQueue = empty;
  const verdicts = vi.spyOn(CloudflareScopeHost.prototype, 'brokerRetirementVerdict');
  // A scope of its own, so a retry starts from a scope nothing has drained.
  const s = scopeId.parse(ulid());
  await host().provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, kind: 'served' } as never);
  await host().admin.activateScope(staff, t, s);
  asked.length = 0;
  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(directory(), async (_i, state) => {
    storage = state.storage as never;
  });
  const rows = countRowsWritten(() => storage);
  const accessFrom = await runInDurableObject(directory(), (_i, state) =>
    (state.storage.sql.exec('SELECT max(id) AS id FROM _substrat_access_log').one() as { id: string | null }).id ?? '');
  try {
    // The door, as `ScopePrompts` answers it: the record read there, and the ask with it.
    const rec = handed ? await host().admin.getScopeRecord(PLATFORM_SWEEP_ACTOR, t, s) : undefined;
    verdicts.mockClear();
    const kicked = await drainScopeAnswer(bindings() as never, { tenantId: t, scopeId: s }, rec);
    expect(kicked.status).toBe(200);
    // The run, from the scope's drain object, as its alarm runs it.
    await runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, state) => {
      await new PlatformDrainKickDO(state, bindings() as never).alarm!();
    });
  } finally {
    rows.stop();
    emptyQueue = false;
  }
  const verdictsRead = verdicts.mock.calls.length;
  verdicts.mockRestore();
  const logged = await runInDurableObject(directory(), (_i, state) =>
    state.storage.sql
      .exec('SELECT actor, method FROM _substrat_access_log WHERE id > ? ORDER BY id', accessFrom)
      .toArray()
      .filter((r) => r.actor === PLATFORM_SWEEP_ACTOR)
      .map((r) => r.method));
  // The door's record read is in `logged` only where the door read it; a handed record was read before it.
  expect({ asked: [...new Set(asked)], logged, rows: rows.total(), verdicts: verdictsRead }).toEqual(expected);
});

/**
 * The same for a kick that asks for the scope's lake (K-73). The door's record serves the run's owner check and its
 * read of the events; the stamp reads the record itself, since it has to land where the rows are then. So a run that
 * ships costs one record read after the door's, and one that finds nothing costs none.
 */
const LAKE_MOVES = {
  none: async () => {},
  // The owner check took longer than the carry's bound: the read of the events is then past it.
  'the record runs out in the owner check': async () => {
    const at = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => at + CARRIED_RECORD_MS + 1);
  },
};
it.each([
  ['a lake ask that ships', ['events', BROKER_LAKE_KICK], 1, 'none', { scopeReads: 1, asked: ['a/undrained-events', 'a/mark-drained'] }],
  ['a lake ask that finds nothing', ['events', BROKER_LAKE_KICK], 0, 'none', { scopeReads: 0, asked: ['a/undrained-events'] }],
  ['a lake ask whose record runs out before the read', ['events', BROKER_LAKE_KICK], 0, 'the record runs out in the owner check', { scopeReads: 1, asked: ['a/undrained-events'] }],
  // The intents' drain may take minutes, so the lake after it reads its own: the owner check and the read.
  ['a run that drained the intents first', ['events', 'intents'], 0, 'none', { scopeReads: 2, asked: ['a/platform-requests', 'a/undrained-events'] }],
] as const)('after the door, %s reads the scope record as often as it must', async (_name, wants, events, move, expected) => {
  expect(await lakeRun({ wants, events, inOwnerCheck: LAKE_MOVES[move] })).toMatchObject(expected);
});

// The lake kick's record is not the intents': the kick that asked for them carried none, to be served by a fresh read.
// One read more than a run whose one kick asked for both and carried a record (above).
it('an intents kick without a record, joined by a lake kick with one, reads the record itself for the intents', async () => {
  const run = await lakeRun({ first: ['intents'], wants: ['events', BROKER_LAKE_KICK], events: 0 });
  expect(run).toMatchObject({ scopeReads: 3, asked: ['a/platform-requests', 'a/undrained-events'] });
});

it('the door hands the record it read to a lake ask, so the whole ask reads it twice when it ships', async () => {
  const run = await lakeRun({ door: true, events: 1 });
  expect(run).toMatchObject({ scopeReads: 2, asked: ['a/undrained-events', 'a/mark-drained'] });
});

it('a scope re-pinned between the read of its events and their stamp is stamped at its new script', async () => {
  const run = await lakeRun({ wants: ['events', BROKER_LAKE_KICK], events: 1, afterRead: (s) => host().admin.bindScopeVersion(staff, t, s, lakeVersions.b) });
  expect(run.asked).toEqual(['a/undrained-events', 'b/mark-drained']);
});

const lakeVersions = { a: ulid(), b: ulid() };
let lakeApp = '';
beforeAll(async () => {
  lakeApp = `acme/lake-${ulid().toLowerCase()}`;
  await host().admin.registerVertical(staff, { slug: lakeApp, name: 'Lake', source: 'cli', ownerTenant: t });
  for (const [name, id] of Object.entries(lakeVersions)) {
    await host().admin.publishVersion(staff, {
      id, verticalSlug: lakeApp, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `lake-${name}`, manifestJson: JSON.stringify({ platformBroker: true, platformBrokerSweepHandOff: true }),
    });
  }
});

/** One lake kick and its run on a new scope: the scope records the platform read (the door's too with `door`), and what each script was asked. */
async function lakeRun(o: {
  door?: boolean;
  /** What an earlier kick, carrying no record, asked for. */
  first?: readonly string[];
  wants?: readonly string[];
  events: number;
  inOwnerCheck?: () => Promise<void>;
  afterRead?: (s: ReturnType<typeof scopeId.parse>) => Promise<unknown>;
}): Promise<{ scopeReads: number; asked: string[] }> {
  const s = scopeId.parse(ulid());
  await host().provisionScope(staff, { tenantId: t, scopeId: s, vertical: lakeApp });
  await host().admin.activateScope(staff, t, s);
  await host().admin.bindScopeVersion(staff, t, s, lakeVersions.a);
  const calls: string[] = [];
  const event = { id: ulid(), type: 'test.happened', schemaVersion: 1, occurredAt: '2026-12-10T10:00:00.000Z', tenantId: t, scopeId: s, actor: ulid(), entity: { entityType: 'thing', entityId: 'x1' }, piiClass: 'none', payload: {}, operation: null, version: null, causedBy: null, invocationId: null };
  const own = {
    ...env,
    WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
    DELIVERY_BROKER_LAKE: t,
    SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
    DISPATCH: { get: (script: string) => ({ fetch: async (input: string | Request, init?: RequestInit) => {
      const path = new URL(new Request(input as string, init).url).pathname.replace('/internal/', '');
      calls.push(`${script.replace(/^lake-/, '')}/${path}`);
      if (path === 'undrained-events') {
        await o.afterRead?.(s);
        return Response.json(Array.from({ length: o.events }, () => event));
      }
      if (path === 'mark-drained') return Response.json({ drained: o.events });
      if (path === 'platform-requests') return Response.json({ requests: [], next: null, pending: 0 });
      return new Response('not here', { status: 404 });
    } }) },
  } as never;
  const from = await runInDurableObject(directory(), (_i, state) =>
    (state.storage.sql.exec('SELECT max(id) AS id FROM _substrat_access_log').one() as { id: string | null }).id ?? '');
  try {
    if (o.door) {
      const res = await drainScopeAnswer(own, { tenantId: t, scopeId: s, platformRequests: false, events: true, broker: true, lake: true });
      expect(await res.json()).toMatchObject({ brokerLake: 'shipping' });
    }
    await runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, state) => {
      const drain = new PlatformDrainKickDO(state, own);
      if (!o.door) {
        // Read before either kick: a kick's alarm is due at once, and would run in any wait between them.
        const rec = (await host().admin.getScopeRecord(staff, t, s))!;
        if (o.first) await drain.kick(t, s, o.first);
        await drain.kick(t, s, o.wants!, rec);
      }
      const verdict = CloudflareScopeHost.prototype.brokerRetirementVerdict;
      vi.spyOn(CloudflareScopeHost.prototype, 'brokerRetirementVerdict').mockImplementation(async function (this: CloudflareScopeHost, ...a) {
        const answer = await verdict.apply(this, a);
        await o.inOwnerCheck?.();
        return answer;
      });
      await drain.alarm!();
      await state.storage.deleteAll();
      await state.storage.deleteAlarm();
    });
  } finally {
    vi.restoreAllMocks();
  }
  const scopeReads = await runInDurableObject(directory(), (_i, state) =>
    state.storage.sql.exec(`SELECT count(*) AS n FROM _substrat_access_log WHERE id > ? AND actor = ? AND method = 'getScopeRecord'`, from, PLATFORM_SWEEP_ACTOR).one().n as number);
  return { scopeReads, asked: calls };
}

it('a carried verdict is taken only for a record with its key, and never an unreadable one', async () => {
  const s = scopeId.parse(ulid());
  const rec = { ...(await host().admin.getScopeRecord(staff, t, scopeId.parse(ulid()))), tenantId: t, id: s } as never as Parameters<typeof verdictKeyOf>[0] & { id: string };
  const key = verdictKeyOf(rec);
  await runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, state) => {
    const drain = new PlatformDrainKickDO(state, bindings() as never);
    const carried = async (verdict: { key: string; verdict: 'leaves' | 'unreadable' }) => {
      await drain.kick(t, s, ['intents'], rec as never, verdict);
      return takeCarried(t, s, 0, Date.now())?.verdict;
    };
    expect(await carried({ key, verdict: 'leaves' })).toEqual({ key, verdict: 'leaves' });
    expect(await carried({ key: `${key}-other`, verdict: 'leaves' })).toBeUndefined();
    expect(await carried({ key, verdict: 'unreadable' })).toBeUndefined();
    await state.storage.deleteAll();
  });
});

it('the served version changed between door and run: the run reads its own verdict, and carries that one on', async () => {
  const s = scopeId.parse(ulid());
  await host().provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, kind: 'served' } as never);
  await host().admin.activateScope(staff, t, s);
  const atRun = (await host().admin.getScopeRecord(staff, t, s))!;
  // The door read the record as it was before a re-pin: another version, so another key.
  const atDoor = { ...atRun, verticalVersionId: ulid() };
  const verdicts = vi.spyOn(CloudflareScopeHost.prototype, 'brokerRetirementVerdict');
  try {
    const memo = { verdict: { key: verdictKeyOf(atDoor), verdict: 'leaves' as const } };
    await effectiveDeliveryOfScope(bindings() as never, atRun, undefined, memo);
    expect(verdicts).toHaveBeenCalledTimes(1);
    expect(memo.verdict.key).toBe(verdictKeyOf(atRun));
    // Twin: the run's record with the door's key takes the door's verdict and reads nothing.
    await effectiveDeliveryOfScope(bindings() as never, atRun, undefined, memo);
    expect(verdicts).toHaveBeenCalledTimes(1);
  } finally {
    verdicts.mockRestore();
  }
});

it.each([
  ['a return the object makes on its own', 1, 0, false, false],
  ['a record past the bound', 0, CARRIED_RECORD_MS + 1, false, false],
  // The warm-up after a promote kicks with no record: the record carried before the re-pin is not the run's.
  ['a kick without a record after one with it', 0, 0, true, false],
  ["a kick's run inside the bound", 0, CARRIED_RECORD_MS, false, true],
])('a carried record is read afresh by %s', async (_name, returns, age, bareKickAfter, taken) => {
  const s = scopeId.parse(ulid());
  const rec = { ...(await host().admin.getScopeRecord(staff, t, scopeId.parse(ulid()))), tenantId: t, id: s } as never;
  await runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, state) => {
    const drain = new PlatformDrainKickDO(state, bindings() as never);
    const before = Date.now();
    await drain.kick(t, s, ['intents'], rec);
    if (bareKickAfter) await drain.kick(t, s, ['intents']);
    expect(takeCarriedRecord(t, s, returns, before + age) !== undefined).toBe(taken);
    // Taken once: the run after it reads.
    expect(takeCarriedRecord(t, s, 0, before)).toBeUndefined();
    await state.storage.deleteAll();
  });
});

it('a kick repeating an ask already held writes no state, and still arms the window', async () => {
  const s = scopeId.parse(ulid());
  await runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, state) => {
    const drain = new PlatformDrainKickDO(state, bindings() as never);
    // The object's storage carries its own `put` (the object-work meter's), which the prototype counter
    // does not see, so the puts of the coalescer's key are counted on it.
    const storage = state.storage as unknown as { put: (...a: unknown[]) => Promise<void> };
    const put = storage.put;
    let puts = 0;
    storage.put = function (this: unknown, ...a: unknown[]) {
      if (a[0] === 'state') puts++;
      return put.apply(this, a);
    };
    try {
      // The first ask is stored, and the four that repeat it find it stored as it would be written.
      for (let i = 0; i < 5; i++) expect(await drain.kick(t, s, ['intents'])).toBe('deferred');
      expect(puts).toBe(1);
      // The put is all that is skipped: with the alarm gone, a repeated ask arms it again.
      await state.storage.deleteAlarm();
      await drain.kick(t, s, ['intents']);
      expect(await state.storage.getAlarm()).not.toBeNull();
      expect(puts).toBe(1);
      // An ask the stored one does not hold is written.
      await drain.kick(t, s, ['events']);
      expect(puts).toBe(2);
      expect((await state.storage.get<{ wants: string[] }>('state'))!.wants).toEqual(['events', 'intents']);
    } finally {
      storage.put = put;
      await state.storage.deleteAll();
    }
  });
});
