/**
 * Whether a scope holds a tuple that expires later is read from `_substrat_tuples_expires`, on a new scope
 * and on one built before the index existed, which gets it the next time a host opens it. The Durable Object
 * half, which counts the rows, is adapter-cloudflare's `expiring-tuples-index.test.ts`.
 *
 * Harness code: the scope's file is opened directly, as `shape-marker-index.test.ts` does.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { permMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';
import { expiresAfter, watchConnection } from '../src/read-signals.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The answer, and the plan of every statement it sent. */
function asked(file: string) {
  const db = new Database(file);
  try {
    const plans: string[] = [];
    const seen = new Proxy(db, {
      get(target, prop) {
        if (prop !== 'prepare') return Reflect.get(target, prop, target) as unknown;
        return (source: string) => {
          plans.push(...(target.prepare(`EXPLAIN QUERY PLAN ${source}`).all('') as { detail: string }[]).map((r) => r.detail));
          return target.prepare(source);
        };
      },
    });
    const answer = expiresAfter(watchConnection(db, '', { wrote: () => undefined, recording: () => null }), seen, '', new Set(['_substrat_tuples']), '2026-06-01T00:00:00.000Z');
    return { answer, plans };
  } finally {
    db.close();
  }
}

it('reads the tuples that expire on their own index, on a new scope and on one built before it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-expiring-'));
  dirs.push(dir);
  const [staff, t, s] = [platformActorId.parse(ulid()), tenantId.parse(ulid()), scopeId.parse(ulid())];
  const open = () => {
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    host.registerModule(permMod);
    return host;
  };
  const first = open();
  await first.admin.createTenant(staff, { id: t, slug: `expiring-${ulid().toLowerCase()}`, name: 'Expiring' });
  await first.admin.grantEntitlement(staff, t, 'perm');
  await first.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'perm-vertical' });
  await first.admin.activateScope(staff, t, s);
  first.close();
  const file = join(dir, `${t}__${s}.sqlite`);
  const onIndex = [expect.stringMatching(/^SEARCH _substrat_tuples USING (COVERING )?INDEX _substrat_tuples_expires \(expires_at>\?\)$/)];
  expect(asked(file)).toEqual({ answer: false, plans: onIndex });

  const db = new Database(file);
  db.prepare(`INSERT INTO _substrat_tuples (subject, relation, object, expires_at) VALUES ('principal:a', 'granted:perm:x', 'thing:1', ?)`).run('2026-07-01T00:00:00.000Z');
  db.exec('DROP INDEX _substrat_tuples_expires');
  db.close();
  expect(asked(file)).toEqual({ answer: true, plans: [expect.stringMatching(/^SCAN _substrat_tuples$/)] });

  const again = open();
  await again.getScope(principalId.parse(ulid()), t, s);
  again.close();
  expect(asked(file)).toEqual({ answer: true, plans: onIndex });
});
