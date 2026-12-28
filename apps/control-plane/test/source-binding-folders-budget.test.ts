/**
 * #4315 (rfc §25): the rows one read of a connection's bound folders writes, per table, counted as a Durable
 * Object counts them, index entries included (`tools/vitest/rows-written.mjs`), in every object the read
 * reaches. It reads the connection's stored state alone (its bindings, its folders' choices and its credential
 * generation) and wakes no scope; the one more read is whether the connector takes uploads, off the app's serving
 * version, so the only rows it writes are the access-log rows of the directory reads that find the connection and
 * that version. The page asks only when a person opens the connection, never on idle.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { connectionTakesUploads, listSourceBindingFolders, verticalConnectorReadsOf } from '@substrat-run/control-plane-api';
import {
  connectionId,
  platformActorId,
  scopeId,
  sourceBindingModeKey,
  tenantId,
  verticalConnectorBindingKey,
  verticalConnectorDeclaration,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { secretBoxFor } from '../src/secret-box.js';
import { warmControlPlane } from './do-warmup.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const staff = platformActorId.parse(ulid());
const PROVIDER = 'acme.files';
const nowhere = { hosts: [] };
const signed = { as: 'sigv4' } as const;
/** A storage connector that takes uploads: an upload, and a presign naming its signing key. */
const files = verticalConnectorDeclaration.parse({
  provider: PROVIDER,
  label: 'Files',
  description: '',
  fields: [
    { key: 'read', label: 'Read key', secret: true, sentTo: nowhere },
    { key: 'id', label: 'Key id', secret: true, sentTo: nowhere, injectAs: signed },
    { key: 'key', label: 'Key', secret: true, sentTo: nowhere, injectAs: signed },
    { key: 'zone', label: 'Zone', secret: false },
  ],
  grants: [],
  events: [],
  sweeps: false,
  binds: true,
  dispatches: false,
  presign: { scheme: 's3-sigv4', urlStyle: 'path', signing: { accessKeyId: 'id', secretAccessKey: 'key', region: 'zone' } },
  upload: {
    limits: { singlePutMaxBytes: 1 << 30, partMinBytes: 5 << 20, partMaxBytes: 1 << 30, maxParts: 100, maxObjectBytes: 1 << 30, uniformParts: false },
    conditionalCreate: true,
  },
});
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBoxFor(env) });
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});

it("one read of a connection's bound folders writes only access-log rows, and wakes no scope", async () => {
  const t = tenantId.parse(ulid());
  const conn = connectionId.parse(ulid());
  const h = host();
  const slug = `files-${ulid().toLowerCase()}`;
  const v = ulid();
  await h.admin.registerVertical(staff, { slug, name: 'Files', source: 'cli' });
  await h.admin.publishVersion(staff, {
    id: v, verticalSlug: slug, version: `1.0.${v.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
    deploymentRef: `${slug}-v`, manifestJson: JSON.stringify({ connectors: [files] }),
  });
  await h.admin.setVerticalServing(staff, slug, { versionId: v, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
  await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await h.admin.createConnection(staff, { id: conn, tenantId: t, vertical: slug, provider: PROVIDER, label: 'Archive', secret: { read: 'r', id: 'i', key: 'k', zone: 'z' } });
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

  const from = await runInDurableObject(directory(), (_i, state) =>
    (state.storage.sql.exec('SELECT max(id) AS id FROM _substrat_access_log').one() as { id: string | null }).id ?? '');
  const rows = countRowsWritten(() => storage);
  let listed: Awaited<ReturnType<typeof listSourceBindingFolders>>;
  try {
    listed = await listSourceBindingFolders(h, staff, { tenantId: t, connectionId: conn }, {
      takesUploads: (c) => connectionTakesUploads(verticalConnectorReadsOf(h, staff), c),
    });
  } finally {
    rows.stop();
  }
  expect(listed.takesUploads).toBe(true);
  expect(listed.folders.map((f) => f.mode)).toEqual(['read-write', 'read-write', 'read-write']);
  const written = rows.total();
  // One access-log row per audited read, three rows with its index entries: the connection, the serving pointer
  // and the version. The version's connectors are read unaudited.
  const methods = await runInDurableObject(directory(), (_i, state) =>
    state.storage.sql.exec('SELECT method FROM _substrat_access_log WHERE id > ? ORDER BY id', from).toArray().map((r) => String(r.method)));
  expect(methods).toEqual(['listConnections', 'verticalServing', 'getVersion']);
  expect(written, `rows written per table: ${JSON.stringify(written)}`).toEqual({ 'control-plane:_substrat_access_log': 9 });
});
