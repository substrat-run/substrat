/**
 * The days a settled mail still says who it was to, on a host with a scripted clock: the real settle, the real
 * visit and the real load. What one visit decides per row is the kernel's test (`settled-mail.test.ts`).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isPlatformRequest, platformActorId, platformRequestId, principalId, scopeId, SEND_EMAIL_KIND, tenantId, type PlatformRequestId } from '@substrat-run/contracts';
import { manualClock, ulid, webCryptoSecretBox, type ManualClock, type StoredMailMode } from '@substrat-run/kernel';
import { contractTestBareOps, testMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const START = '2026-12-01T10:00:00.000Z';
const DAY = 86_400_000;
const MAIL = { to: 'ada@example.com', subject: 'Confirm', html: '<p>capability-123</p>', text: 'capability-123' };
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
const staff = platformActorId.parse(ulid());
const anna = principalId.parse(ulid());
let dir: string;
let host: SqliteScopeHost;
let clock: ManualClock;

const open = () => {
  host = new SqliteScopeHost({ dir, clock: clock.read, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)) });
  for (const [name, handler] of Object.entries(contractTestBareOps)) host.defineOperation(name, handler);
  host.registerModule(testMod);
};
const file = () => join(dir, `${t}__${s}.sqlite`);
/** The scope's file, with the host closed around the change. */
const between = async (sql: string) => {
  await host.close();
  const db = new Database(file());
  db.exec(sql);
  db.close();
  open();
};
const ask = async (): Promise<PlatformRequestId> =>
  platformRequestId.parse(await (await host.getScope(anna, t, s)).invoke<string>('platform/request', { kind: SEND_EMAIL_KIND, payload: MAIL }));
const visit = (storedMail?: StoredMailMode) =>
  host.admin.pruneDrainedEvents!(staff, t, s, { drainedBefore: START, limit: 10, ...(storedMail ? { storedMail } : {}) });
const rows = async (scope = s) => new Map((await host.listPlatformRequestHistory(t, scope)).filter(isPlatformRequest).map((r) => [r.id as string, r]));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-settled-mail-'));
  clock = manualClock(START);
  open();
  await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  await host.admin.grantEntitlement(staff, t, 'testmod');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'clock-vertical' });
  await host.admin.activateScope(staff, t, s);
});
afterEach(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it('the address and the reason go on the first visit 14 days after the settle, and a mail still waiting keeps both', async () => {
  const over = await ask();
  const waiting = await ask();
  await host.settlePlatformRequest(t, s, over, { status: 'failed', lastError: 'refused by the sender' });
  await host.settlePlatformRequest(t, s, waiting, { status: 'pending', lastError: 'over the limit', result: { waitsFor: 'quota' } });

  clock.advance(14 * DAY - 60_000);
  await visit();
  expect((await rows()).get(over)).toMatchObject({ lastError: 'refused by the sender', payload: { to: MAIL.to } });
  clock.advance(120_000);
  await visit();
  const after = await rows();
  expect(JSON.stringify(after.get(over))).not.toMatch(/ada@|refused by/);
  expect(after.get(over)).toMatchObject({ status: 'failed', lastError: expect.stringContaining('14 days') });
  expect(after.get(waiting)).toMatchObject({ status: 'pending', payload: MAIL, lastError: 'over the limit' });
});

it('a scope from before the column gets it on opening, and its mail waits for the switch', async () => {
  const id = await ask();
  await host.settlePlatformRequest(t, s, id, { status: 'done' });
  await between(`DROP INDEX _substrat_platform_requests_mail; ALTER TABLE _substrat_platform_requests DROP COLUMN mail_due;
    UPDATE _substrat_platform_requests SET payload = '${JSON.stringify(MAIL)}' WHERE id = '${id}'`);
  clock.advance(30 * DAY);
  await visit();
  await visit('count');
  expect((await rows()).get(id)?.payload).toEqual(MAIL);
  await visit('clear');
  expect(JSON.stringify((await rows()).get(id))).not.toMatch(/ada@|capability/);
});

it('a mail settled by an older version after a rollback counts as stored', async () => {
  // An older version leaves the mark empty on what it settles.
  const id = await ask();
  await between(`UPDATE _substrat_platform_requests SET status = 'done', settled_at = '${START}' WHERE id = '${id}'`);
  await visit('count');
  expect((await rows()).get(id)?.payload).toEqual(MAIL);
  await visit('clear');
  expect((await rows()).get(id)?.payload).not.toHaveProperty('subject');
});

it('a copy carries each mail\'s own days with it, and one from before the mark arrives as stored', async () => {
  const id = await ask();
  await host.settlePlatformRequest(t, s, id, { status: 'done' });
  const copy = scopeId.parse(ulid());
  await host.importScope(staff, { tenantId: t, scopeId: copy, vertical: 'clock-vertical' }, await host.admin.exportScope(staff, t, s));
  const mark = (scope: string) => {
    const db = new Database(join(dir, `${t}__${scope}.sqlite`), { readonly: true });
    try {
      return (db.prepare('SELECT mail_due FROM _substrat_platform_requests WHERE id = ?').get(id) as { mail_due: string | null }).mail_due;
    } finally {
      db.close();
    }
  };
  expect(mark(copy)).toBe(mark(s));
  expect(Date.parse(mark(s)!) - Date.parse((await rows()).get(id)!.settledAt!)).toBe(14 * DAY);
});

it('a visit whose mail step fails still answers its prune and records it, and changes no mail', async () => {
  const id = await ask();
  // Two of a kind: a prune keeps the newest.
  for (let i = 0; i < 2; i += 1) await (await host.getScope(anna, t, s)).invoke('test/emit-event');
  await host.settlePlatformRequest(t, s, id, { status: 'done' });
  await between(`UPDATE _substrat_outbox SET drained_at = '2026-01-01T00:00:00.000Z';
    CREATE TRIGGER mail_fault BEFORE UPDATE ON _substrat_platform_requests BEGIN SELECT RAISE(ABORT, 'a test fault'); END`);
  clock.advance(15 * DAY);
  const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect(await visit('clear')).toBe(1);
    expect(said).toHaveBeenCalledTimes(1);
  } finally {
    said.mockRestore();
  }
  expect((await host.admin.auditLog(staff, { tenantId: t, scopeId: s })).map((r) => r.action)).toContain('pruneEvents');
  expect((await rows()).get(id)?.payload).toMatchObject({ to: MAIL.to });
});
