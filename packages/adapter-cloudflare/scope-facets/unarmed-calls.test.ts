/**
 * The calls a supervisor sends into its facet before it has armed its alarm (`SUPERVISED_ARMING`): what the
 * visits of an idle scope make. The facet has the alarm armed before such a call's first write (`armFirst`), so
 * a commit is never without a wake, and a call that writes nothing arms nothing. Each write such a call may
 * reach has a case, and a tripwire in the facet records any write made before the call has armed.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { MIGRATION_PROOF_KEY } from '../src/migration-proof.js';
import { OVERDUE_SEEN_KEY, PURGE_ALARM_KEY } from '../src/scope-do.js';
import { RECONCILE_ASK_KEY } from '../src/reconcile-on-wake.js';
import type { ScopePlatformCall, SupervisedReply } from '../src/scope-facets.js';
import { SUPERVISED_ARMING } from '../src/scope-supervisor-do.js';
import { FIRST_DUE_MODULES, FIRST_DUE_TICK } from './fixture/first-due-module.js';
import { firstDueFacetHost, firstDueFacetScript, HELD_PREARM_MS, type FirstDueFacetEnv } from './fixture/worker.js';

const e = env as unknown as FirstDueFacetEnv;
const host = firstDueFacetHost(e.UNARMED_SCOPE);
const tenant = tenantId.parse(ulid());
type Stub = DurableObjectStub & Record<string, (...args: unknown[]) => Promise<unknown>>;
const stubOf = (s: ScopeId) => e.UNARMED_SCOPE.get(e.UNARMED_SCOPE.idFromName(s)) as unknown as Stub;
const sql = (s: ScopeId, query: string, ...params: unknown[]) => stubOf(s).fixtureSql!(query, params) as Promise<Record<string, unknown>[]>;
const alarmOf = (s: ScopeId) => runInDurableObject(stubOf(s), (_i, state) => state.storage.getAlarm());

interface Case {
  /** The method called. */
  name: string;
  /** The write the case leaves it. */
  write: string;
  /** What writes is the facet's start, in whichever call is first: a read here. */
  onStart?: true;
  /** The call answers although the alarm could not be armed, having left the write for later. */
  answers?: true;
  /** Leave the call something to write. */
  stage(s: ScopeId): Promise<unknown>;
  call(s: ScopeId): Promise<unknown>;
  /** Whether what it writes is in the facet's storage. Left out where the same call takes it back. */
  wrote?(s: ScopeId): Promise<boolean>;
  /** The same method with nothing to write, where that is not the call again. */
  quiet?(s: ScopeId): Promise<unknown>;
}

