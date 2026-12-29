import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox, type OperationHandler, undeclaredOperations } from '@substrat-run/kernel';
import {
  connectionId, moduleId, moduleManifest, permissionKey, platformActorId, principalId, scopeId, tenantId, type ScopeDump,
} from '@substrat-run/contracts';
import { createControlPlaneApi, createPseudonymizer, DEV_ACTOR_HEADER, maskDump, UNSAFE_devPlatformActorAuth } from '../src/index.js';

/** A masked export carries no stored answer and no job record, whatever their columns are called. */
const MOD = moduleId.parse('@test/masked-stored');
const who = { name: 'Zelda Quartz', address: 'Kopparbacken 17', email: 'zelda.quartz@realmail.test' };

const stored: Parameters<SqliteScopeHost['registerModule']>[0] = {
  manifest: moduleManifest.parse({
    id: MOD, version: '1.0.0', kernelContract: '^0.0.1',
    permissions: [{ key: permissionKey.parse('stored:read'), description: 'read' }],
    events: { emits: [], consumes: [] }, migrations: { journalDir: './m', compatibleFrom: '1.0.0' },
    entitlementKey: 'stored', attachmentTargets: [],
  }),
  migrations: [],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'stored/find': (async () => who) as OperationHandler<never, unknown>,
  }),
};

describe('a masked export and stored results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'masked-stored-'));
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(9)) });
  host.registerModule(stored);
  // One step that answers, then one that fails: the run keeps both its memo and its error.
  host.registerJob(
    MOD,
    'mail',
    async (pass) => {
      await pass.step(`look-up:${who.email}`, () => who);
      await pass.step('send', () => {
        throw new Error(`no mailbox for ${who.name} <${who.email}>`);
      });
      return { done: true };
    },
    { maxAttempts: 1, baseDelayMs: 0 },
  );
  const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
  const headers = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const exported = async (query = '') =>
    (await (await api.request(`/tenants/${t}/scopes/${s}/export${query}`, { headers })).json()) as ScopeDump;

  beforeAll(async () => {
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'stored');
    await host.provisionScope(staff, { tenantId: t, scopeId: s });
    await host.admin.activateScope(staff, t, s);
    const stub = await host.getScope(principalId.parse(ulid()), t, s);
    await stub.invoke('stored/find', {}, { idempotencyKey: `find:${who.email}` });
    await host.startJobRun(t, s, { moduleId: MOD, job: 'mail', instance: who.email, payload: { to: who.email } });
    await host.runDueJobs(t, s);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('leaves them out of the masked export, which still loads into a copy', async () => {
    const full = JSON.stringify((await exported('?full=true')).tables);
    const masked = await exported();
    for (const value of Object.values(who)) {
      expect(full).toContain(value);
      expect(JSON.stringify(masked.tables)).not.toContain(value);
    }
    const copy = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: copy, forkedFrom: s });
    await host.admin.activateScope(staff, t, copy);
    const res = await api.request(`/tenants/${t}/scopes/${copy}/restore`, { method: 'POST', headers, body: JSON.stringify(masked) });
    expect(res.status).toBe(200);
    expect(await host.jobRuns(t, copy)).toEqual([]);
  });

  it('writes [masked] for a connection’s text in the masked tenant export, and not in the full one', async () => {
    const said = { label: `${who.name} <${who.email}>`, externalAccountRef: who.email };
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'demo-vert', provider: 'scrive', ...said, scopes: [], secret: { token: 'x' } });
    await host.admin.recordConnectionUse(id, { ok: false, error: `refused for ${who.email}` });
    const connections = async (query = '') =>
      ((await (await api.request(`/tenants/${t}/export${query}`, { headers })).json()) as { connections: unknown[] }).connections;
    expect(await connections()).toMatchObject([{ id, label: '[masked]', externalAccountRef: '[masked]', lastError: '[masked]' }]);
    expect(await connections('?full=true')).toMatchObject([{ id, ...said, lastError: `refused for ${who.email}` }]);
  });

  it('empties the other platform cells that hold free text', async () => {
    const said = `about ${who.name}`;
    const table = (name: string, column: string) => ({
      name, ddl: `CREATE TABLE ${name} (id TEXT, ${column} TEXT)`, columns: ['id', column], rows: [['1', said], ['2', null]],
    });
    // The request journal is told by its name, or for an issuer's own by these columns.
    const journal = (name: string) => ({
      name, ddl: `CREATE TABLE ${name} (id, kind, payload, status, last_error, result, requested_at)`,
      columns: ['id', 'kind', 'payload', 'status', 'last_error', 'result', 'requested_at'],
      rows: [['1', null, null, 'failed', said, said, null]],
    });
    const input = [
      table('_substrat_platform_requests', 'result'),
      table('_substrat_platform_requests', 'last_error'),
      table('_substrat_deliveries', 'error'),
      table('_substrat_capabilities', 'label'),
      table('_substrat_attachments', 'filename'),
      table('_substrat_upload_links', 'filename'),
      table('_substrat_import_replays', 'row'),
      journal('_substrat_platform_requests'),
      journal('platform_request'),
    ];
    // Judged table by table as they went in: a masked dump may hold tables of its own besides.
    const masked = (await maskDump(input, await createPseudonymizer('salt'))).slice(0, input.length);
    expect(masked.map((x) => x.rows.map((r) => r[1]))).toEqual([
      [null, null], ['[masked]', null], ['[masked]', null], ['[masked]', null], ['[masked]', null], ['[masked]', null], [],
      ...Array(2).fill([null]),
    ]);
    expect(masked.slice(-2).map((x) => x.rows[0]!.slice(4, 6))).toEqual([['[masked]', null], ['[masked]', null]]);
  });
});
