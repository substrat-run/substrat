/**
 * The pure host's half of adapter-cloudflare's test of the same name: a directory file from before the
 * index gets it when it is next opened, and the statement `listOpsFailures` builds is planned on it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { platformActorId, scopeId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const INDEX = '_substrat_ops_failures_scope';
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('a directory from before the index gets it when it opens, and the read by scope and operation uses it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-ops-failures-index-'));
  dirs.push(dir);
  const open = () => new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  await open().close();
  const file = join(dir, '_directory.sqlite');
  const legacy = new Database(file, { fileMustExist: true });
  legacy.exec(`DROP INDEX ${INDEX}`);
  legacy.close();

  const host = open();
  const prepare = vi.spyOn(Database.prototype, 'prepare');
  await host.admin.listOpsFailures(platformActorId.parse(ulid()), {
    scopeId: scopeId.parse(ulid()), operation: 'sweep.event-drain', since: '2026-12-16T00:00:00.000Z', limit: 1,
  });
  const asked = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.startsWith('SELECT * FROM _substrat_ops_failures'));
  vi.restoreAllMocks();
  await host.close();
  expect(asked).toHaveLength(1);

  const db = new Database(file, { readonly: true });
  try {
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${asked[0]}`).all('s', 'o', 'a', 1) as { detail: string }[]).map((r) => r.detail).join(' | ');
    expect(plan).toContain(INDEX);
    expect(plan).not.toContain('TEMP B-TREE');
  } finally {
    db.close();
  }
});
