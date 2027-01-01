/**
 * The SQLite host hands events to module consumers as the Durable Object does (`consumerWalks` in the
 * kernel): the last hours' events after a call, every kept event once a day. Its stamp lives in memory,
 * so a host opened again walks everything, and a restore drops it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { executorWalks, manualClock, ulid, type ManualClock } from '@substrat-run/kernel';
import { contractTestModules } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const flowMod = contractTestModules.find((m) => m.manifest.id === '@test/flow')!;
const HOUR = 3_600_000;
const t1 = tenantId.parse(ulid());
const s1 = scopeId.parse(ulid());
const anna = principalId.parse(ulid());
const staff = platformActorId.parse(ulid());

let dir: string;
let clock: ManualClock;
let host: SqliteScopeHost;

function open(): SqliteScopeHost {
  const h = new SqliteScopeHost({ dir, clock: clock.read });
  h.registerModule(flowMod);
  return h;
}
const call = async <T>(operation: string): Promise<T> => (await host.getScope(anna, t1, s1)).invoke<T>(operation);
/** The events the consumer has a journal row for. */
const delivered = async () => (await call<{ event_id: string }[]>('flow/deliveries')).map((r) => r.event_id);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-consumer-window-'));
  clock = manualClock('2026-01-02T03:04:05.000Z');
  host = open();
  await host.admin.createTenant(staff, { id: t1, slug: 'window-tenant', name: 'Window' });
  await host.admin.grantEntitlement(staff, t1, flowMod.manifest.entitlementKey!);
  await host.provisionScope(staff, { tenantId: t1, scopeId: s1, vertical: 'window-vertical' });
  await host.admin.activateScope(staff, t1, s1);
});
afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Emit through the consumers, then take one event's row away, as a lost tail leaves it. */
async function lost(): Promise<string> {
  const before = new Set(await delivered());
  await call('flow/produce');
  const id = (await delivered()).find((e) => !before.has(e))!;
  const db = new Database(join(dir, `${t1}__${s1}.sqlite`));
  try {
    db.prepare("DELETE FROM _substrat_deliveries WHERE event_id = ? AND consumer_module = '@test/flow'").run(id);
    db.prepare('DELETE FROM flow_log WHERE event_id = ?').run(id);
  } finally {
    db.close();
  }
  return id;
}
/** Two calls: the first call's tail makes the look, the second reads what it delivered. */
const afterACall = async () => {
  await delivered();
  return delivered();
};

it('an event a lost tail left is delivered by the next call', async () => {
  await delivered();
  const id = await lost();
  expect(await afterACall()).toContain(id);
});

it('an event older than the window waits for the day’s walk, which delivers it', async () => {
  const id = await lost();
  // The stamp from the call that emitted it stands, two hours and more behind the mark's edge.
  clock.advance(3 * HOUR);
  await call('flow/produce');
  const db = new Database(join(dir, `${t1}__${s1}.sqlite`));
  try {
    db.prepare("DELETE FROM _substrat_deliveries WHERE event_id = ?").run(id);
    db.prepare('DELETE FROM flow_log WHERE event_id = ?').run(id);
  } finally {
    db.close();
  }
  expect(await afterACall()).not.toContain(id);
  clock.advance(executorWalks.periodMs);
  expect(await afterACall()).toContain(id);
});

it('a restore drops the stamp, so the next call walks what it brought', async () => {
  await call('flow/produce');
  const events = await delivered();
  const backup = await host.admin.exportScope(staff, t1, s1);
  backup.tables.find((t) => t.name === '_substrat_deliveries')!.rows = [];
  clock.advance(5 * HOUR);
  await delivered();
  await host.restoreScope(staff, t1, s1, backup);
  expect(await afterACall()).toEqual(events);
});
