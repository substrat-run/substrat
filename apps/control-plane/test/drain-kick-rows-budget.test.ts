/**
 * The rows one kicked drain writes, per table (K-73, K-24). A scope's own wake asks for a drain of its
 * intents through its app's door (`ScopePrompts`), which reads the scope's record; the drain then runs
 * from the scope's drain object. At rest that is the pulse, several an hour for every scope with a
 * schedule, so each row it writes is paid that often. The door's record is carried into the run, so the
 * record is read once and the access log holds one `getScopeRecord` row for it, beside the run's own
 * `getTenant`. Counted as a Durable Object counts them, index entries included
 * (`tools/vitest/rows-written.ts`), so a write that creeps back names its table here.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { PLATFORM_SWEEP_ACTOR } from '@substrat-run/control-plane-api';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PlatformDrainKickDO, drainScopeAnswer, takeCarriedRecord } from '../src/worker.js';
import { CARRIED_RECORD_MS } from '../src/constants.js';
import { warmControlPlane } from './do-warmup.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
let slug = '';
/** What the scope's deployment was asked, so the run is seen reaching it. */
const asked: string[] = [];
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const drains = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));

/** The scope's deployment, answering one pending pulse as the scope sweeper leaves it. */
const bindings = () => ({
  ...env,
  DIRECTORY_BACKUPS: undefined,
  PLATFORM_SECRET: 'test-secret',
  SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
  DISPATCH: { get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
    const { pathname } = new URL(new Request(input as string, init).url);
    // Inside the pulse window, where the drain records a pulse (`schedulePulseDue`), so the test does not
    // depend on the minute it runs in.
    const at = new Date(Date.now() - (Date.now() % 600_000) + 1000).toISOString();
    asked.push(pathname);
    // The pulse once: a listing after it was taken finds nothing, as the scope's queue would.
    if (pathname === '/internal/platform-requests' && asked.filter((p) => p === pathname).length > 1) {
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

it('one kicked drain of a pulse writes its rows, per table, within budget', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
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
    const rec = await host().admin.getScopeRecord(PLATFORM_SWEEP_ACTOR, t, s);
    const kicked = await drainScopeAnswer(bindings() as never, { tenantId: t, scopeId: s }, rec);
    expect(kicked.status).toBe(200);
    // The run, from the scope's drain object, as its alarm runs it.
    await runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, state) => {
      await new PlatformDrainKickDO(state, bindings() as never).alarm!();
    });
  } finally {
    rows.stop();
  }
  const logged = await runInDurableObject(directory(), (_i, state) =>
    state.storage.sql
      .exec('SELECT actor, method FROM _substrat_access_log WHERE id > ? ORDER BY id', accessFrom)
      .toArray()
      .filter((r) => r.actor === PLATFORM_SWEEP_ACTOR)
      .map((r) => r.method));
  expect({ asked: [...new Set(asked)], logged, rows: rows.total() }).toEqual({
    asked: ['/internal/platform-requests', '/internal/platform-requests/settle', '/internal/platform-requests/route-due'],
    logged: ['getScopeRecord', 'getTenant'],
    // The access log: two reads, three rows each (the row, its key and its index by tenant). The pulse's
    // own sweep-run row, which is what the drain is for. The drain object's state, kept and cleared.
    rows: { 'control-plane:_substrat_access_log': 6, 'control-plane:_substrat_sweep_runs': 6, 'kv:state': 2 },
  });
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
