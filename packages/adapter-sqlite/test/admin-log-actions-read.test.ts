/** The pure host's half of adapter-cloudflare's admin-log-paged-reads test: the statement `auditLog` sends for a list of actions. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { AUDITED_CHANGE_ACTIONS, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('a read of the audited actions seeks the action index, and one a tenant narrows seeks the tenant index', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-admin-log-actions-'));
  dirs.push(dir);
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  const staff = platformActorId.parse(ulid());
  const prepare = vi.spyOn(Database.prototype, 'prepare');
  await host.admin.auditLog(staff, { action: [...AUDITED_CHANGE_ACTIONS], limit: 50 });
  await host.admin.auditLog(staff, { tenantId: tenantId.parse(ulid()), action: 'grant', limit: 50 });
  const asked = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.startsWith('SELECT * FROM _substrat_admin_log'));
  vi.restoreAllMocks();
  await host.close();
  expect(asked).toHaveLength(2);

  const db = new Database(join(dir, '_directory.sqlite'), { readonly: true });
  try {
    const plan = (sql: string, ...params: unknown[]) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail).join(' | ');
    expect(plan(asked[0]!, 50)).toContain('_substrat_admin_log_action (action=?)');
    expect(plan(asked[1]!, 't', 50)).toContain('_substrat_admin_log_tenant (tenant_id=?)');
    for (const sql of asked) expect(sql).not.toContain('json_each');
  } finally {
    db.close();
  }
});
