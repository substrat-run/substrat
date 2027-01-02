/**
 * Track B (scope-facets.md §6): a facet a rollback emptied holds nothing to work on, so it asks for no wake.
 * What its alarm was armed for went with the scope before the seal; the records left behind are dropped on the
 * next wake, in a facet emptied before this was so as well. A facet whose migration failed still holds the
 * scope, so it keeps its record and keeps asking.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { DUE_MODULE_ID } from '../../contract-tests/dist/schedule-due-module.js';
import { HOLD_END_SLACK_MS } from '../src/call-door.js';
import { DELIVERY_HANDOFF_KEY } from '../src/delivery-handoff.js';
import { MIGRATION_PROOF_KEY } from '../src/migration-proof.js';
import { OUTBOX_PRUNE_ALARM_KEY } from '../src/outbox-prune-alarm.js';
import { PURGE_ALARM_KEY } from '../src/scope-do.js';
import { FACET_MOVE_CALL_HOLD_MS } from '../src/scope-facet-move.js';
import { SCOPE_WAKE_KEY } from '../src/scope-wake.js';
import { PIN_OWNER_ROLE, PIN_ROLES } from './fixture/pin-module.js';
import { pinHost, type PinEnv } from './fixture/worker.js';

const e = env as unknown as PinEnv;
const owner = principalId.parse(ulid());
const routed = pinHost(e.PIN_OBJECT_SCOPE, e.PIN_SCOPE);
const supervisor = (s: ScopeId) => e.PIN_SCOPE.get(e.PIN_SCOPE.idFromName(s));
const facet = (s: ScopeId) =>
  supervisor(s) as unknown as {
    fixtureSql(q: string, p: unknown[]): Promise<unknown[]>;
    fixtureGet(key: string): Promise<unknown>;
    fixturePut(key: string, value: unknown): Promise<void>;
  };
const alarmOf = (s: ScopeId) => runInDurableObject(supervisor(s), (_i, state) => state.storage.getAlarm());

/** A scope in its facet, whose due alarm a pass handed its schedule to: the alarm holds a record for it. */
async function movedScope() {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PIN_ROLES, ownerRoleKey: PIN_OWNER_ROLE });
  await routed.runDueSchedules(DUE_MODULE_ID as never, t, s, { alarmRunsPurges: true, alarmRunsDue: true });
  await routed.moveScopeIntoFacetLocal(s);
  expect(await facet(s).fixtureGet(PURGE_ALARM_KEY)).toMatchObject({ schedules: true });
  return { t, s };
}

/** Run the supervisor's alarm now, whatever it was set for. */
async function wake(s: ScopeId) {
  // Again where the supervisor's own alarm was running: its end takes the alarm set here before it is run by hand.
  await vi.waitFor(async () => {
    await runInDurableObject(supervisor(s), (_i, state) => state.storage.setAlarm(Date.now() + 86_400_000));
    expect(await runDurableObjectAlarm(supervisor(s))).toBe(true);
  }, { timeout: 5_000, interval: 50 });
}

it('a facet a rollback emptied drops what its alarm was armed for and asks for no further wake', async () => {
  const { t, s } = await movedScope();
  await routed.rollbackScopeFromFacetLocal(s);
  expect(await routed.scopeClassLocal(s)).toBe('object');
  // Every record an emptied facet can have been left with, each due: one from before this was so holds them too.
  const past = Date.now() - 1_000;
  await facet(s).fixturePut(PURGE_ALARM_KEY, { tenantId: t, scopeId: s, schedules: true });
  await facet(s).fixturePut(SCOPE_WAKE_KEY, { tenantId: t, scopeId: s, due: { events: past } });
  await facet(s).fixturePut(OUTBOX_PRUNE_ALARM_KEY, { armedFor: past });
  await facet(s).fixturePut(DELIVERY_HANDOFF_KEY, { tenantId: t, scopeId: s, marks: { event: 'm' }, retries: 3, due: past });
  await wake(s);
  // One that fired while the rollback held the calls stands once more, for that hold's end, and clears itself there.
  const held = await alarmOf(s);
  if (held !== null) expect(held - Date.now()).toBeLessThanOrEqual(FACET_MOVE_CALL_HOLD_MS + HOLD_END_SLACK_MS);
  await vi.waitFor(async () => expect(await alarmOf(s)).toBeNull(), { timeout: 5_000, interval: 50 });
  for (const key of [PURGE_ALARM_KEY, SCOPE_WAKE_KEY, OUTBOX_PRUNE_ALARM_KEY]) expect(await facet(s).fixtureGet(key)).toBeNull();
  // The handoff keeps what the broker acknowledged, and only its retry goes.
  expect(await facet(s).fixtureGet(DELIVERY_HANDOFF_KEY)).toEqual({ tenantId: t, scopeId: s, marks: { event: 'm' } });
});

it('a facet whose migration failed keeps its record and asks again', async () => {
  const { s } = await movedScope();
  // Its table is there and its journal row is not, so the migration runs again and fails.
  await facet(s).fixtureSql(`DELETE FROM _substrat_migrations WHERE module_id = '@fixture/bins'`, []);
  await facet(s).fixtureSql(`DELETE FROM _substrat_meta WHERE key = ?`, [MIGRATION_PROOF_KEY]);
  await runInDurableObject(supervisor(s), (_i, state) => state.facets.abort('scope', new Error('a fresh facet, which migrates again')));
  await wake(s);
  // The recovery wait, a quarter of an hour: not the hourly cadence, and not none. Read first: a probe arms the supervisor too.
  await vi.waitFor(async () => expect(Math.round(((await alarmOf(s))! - Date.now()) / 60_000)).toBe(15), { timeout: 5_000, interval: 50 });
  expect(await facet(s).fixtureGet(PURGE_ALARM_KEY)).toMatchObject({ schedules: true });
});
