import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { DirectoryRegistryDO } from '../src/directory-objects.js';

/**
 * K-68: a registry object built before an approval recorded a release's foundation (#3175) or its
 * settings (D-100) gains both columns when new code constructs it over that storage, as a deploy
 * does. Without them the directory's dual-write of every approval row would be parked.
 */
describe('a registry object whose store-driver approvals predate the foundation and settings columns', () => {
  it('gains both when it is constructed again', async () => {
    const stub = env.DIRECTORY_REGISTRY.get(env.DIRECTORY_REGISTRY.idFromName(`approval-columns-${ulid()}`));
    const seen = await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const shape = () => (sql.exec("SELECT sql FROM sqlite_master WHERE name = 'store_driver_approvals'").one() as { sql: string }).sql;
      sql.exec('ALTER TABLE store_driver_approvals DROP COLUMN settings');
      sql.exec('ALTER TABLE store_driver_approvals DROP COLUMN foundation');
      const before = shape();
      new DirectoryRegistryDO(state, env);
      return { before, after: shape() };
    });
    expect(seen.before).not.toMatch(/\bsettings\b|\bfoundation\b/);
    expect(seen.after).toMatch(/\bfoundation INTEGER\b/);
    expect(seen.after).toMatch(/\bsettings TEXT\b/);
  });
});
