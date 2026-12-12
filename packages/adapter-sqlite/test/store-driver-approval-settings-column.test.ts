import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { platformActorId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

/**
 * D-100's `settings` column on a directory whose approvals predate it. A fresh directory gets the
 * column from the kernel's DDL, so only a directory put back to its older shape shows the
 * `ensureColumn` is there: without it every approval read fails on the missing column. The older
 * approval reads as recording no settings fact, and a new one records its list.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('a directory whose approvals predate the settings column gains it, and its older approval records no settings fact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-approval-settings-'));
  dirs.push(dir);
  const staff = platformActorId.parse(ulid());
  const approval = {
    reason: 'Reviewed', sourceReferences: [], isolationReview: {}, schema: 1, className: 'Store', operations: ['read'],
  };
  const [older, newer] = ['a'.repeat(64), 'b'.repeat(64)];

  const first = new SqliteScopeHost({ dir });
  for (const sha256 of [older, newer]) await first.admin.recordStoreDriverRelease(staff, { driver: 'graph', sha256, sourceCommit: 'c'.repeat(40) });
  await first.admin.approveStoreDriverRelease(staff, { driver: 'graph', sha256: older, ...approval });
  await first.close();
  const db = new Database(join(dir, '_directory.sqlite'));
  try {
    db.exec('ALTER TABLE store_driver_approvals DROP COLUMN settings');
  } finally {
    db.close();
  }

  const reopened = new SqliteScopeHost({ dir });
  try {
    await reopened.admin.approveStoreDriverRelease(staff, { driver: 'graph', sha256: newer, ...approval, settings: ['index'] });
    expect((await reopened.admin.storeDriverApprovals(staff, 'graph')).map((a) => [a.sha256, a.settings])).toEqual([[older, null], [newer, ['index']]]);
  } finally {
    await reopened.close();
  }
});
