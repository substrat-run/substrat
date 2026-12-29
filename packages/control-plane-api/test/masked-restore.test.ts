import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox, assertAllowed, type OperationHandler, undeclaredOperations, uploadedFileAccept } from '@substrat-run/kernel';
import {
  MASKED_DUMP_TABLE, MASKED_RESTORE_REFUSAL, isMaskedDump, moduleManifest, permissionKey, z, defineEntities, manifestEntities,
  platformActorId, principalId, scopeId, tenantId, type ScopeDump, type ScopeDumpTable, type ScopeId,
} from '@substrat-run/contracts';
import { createControlPlaneApi, createPseudonymizer, DEV_ACTOR_HEADER, maskDump, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { kindOf } from '../src/pseudonymize.js';

/**
 * A masked export keeps what the platform itself wrote, says that it is masked, and does not
 * replace a live app's data.
 */
const WRITE = permissionKey.parse('people:write');
const entities = defineEntities({ pperson: { table: 'p_people', fields: z.object({ id: z.string(), name: z.string() }) } });

const people: Parameters<SqliteScopeHost['registerModule']>[0] = {
  manifest: moduleManifest.parse({
    id: '@test/masked-people', version: '1.0.0', kernelContract: '^0.0.1', permissions: [{ key: WRITE, description: 'write' }],
    events: { emits: [], consumes: [] }, migrations: { journalDir: './m', compatibleFrom: '1.0.0' }, entitlementKey: 'people',
    ...manifestEntities(entities, {}),
  }),
  migrations: [{ version: '0001', sql: 'CREATE TABLE p_people (id TEXT PRIMARY KEY, name TEXT NOT NULL)' }],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'people/add': (async (ctx, i: { name: string }) => {
      assertAllowed(await ctx.check(WRITE));
      ctx.sql.exec('INSERT INTO p_people (id, name) VALUES (?, ?)', [ulid(), i.name]);
    }) as OperationHandler<never, unknown>,
  }),
};

