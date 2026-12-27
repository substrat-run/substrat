/**
 * #4315 (rfc §25): the rows one read of a connection's bound folders writes, per table, counted as a Durable
 * Object counts them, index entries included (`tools/vitest/rows-written.mjs`), in every object the read
 * reaches. It reads the connection's stored state alone (its bindings, its folders' choices and its credential
 * generation) and wakes no scope, so the only row it writes is the access-log row of the one connection read
 * that finds the connection. The page asks only when a person opens the connection, never on idle.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { listSourceBindingFolders } from '@substrat-run/control-plane-api';
import { connectionId, platformActorId, scopeId, sourceBindingModeKey, tenantId, verticalConnectorBindingKey } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { secretBoxFor } from '../src/secret-box.js';
import { warmControlPlane } from './do-warmup.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const staff = platformActorId.parse(ulid());
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBoxFor(env) });
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});

it("one read of a connection's bound folders writes only its access-log row, and wakes no scope", async () => {
  const t = tenantId.parse(ulid());
  const conn = connectionId.parse(ulid());
  const h = host();
  await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await h.admin.createConnection(staff, { id: conn, tenantId: t, vertical: 'files', provider: 'acme.files', label: 'Archive', secret: { apiKey: 'synthetic' } });
  const boundAt = new Date().toISOString();
  for (let i = 0; i < 3; i++) {
    const s = scopeId.parse(ulid());
    const options = { fileSourceRoot: { bucket: 'archive', prefix: `clients/${i}` } };
    await h.admin.putConnectorState(conn, verticalConnectorBindingKey(s), { scopeId: s, operation: 'files/land', permission: 'files:land', options, declared: options, boundAt }, { tenantId: t });
    await h.admin.putConnectorState(conn, sourceBindingModeKey(s), { mode: 'read-write', boundAt, setAt: boundAt }, { tenantId: t });
  }
  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(directory(), (_i, state) => {
    storage = state.storage as never;
  });

  const rows = countRowsWritten(() => storage);
  let listed: Awaited<ReturnType<typeof listSourceBindingFolders>>;
  try {
    listed = await listSourceBindingFolders(h, staff, { tenantId: t, connectionId: conn });
  } finally {
    rows.stop();
  }
  expect(listed.folders.map((f) => f.mode)).toEqual(['read-write', 'read-write', 'read-write']);
  const written = rows.total();
  expect(written, `rows written per table: ${JSON.stringify(written)}`).toEqual({ 'control-plane:_substrat_access_log': 3 });
});