const prune = (due: boolean) => (s: ScopeId) => stubOf(s).pruneDrainedEventsReporting!(new Date(0).toISOString(), 10, [], due);
const gate = (s: ScopeId) => stubOf(s).dueScheduleGate!(FIRST_DUE_TICK, tenant, s, 'deferrable');
const ranAt = (s: ScopeId, op: string, at: number) => stubOf(s).recordScheduleRun!(op, new Date(at).toISOString(), 'ok', 'schedule');
/** Every schedule has just run, and a pass has seen it: else the scope wants a wake at once. */
async function nothingDue(s: ScopeId): Promise<void> {
  for (const op of FIRST_DUE_MODULES.flatMap((m) => (m.manifest.schedules ?? []).map((d) => d.operation))) await ranAt(s, op, Date.now());
  await gate(s);
}
const meta = async (s: ScopeId, key: string) => (await sql(s, `SELECT value FROM _substrat_meta WHERE key = ?`, key))[0]?.['value'] ?? null;
const CASES: Case[] = [
  {
    name: 'migrate',
    write: 'the stamp of a pass',
    stage: (s) => sql(s, `DELETE FROM _substrat_meta WHERE key = ?`, MIGRATION_PROOF_KEY),
    call: (s) => stubOf(s).migrate!(),
    wrote: async (s) => (await meta(s, MIGRATION_PROOF_KEY)) !== null,
  },
  {
    name: 'dueScheduleGate',
    write: 'the hand-over of the schedules',
    // The pair as a commit leaves it, before a pass has said its sweeper takes the scope's schedules.
    stage: (s) => stubOf(s).fixturePut!(PURGE_ALARM_KEY, { tenantId: tenant, scopeId: s }),
    call: gate,
    wrote: async (s) => ((await stubOf(s).fixtureGet!(PURGE_ALARM_KEY)) as { schedules?: true } | null)?.schedules === true,
  },
  {
    name: 'pruneDrainedEventsReporting',
    write: 'the position of a prune that is due',
    stage: (s) => sql(s, `DELETE FROM _substrat_outbox_pruned`),
    call: prune(true),
    wrote: async (s) => (await sql(s, `SELECT 1 FROM _substrat_outbox_pruned`)).length === 1,
    quiet: prune(false),
  },
  {
    // Not due, and still it writes: a lap a pass began goes on whatever the hour.
    name: 'pruneDrainedEventsReporting',
    write: 'the end of a lap',
    stage: (s) => sql(s, `INSERT OR REPLACE INTO _substrat_outbox_pruned (id, through, scan_at, scan_id) VALUES (1, '', '2026-01-01T00:00:00.000Z', '0')`),
    call: prune(false),
    wrote: async (s) => (await sql(s, `SELECT 1 FROM _substrat_outbox_pruned WHERE scan_at IS NULL`)).length === 1,
  },
  {
    name: 'lifecycle',
    write: 'an erasure a load left owed',
    onStart: true,
    stage: async (s) => {
      await stubOf(s).fixturePut!('owed-erasure:nobody', '');
      await stubOf(s).fixturePut!('owed-erasures', true);
    },
    call: (s) => stubOf(s).lifecycle!(),
    wrote: async (s) => (await stubOf(s).fixtureGet!('owed-erasure:nobody')) === null,
  },
  {
    // Asked already for this version, and refused. A new version's first ask follows its migration pass, which has armed.
    name: 'migrate',
    write: 'the second ask for a reconcile',
    answers: true,
    stage: async (s) => {
      const id = ulid();
      await sql(s, `INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, attempts, requested_at) VALUES (?, 'provision-reconcile', '{}', '{}', 'failed', 1, '2026-01-01T00:00:00.000Z')`, id);
      await sql(s, `INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)`, RECONCILE_ASK_KEY, JSON.stringify({ id, asks: 1 }));
    },
    call: (s) => stubOf(s).migrate!(),
    wrote: async (s) => (await sql(s, `SELECT 1 FROM _substrat_platform_requests WHERE status = 'pending'`)).length === 1,
  },
  {
    name: 'dueScheduleGate',
    write: 'the overdue note taken',
    stage: (s) => stubOf(s).fixturePut!(OVERDUE_SEEN_KEY, Date.now()),
    call: gate,
    wrote: async (s) => (await stubOf(s).fixtureGet!(OVERDUE_SEEN_KEY)) === null,
  },
  {
    name: 'dueScheduleGate',
    write: 'the overdue note made',
    stage: (s) => ranAt(s, FIRST_DUE_TICK, Date.now() - 2 * 60 * 60_000),
    call: gate,
  },
];

/** The supervisor and its facet start again with no alarm standing, and the facet has answered one call unless `cold`. */
async function restart(s: ScopeId, cold = false): Promise<void> {
  await runInDurableObject(stubOf(s), async (_i, state) => {
    state.storage.sql.exec(`DELETE FROM _substrat_supervisor WHERE key = 'want_at'`);
    await state.storage.deleteAlarm();
    await state.storage.sync();
    state.facets.abort('scope', new Error('unarmed-calls test: restart'));
    state.abort('unarmed-calls test: restart');
  }).catch(() => undefined);
  if (!cold) await stubOf(s).lifecycle!();
  expect(await alarmOf(s)).toBeNull();
}