describe('a masked export and the restore doors', () => {
  const dir = mkdtempSync(join(tmpdir(), 'masked-restore-'));
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const live = scopeId.parse(ulid());
  // Two people in one role: masked seats would collide on the tuples' key.
  const owners = [principalId.parse(ulid()), principalId.parse(ulid())];
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(9)) });
  host.registerModule(people);
  const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const exportMasked = async (s: ScopeId) =>
    (await (await api.request(`/tenants/${t}/scopes/${s}/export`, { headers })).json()) as ScopeDump;
  const restore = (s: ScopeId, dump: ScopeDump) =>
    api.request(`/tenants/${t}/scopes/${s}/restore`, { method: 'POST', headers, body: JSON.stringify(dump) });
  const add = async (s: ScopeId, who = owners[0]!) =>
    (await host.getScope(who, t, s)).invoke('people/add', { name: 'Pat Person' });
  const lastRestore = async (s: ScopeId) =>
    (await host.admin.auditLog(staff, { scopeId: s, action: 'restoreScope' })).at(-1)!.after;
  const rowsOf = async (s: ScopeId, table: string) =>
    (await host.admin.exportScope(staff, t, s)).tables.find((x) => x.name === table)?.rows;

  beforeAll(async () => {
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'people');
    await host.provisionScope(staff, { tenantId: t, scopeId: live });
    await host.admin.activateScope(staff, t, live);
    await host.admin.defineRole(staff, t, { key: 'owner', permissions: [WRITE], source: 'vertical' });
    for (const principalId of owners) {
      await host.admin.assignRole(staff, { principalId, roleKey: 'owner', node: { tenantId: t, scopeId: live } });
    }
    await add(live);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps seats and table names, masks people, and marks the file', async () => {
    const real = await host.admin.exportScope(staff, t, live);
    const masked = await exportMasked(live);
    const rows = (d: ScopeDump, name: string) => d.tables.find((x) => x.name === name)?.rows;
    for (const table of ['_substrat_tuples', '_substrat_table_owners']) expect(rows(masked, table)).toEqual(rows(real, table));
    expect(JSON.stringify(rows(masked, 'p_people'))).not.toContain('Pat Person');
    expect(rows(masked, MASKED_DUMP_TABLE)).toEqual([[1]]);
  });

  it('keeps every platform column in the dump that the name rule would otherwise claim', async () => {
    const kept = [
      '_substrat_tuples.subject', '_substrat_idempotency.subject', '_substrat_switch_fences.subject',
      '_substrat_outbox.subject_id', '_substrat_job_runs.subject_id', '_substrat_table_owners.table_name',
      '_substrat_platform_requests.mail_due',
    ];
    const claimed = (await host.admin.exportScope(staff, t, live)).tables
      .filter((table) => table.name.startsWith('_substrat_'))
      .flatMap((table) => table.columns.filter((c) => kindOf(c)).map((c) => `${table.name}.${c}`));
    expect(claimed.filter((c) => !kept.includes(c))).toEqual([]);
  });

  it('keeps when a settled mail is due, and masks anything else there', async () => {
    const kept = ['2026-12-01T10:00:00.000Z', 'done', 'unreadable'];
    const [requests] = await maskDump(
      [{ name: '_substrat_platform_requests', ddl: '', columns: ['mail_due'], rows: [...kept, 'pat@real.test'].map((x) => [x]) }],
      await createPseudonymizer('salt'),
    );
    expect(requests!.rows.map((r) => r[0])).toEqual([...kept, '[masked]']);
  });

  it('refuses a masked file over the live app, before anything is written', async () => {
    const before = await rowsOf(live, 'p_people');
    const res = await restore(live, await exportMasked(live));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ detail: MASKED_RESTORE_REFUSAL });
    expect(await rowsOf(live, 'p_people')).toEqual(before);
  });

  it('refuses it into a new, empty app too', async () => {
    const empty = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: empty });
    await host.admin.activateScope(staff, t, empty);
    expect((await restore(empty, await exportMasked(live))).status).toBe(422);
  });

  it('refuses a file from before the mark, with no word on it and every seat [masked]', async () => {
    const { tables, masked: _, ...dump } = (await exportMasked(live)) as ScopeDump & { masked: boolean };
    const old: ScopeDumpTable[] = tables
      .filter((x) => x.name !== MASKED_DUMP_TABLE)
      // One seat, as the mask wrote it then: two could not be loaded at all.
      .map((x) => (x.name === '_substrat_tuples' ? { ...x, rows: [['[masked]', ...x.rows[0]!.slice(1)]] } : x));
    expect((await restore(live, { ...dump, tables: old })).status).toBe(422);
    await add(live);
  });

  it.each([['saying it is full', false], ['with no word on it', undefined]])(
    'takes a full file with one dead seat back over the live app, %s',
    async (_, word) => {
      const full = await host.admin.exportScope(staff, t, live);
      const dead = full.tables.map((x) =>
        x.name === '_substrat_tuples' ? { ...x, rows: [...x.rows, ['[masked]', ...x.rows[0]!.slice(1)]] } : x);
      expect((await restore(live, { ...full, tables: dead, ...(word === undefined ? {} : { masked: word }) })).status).toBe(200);
      expect(await lastRestore(live)).toMatchObject({ masked: false });
      expect((await restore(live, full)).status).toBe(200);
    },
  );

  it('reads the file’s own word for it, and the copy it loads into carries the mark from then on', async () => {
    const full = await host.admin.exportScope(staff, t, live);
    const old = { ...full, tables: full.tables.filter((x) => x.name !== '_substrat_tuples'), masked: true } as ScopeDump;
    expect((await restore(live, old)).status).toBe(422);
    const copy = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: copy, forkedFrom: live });
    await host.admin.activateScope(staff, t, copy);
    expect((await restore(copy, old)).status).toBe(200);
    expect(await rowsOf(copy, MASKED_DUMP_TABLE)).toEqual([[1]]);
    // A full file over the marked copy: the mark goes, and is not named as something left behind.
    expect((await restore(copy, full)).status).toBe(200);
    expect(JSON.stringify(await lastRestore(copy))).not.toContain(MASKED_DUMP_TABLE);
  });

  it('loads into a fork, whose own export is refused over the live app too', async () => {
    const copy = await host.snapshotScope(staff, t, live, {});
    const loaded = await restore(copy, await exportMasked(live));
    expect(loaded.status, await loaded.clone().text()).toBe(200);
    expect(await rowsOf(copy, MASKED_DUMP_TABLE)).toEqual([[1]]);
    expect(await lastRestore(copy)).toMatchObject({ loadedFrom: 'file', masked: true });
    const full = await host.admin.exportScope(staff, t, copy);
    expect((await restore(live, full)).status).toBe(422);
  });

  it('loads into a named environment, which is a preview’s scope', async () => {
    const environment = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: environment, kind: 'preview' });
    await host.admin.activateScope(staff, t, environment);
    const loaded = await restore(environment, await exportMasked(live));
    expect(loaded.status, await loaded.clone().text()).toBe(200);
  });

  it('loads into a local world, where the people in it can still act', async () => {
    const masked = await exportMasked(live);
    const localDir = mkdtempSync(join(tmpdir(), 'masked-local-'));
    const local = new SqliteScopeHost({ dir: localDir });
    local.registerModule(people);
    await local.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await local.admin.grantEntitlement(staff, t, 'people');
    await local.admin.defineRole(staff, t, { key: 'owner', permissions: [WRITE], source: 'vertical' });
    await local.provisionScope(staff, { tenantId: t, scopeId: live });
    await local.admin.activateScope(staff, t, live);
    // A masked file names none of the app's indexes, so it loads under the upload's reason.
    await local.restoreScope(staff, t, live, masked, { acceptSchemaLoss: uploadedFileAccept(masked.tables)! });
    await (await local.getScope(owners[1]!, t, live)).invoke('people/add', { name: 'Local' });
    await local.close();
    rmSync(localDir, { recursive: true, force: true });
  });

  it('a full export still goes back over the live app, and the row says it was not masked', async () => {
    const full = await host.admin.exportScope(staff, t, live);
    expect((await restore(live, full)).status).toBe(200);
    expect(await lastRestore(live)).toMatchObject({ loadedFrom: 'file', masked: false });
  });

  it('keeps every reference as it is, and masks a subject that is none', async () => {
    const kept = [
      `principal:${ulid()}`, 'system:@substrat-run/engine-absence', `vertical:todo@${ulid()}`,
      `list:${ulid()}`, 'contact:pat@real.test', 'contact:Pat Person',
    ];
    const [tuples] = await maskDump(
      [{ name: '_substrat_tuples', ddl: '', columns: ['subject'], rows: [...kept, 'pat@real.test'].map((x) => [x]) }],
      await createPseudonymizer('salt'),
    );
    expect(tuples!.rows.map((r) => r[0])).toEqual([...kept, '[masked]']);
  });

  it('a file with no seats and no mark is not a masked copy', () => {
    expect(isMaskedDump([{ name: 'p_people', columns: ['name'], rows: [['[masked]']] }])).toBe(false);
  });
});
