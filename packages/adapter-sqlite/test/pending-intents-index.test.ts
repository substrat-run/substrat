/**
 * #4282, the pure host's half: the pending intents are read by a partial index, and a scope file from
 * before it gets the index when it is next opened. The Durable Object's half, with the rows each read
 * costs, is adapter-cloudflare's test of the same name.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { readPendingPlatformRequestPage, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { permMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const INDEX = '_substrat_platform_requests_pending';
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('a scope from before the index gets it when it opens, and the drain page reads by it (#4282)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-pending-index-'));
  dirs.push(dir);
  const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const host = new SqliteScopeHost({ dir, secretBox });
  host.registerModule(permMod);
  await host.admin.createTenant(staff, { id: t, slug: `pending-index-${ulid().toLowerCase()}`, name: 'Pending index' });
  await host.admin.grantEntitlement(staff, t, 'perm');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'perm-vertical' });
  await host.admin.activateScope(staff, t, s);
  await host.close();

  const file = join(dir, `${t}__${s}.sqlite`);
  const legacy = new Database(file);
  legacy.exec(`DROP INDEX IF EXISTS ${INDEX}`);
  legacy.close();
  const next = new SqliteScopeHost({ dir, secretBox });
  next.registerModule(permMod);
  await next.listPlatformRequestPage(t, s, null);
  await next.close();

  const db = new Database(file, { readonly: true });
  try {
    const plans: string[] = [];
    readPendingPlatformRequestPage((sql, ...params) => {
      plans.push((db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail).join(' | '));
      // One pending row, so the page goes on to read its rows as well.
      return sql.includes('COUNT(*)') ? [{ c: 1 }] : [{ r: 1, b: 1 }];
    }, null);
    expect(plans).toHaveLength(3);
    for (const plan of plans) {
      expect(plan).toContain(INDEX);
      expect(plan).not.toMatch(/TEMP B-TREE/);
    }
  } finally {
    db.close();
  }
});
