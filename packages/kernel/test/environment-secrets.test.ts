// D-83 (#3530): the cap on a named environment's own settings counts plain and secret together. Planted
// rows rather than 64 writes; everything else a write does is held through both hosts (`appEnvironmentsContractSuite`).
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { ENVIRONMENT_SETTINGS_MAX, tenantId } from '@substrat-run/contracts';
import { APP_ENVIRONMENTS_DDL, ENVIRONMENT_SECRETS_DDL, setEnvironmentSecretIn, setEnvironmentSettingIn, ulid, type SwitchSql } from '../src/index.js';

const db = new DatabaseSync(':memory:');
afterEach(() => db.close());

it('counts plain and secret settings together towards the one cap, and still replaces a held key', () => {
  db.exec(`${APP_ENVIRONMENTS_DDL} ${ENVIRONMENT_SECRETS_DDL}
    ALTER TABLE app_environments ADD COLUMN settings TEXT;
    CREATE TABLE scopes (scope_id TEXT, tenant_id TEXT, vertical TEXT, kind TEXT, slug TEXT, forked_from TEXT, status TEXT, expires_at TEXT);`);
  const sql: SwitchSql = {
    all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
    run: (q, ...p) => void db.prepare(q).run(...p),
  };
  const input = { tenantId: tenantId.parse(ulid()), vertical: 'acme/crm', name: 'staging' };
  const sealed = { keyId: 'k', ciphertext: 'c' };
  const half = ENVIRONMENT_SETTINGS_MAX / 2;
  const plain = Object.fromEntries(Array.from({ length: half }, (_, i) => [`PLAIN_${i}`, 'x']));
  sql.run('INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by, settings) VALUES (?, ?, ?, ?, ?, ?)',
    input.tenantId, input.vertical, input.name, 'now', 'staff', JSON.stringify(plain));
  for (let i = 0; i < half; i += 1) {
    sql.run('INSERT INTO environment_secrets VALUES (?, ?, ?, ?, ?, ?, ?)', input.tenantId, input.vertical, input.name, `SECRET_${i}`, 'k', 'c', 'now');
  }

  expect(() => setEnvironmentSettingIn(sql, input, 'ONE_MORE', 'x')).toThrow(/already holds 64/);
  expect(() => setEnvironmentSecretIn(sql, input, 'ONE_MORE', sealed, 'now')).toThrow(/already holds 64/);
  expect(setEnvironmentSecretIn(sql, input, 'PLAIN_0', sealed, 'now')).toMatchObject({ changed: true, had: true, hadSecret: false });
  expect(setEnvironmentSettingIn(sql, input, 'SECRET_0', 'x')).toMatchObject({ changed: true, had: true, hadSecret: true });
});
