/**
 * A restore into a scope the load will owe an erasure for moves the scope's erasure epoch once, BEFORE the load, on the
 * Durable Object host: a refused move refuses the restore with nothing loaded, and a restore owing nothing moves nothing.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { UNSAFE_allowAllChecker, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { erasureMod } from '@substrat-run/contract-tests';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

it('moves the epoch once before a load that owes an erasure, refuses the load when the move is refused, and moves nothing when none is owed', async () => {
  const host = new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    checker: UNSAFE_allowAllChecker,
  });
  host.registerModule(erasureMod);
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const who = dataSubjectId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `epoch-${t.toLowerCase()}`, name: 'Epoch' });
  await host.admin.grantEntitlement(staff, t, 'erasure');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
  await host.admin.activateScope(staff, t, s);
  const scope = async () => host.getScope(principalId.parse(ulid()), t, s);
  await (await scope()).invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
  const before = await host.admin.exportScope(staff, t, s);
  const directory = (run: string) =>
    runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_instance, state) => void state.storage.sql.exec(run));
  const read = async () => (await scope()).invoke<{ email: string | null }[]>('erasure/read', { sql: 'SELECT email FROM er_people WHERE id = ?', params: [who] });

  // Nothing erased yet: the load owes nothing, so the epoch stays.
  const e0 = await host.admin.scopeErasureEpoch(staff, t, s);
  await host.restoreScope(staff, t, s, before);
  expect(await host.admin.scopeErasureEpoch(staff, t, s)).toBe(e0);

  await host.admin.shredSubject(staff, t, s, who);
  const erased = await host.admin.scopeErasureEpoch(staff, t, s);

  // The move is refused: the restore is refused, the epoch stays and the load never ran.
  await directory("CREATE TRIGGER stop_bump BEFORE UPDATE OF erasure_epoch ON scopes BEGIN SELECT RAISE(ABORT, 'stopped'); END");
  await expect(host.restoreScope(staff, t, s, before)).rejects.toThrow();
  await directory('DROP TRIGGER stop_bump');
  expect(await host.admin.scopeErasureEpoch(staff, t, s)).toBe(erased);
  expect(await read()).toEqual([{ email: null }]);

  // The load owes the erasure: the epoch moved once, before it, and the person is erased again.
  await host.restoreScope(staff, t, s, before);
  expect(await host.admin.scopeErasureEpoch(staff, t, s)).toBe(erased + 1);
  expect(await read()).toEqual([{ email: null }]);
  await host.close();
}, 30_000);