type Supervised = (method: string, args: unknown[], platform: ScopePlatformCall, ...rest: unknown[]) => Promise<SupervisedReply>;
/** Stand between this supervisor and its facet until it resets. */
const between = (s: ScopeId, call: (real: Supervised, reset: () => void, ...args: Parameters<Supervised>) => Promise<SupervisedReply>) =>
  runInDurableObject(stubOf(s), (_i, state) => {
    const facets = state.facets;
    const get = (name: string, start: never) => {
      const real = facets.get(name, start) as unknown as { supervisedCall: Supervised };
      return { supervisedCall: (...args: Parameters<Supervised>) => call((...a) => real.supervisedCall(...a), () => state.abort('unarmed-calls test: reset after the commit'), ...args) };
    };
    Object.defineProperty(state, 'facets', { configurable: true, value: { get, abort: facets.abort.bind(facets) } });
  });

describe('a call sent before the alarm is armed', () => {
  // A version, or no pass is ever proven current and every start has the repair to run.
  beforeAll(() => void Object.assign(firstDueFacetScript(), { version: ulid() }));
  afterAll(() => void Object.assign(firstDueFacetScript(), { version: undefined }));

  /** A scope with nothing to write. */
  const quietScope = async (): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    const keys = ['due:write', 'due:read'].map((k) => permissionKey.parse(k));
    await host.provisionScopeLocal({
      tenantId: tenant, scopeId: s, owner: principalId.parse(ulid()),
      roles: [{ key: 'boss', permissions: keys, source: 'vertical' }], ownerRoleKey: 'boss',
    });
    // The first start after the provision asks for its reconcile and stamps its pass: written once.
    await restart(s);
    await stubOf(s).migrate!();
    await nothingDue(s);
    return s;
  };

  it('is every call listed', () => {
    expect([...new Set(CASES.filter((c) => !c.onStart).map((c) => c.name))].sort()).toEqual([...SUPERVISED_ARMING].sort());
  });

  for (const c of CASES) {
    it(`${c.name} writes ${c.write} only under an alarm, which outlives a reset between its commit and the settle`, async () => {
      const s = await quietScope();
      await c.stage(s);
      await restart(s, c.onStart);
      // The supervisor cannot arm: the facet has written nothing when it asks, and writes nothing then.
      await between(s, (real, _reset, method, args, platform, ...rest) => {
        expect(platform.arm).toBeTypeOf('function');
        return real(method, args, { ...platform, arm: () => Promise.reject(new Error('unarmed-calls test: not armed')) }, ...rest);
      });
      if (c.answers) await c.call(s);
      else await expect(() => c.call(s)).rejects.toThrow(/could not arm its alarm/);
      await restart(s, c.onStart);
      if (c.wrote) expect(await c.wrote(s)).toBe(false);

      await restart(s, c.onStart);
      await between(s, async (real, reset, ...args) => {
        const reply = await real(...args);
        reset();
        return reply;
      });
      await expect(() => c.call(s)).rejects.toThrow();
      // Read before anything else calls the scope, so it is the alarm of the call that was cut off.
      expect(await alarmOf(s)).toBeLessThanOrEqual(Date.now() + HELD_PREARM_MS);
      expect(await runDurableObjectAlarm(stubOf(s))).toBe(true);
      if (c.wrote) expect(await c.wrote(s)).toBe(true);

      // Nothing to write now: no alarm, on a facet that has just started as on a running one.
      await nothingDue(s);
      await restart(s, c.onStart);
      for (let twice = 0; twice < 2; twice++) await (c.quiet ?? c.call)(s);
      const at = await alarmOf(s);
      expect(at === null || at > Date.now() + HELD_PREARM_MS).toBe(true);
      expect(await stubOf(s).fixtureUnarmedWrites!()).toEqual([]);
    });
  }
});
