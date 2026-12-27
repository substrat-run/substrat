/**
 * The SQLite host reads an executor's first attempts as the Durable Object does (K-69,
 * `readDueExecutorRows` in the kernel): the last day's events, every kept event once a day. Its walk
 * stamps live in memory, as this scope has no `_substrat_meta`, so a host opened again walks everything,
 * and a load drops them. Judged on the host's clock, which mints the event ids the window bounds.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, platformActorId, type PrincipalId } from '@substrat-run/contracts';
import { executorWalks, manualClock, ulid, type ManualClock } from '@substrat-run/kernel';
import { contractTestBareOps, testMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const HOUR = 3_600_000;
const t1 = tenantId.parse(ulid());
const s1 = scopeId.parse(ulid());
const anna: PrincipalId = principalId.parse(ulid());
const staff = platformActorId.parse(ulid());

let dir: string;
let clock: ManualClock;
let host: SqliteScopeHost;
let delivered: string[];

function open(): SqliteScopeHost {
  const h = new SqliteScopeHost({ dir, clock: clock.read });
  for (const [name, handler] of Object.entries(contractTestBareOps)) h.defineOperation(name, handler);
  h.registerModule(testMod);
  h.registerExecutor('window', 'test.happened', (_admin, event) => void delivered.push(event.id));
  return h;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-executor-window-'));
  clock = manualClock('2026-01-02T03:04:05.000Z');
  delivered = [];
  host = open();
  await host.admin.createTenant(staff, { id: t1, slug: 'window-tenant', name: 'Window' });
  await host.admin.grantEntitlement(staff, t1, 'testmod');
  await host.provisionScope(staff, { tenantId: t1, scopeId: s1, vertical: 'window-vertical' });
  await host.admin.activateScope(staff, t1, s1);
});

afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Emit one event; its operation's tail delivers it. */
async function emit(): Promise<string> {
  const stub = await host.getScope(anna, t1, s1);
  await stub.invoke('test/emit-event');
  const rows = await stub.invoke<{ id: string; type: string }[]>('test/read-outbox');
  return rows.filter((r) => r.type === 'test.happened').at(-1)!.id;
}

/** Take the event's journal row away, as a lost tail (or a wrong stamp) leaves it: owed, never attempted. */
function unjournal(eventId: string): void {
  const db = new Database(join(dir, `${t1}__${s1}.sqlite`));
  try {
    db.prepare(`DELETE FROM _substrat_deliveries WHERE event_id = ? AND consumer_module = 'executor:window'`).run(eventId);
  } finally {
    db.close();
  }
}

it('a first attempt lost inside the window is delivered by the next drain', async () => {
  await emit();
  await host.drainDue(t1, s1); // walks everything, finds nothing owed, stamps
  clock.advance(2 * HOUR);
  const lost = await emit();
  unjournal(lost);
  delivered = [];
  await host.drainDue(t1, s1);
  expect(delivered).toEqual([lost]);
});

it('an event older than the window waits for the day’s walk, which delivers it', async () => {
  const old = await emit();
  clock.advance(2 * 24 * HOUR);
  await host.drainDue(t1, s1); // stamps now: every event had its row
  unjournal(old); // a stamp made untrue, which a host's own paths never leave
  delivered = [];
  await host.drainDue(t1, s1);
  expect(delivered).toEqual([]);
  clock.advance(executorWalks.periodMs);
  await host.drainDue(t1, s1);
  expect(delivered).toEqual([old]);
});

it('a host opened again holds no stamp, so its first drain walks everything', async () => {
  const old = await emit();
  clock.advance(2 * 24 * HOUR);
  await host.drainDue(t1, s1);
  unjournal(old);
  await host.close();
  host = open();
  delivered = [];
  await host.drainDue(t1, s1);
  expect(delivered).toEqual([old]);
});

it('a restore drops the stamps, so the next drain walks what it brought', async () => {
  const old = await emit();
  const backup = await host.admin.exportScope(staff, t1, s1);
  const journal = backup.tables.find((t) => t.name === '_substrat_deliveries')!;
  journal.rows = [];
  clock.advance(2 * 24 * HOUR);
  await host.drainDue(t1, s1);
  await host.restoreScope(staff, t1, s1, backup);
  delivered = [];
  await host.drainDue(t1, s1);
  expect(delivered).toEqual([old]);
});

it('a mark written while the clock ran ahead does not hide an event minted after it stepped back', async () => {
  const start = clock.now();
  await emit();
  await host.drainDue(t1, s1); // walks everything, stamps
  clock.advance(5 * HOUR);
  await host.drainDue(t1, s1); // moves the mark to about four hours on
  clock.set(new Date(Date.parse(start) + HOUR));
  const lost = await emit();
  unjournal(lost);
  delivered = [];
  await host.drainDue(t1, s1);
  expect(delivered).toEqual([lost]);
});
