import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import { heldManifest } from './held-manifest.js';
import { createWfpUploader, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { importSpellingWarning } from '../src/import-spellings.js';

/**
 * D-89 (row 14): a push whose version imports another app's event by naming that app
 * (`consumes[].from`) is answered with a warning naming each import and the contract use that
 * replaces it. It still publishes: the old spelling keeps working until a later release refuses it,
 * once no running version writes one (owner decision 2026-12-28).
 */
describe('the import spelling warning (D-89)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let api: ReturnType<typeof createControlPlaneApi>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-import-spelling-'));
    host = new SqliteScopeHost({ dir });
    const deployment = () => ({ exportScope: async () => [], databaseSize: async () => 1024 }) as unknown as VerticalClient;
    api = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      deployVertical: createWfpUploader({ accountId: 'acct', namespace: 'ns', apiToken: 'tok' }),
      resolveVerticalRef: async () => deployment(),
      resolveVerticalVersion: async () => deployment(),
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  const push = async (version: string, imports: object[]) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const fd = new FormData();
    fd.set(
      'manifest',
      JSON.stringify(
        await heldManifest({
          version,
          entry: 'worker.js',
          compatibilityDate: '2025-01-01',
          doClasses: ['ScopeDO'],
          bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
          digests: { manifest: `m-${version}`, permission: 'p1', migration: 'g1' },
          registry: { permissions: [], roles: [], entityGrants: [], imports },
        }),
      ),
    );
    fd.set('tenant', 'acme');
    fd.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
    const res = await api.request('/verticals/desk/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: fd });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { warnings?: string[] }).warnings;
  };

  it('names each import a push declares by its sender, and says nothing of a version that imports none', async () => {
    const warnings = await push('1.0.0', [{ from: 'acme/billing', type: 'invoice.paid', schemaVersion: 1, declaredBy: ['desk'] }]);
    expect(warnings).toEqual([importSpellingWarning([{ from: 'acme/billing', type: 'invoice.paid' }])]);
    expect(warnings![0]).toContain(`'invoice.paid' from 'acme/billing'`);
    expect(warnings![0]).toContain('events.uses');
    expect(await push('1.1.0', [])).toBeUndefined();
  });

  it('names five imports and counts the rest', () => {
    const imports = Array.from({ length: 7 }, (_, i) => ({ from: 'acme/billing', type: `e.${i}` }));
    const warning = importSpellingWarning(imports)!;
    expect(warning).toContain(`'e.4' from 'acme/billing' and 2 more`);
    expect(warning).not.toContain(`'e.5'`);
  });
});
