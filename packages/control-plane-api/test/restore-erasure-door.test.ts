import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox, type OperationHandler, undeclaredOperations, UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { erasureMod, erasureOtherMod } from '@substrat-run/contract-tests';
import { z, dataSubjectId, defineEntities, manifestEntities, moduleManifest, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { heldVersion } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * The restore door runs the recorded erasures again before the scope serves: a copy taken before a
 * person was erased, sent back to `POST /restore`, lands with that person still erased, in the
 * module's own rows and in the plaintext payload the copy carried, and the answer says so.
 */
const entities = defineEntities({
  pperson: {
    table: 'p_people',
    fields: z.object({ id: z.string(), name: z.string() }),
    erasable: ['name'],
    erasure: { subjects: ['id'] },
  },
});

describe('the restore door runs the recorded erasures again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'restore-erasure-door-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('a copy from before an erasure lands with the person still erased', async () => {
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(9)) });
    host.registerModule({
      manifest: moduleManifest.parse({
        id: '@test/door-people', version: '1.0.0', kernelContract: '^0.0.1', permissions: [],
        events: { emits: [{ type: 'people.noted', schemaVersion: 1 }], consumes: [] },
        migrations: { journalDir: './m', compatibleFrom: '1.0.0' }, entitlementKey: 'people',
        ...manifestEntities(entities, {}),
      }),
      migrations: [{ version: '0001', sql: 'CREATE TABLE p_people (id TEXT PRIMARY KEY, name TEXT NOT NULL)' }],
      ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
        'people/add': ((ctx, i: { id: string; name: string }) => {
          ctx.sql.exec('INSERT INTO p_people (id, name) VALUES (?, ?)', [i.id, i.name]);
          ctx.emit({ type: 'people.noted', schemaVersion: 1, entity: { entityType: 'pperson', entityId: i.id },
            piiClass: 'direct', subjectId: dataSubjectId.parse(i.id), payload: { name: i.name } });
        }) as OperationHandler<never, unknown>,
      }),
    });
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const who = ulid();
    await host.admin.createTenant(staff, { id: t, slug: 'door-co', name: 'Door' });
    await host.admin.grantEntitlement(staff, t, 'people');
    await host.provisionScope(staff, { tenantId: t, scopeId: s });
    await host.admin.activateScope(staff, t, s);
    await (await host.getScope(principalId.parse(ulid()), t, s)).invoke('people/add', { id: who, name: 'Erased Person' });

    const held = async () => {
      const d = await host.admin.exportScope(staff, t, s);
      const people = d.tables.find((x) => x.name === 'p_people')!;
      const out = d.tables.find((x) => x.name === '_substrat_outbox')!;
      return {
        name: people.rows[0]?.[people.columns.indexOf('name')],
        payload: out.rows.find((r) => r[out.columns.indexOf('subject_id')] === who)?.[out.columns.indexOf('payload')] ?? null,
      };
    };

    // The copy an export or a backup's GET hands out: opened, so its payloads are plaintext.
    const before = await host.admin.exportScope(staff, t, s);
    await host.admin.shredSubject(staff, t, s, dataSubjectId.parse(who));

    const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
    const res = await api.request(`/tenants/${t}/scopes/${s}/restore`, {
      method: 'POST',
      headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
      body: JSON.stringify(before),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ erasuresReapplied: 1 });
    expect(await held()).toEqual({ name: '', payload: null });
    await host.close();
  });

  it('a re-run that cannot finish says so on the receipt and in one ops-failure entry, with ids only', async () => {
    const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(9)) });
    host.registerModule(erasureMod);
    host.registerModule(erasureOtherMod);
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const who = ulid();
    await host.admin.createTenant(staff, { id: t, slug: 'door-bomb', name: 'Door bomb' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
    await host.admin.activateScope(staff, t, s);
    const put = async (sql: string, params: string[]) =>
      (await host.getScope(principalId.parse(ulid()), t, s)).invoke('erasure/put', { sql, params });
    await put('INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', [who, 'p@example.test', 'Pat Person']);
    // Its erasure hook throws for this subject, so the copy cannot be erased again.
    await put('INSERT INTO er_bombs (subject, kind) VALUES (?, ?)', [who, 'throw']);
    const poisoned = await host.admin.exportScope(staff, t, s);
    await put('DELETE FROM er_bombs WHERE subject = ?', [who]);
    await host.admin.shredSubject(staff, t, s, dataSubjectId.parse(who));

    const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
    const res = await api.request(`/tenants/${t}/scopes/${s}/restore`, {
      method: 'POST',
      headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
      body: JSON.stringify(poisoned),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ incomplete: true });
    const entries = (await host.admin.listOpsFailures(staff, { tenantId: t })).filter((e) => e.operation === 'restore.erasure');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ tenantId: t, scopeId: s, status: 503 });
    expect(JSON.stringify(entries[0])).not.toContain(who);
    // The cause as the scope named it, a code or a class: never the hook's own message.
    expect(entries[0]!.message).toMatch(/\(cause: [A-Za-z][A-Za-z0-9_]*\)$/);
    expect(JSON.stringify(entries[0])).not.toContain('half-way');
    expect(JSON.stringify(await host.admin.listOpsFailures(staff, { tenantId: t }))).not.toContain('half-way');
    await host.close();
  });

  it('a deployment whose re-run cannot finish is recorded once, where its load ends', async () => {
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(9)) });
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const slug = 'door-hosted';
    const versionId = ulid();
    const asked: unknown[] = [];
    // The deployment took the owed list and could not finish it: its erasure hook throws.
    const deployment = {
      ...NO_SERVICE_ACCOUNTS,
      loadMarker: async () => ({ loadStamp: null, revision: null }),
      restoreScope: async (_t: string, _s: string, tables: unknown[], opts?: { owedErasures?: readonly string[] }) => {
        asked.push(opts?.owedErasures);
        return { tables: tables.length, erasuresOwed: opts?.owedErasures?.length ?? 0, erasureIncomplete: true, erasureFailure: 'TypeError' };
      },
    } as unknown as VerticalClient;
    await host.admin.createTenant(staff, { id: t, slug: 'door-hosted-co', name: 'Door hosted' });
    await host.admin.registerVertical(staff, { slug, name: 'Door hosted', source: 'cli', ownerTenant: t });
    await host.admin.publishVersion(staff, await heldVersion({
      id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-${versionId.toLowerCase()}`,
    }));
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.bindScopeVersion(staff, t, s, versionId);
    await host.admin.activateScope(staff, t, s);
    const dump = await host.admin.exportScope(staff, t, s);
    const who = ulid();
    await host.admin.shredSubject(staff, t, s, dataSubjectId.parse(who));

    const api = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVerticalVersion: async (v: string, id: string) => (v === slug && id === versionId ? deployment : undefined),
      resolveVerticalRef: async () => deployment,
    });
    const res = await api.request(`/tenants/${t}/scopes/${s}/restore`, {
      method: 'POST',
      headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
      body: JSON.stringify(dump),
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(asked).toEqual([[who]]);
    expect(await res.json()).toMatchObject({ incomplete: true });
    const entries = (await host.admin.listOpsFailures(staff, { tenantId: t })).filter((e) => e.operation === 'restore.erasure');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ tenantId: t, scopeId: s, status: 503, message: expect.stringContaining('(cause: TypeError)') });
    await host.close();
  });
});
