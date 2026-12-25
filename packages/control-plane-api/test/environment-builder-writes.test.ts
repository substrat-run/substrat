import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type AppEnvironmentView, type ScopeDumpTable } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { heldVersion } from './held-manifest.js';
import { NO_SERVICE_ACCOUNTS } from './no-service-accounts.js';

/**
 * #4482: an app's own builder changes a NAMED environment's settings, peer pairs, peer recordings and
 * connector recordings, and nothing else. The environment is judged from the directory's record, never
 * from the call: production, an environment whose preview holds a copy of production's data, and another
 * team's app are refused, and so is a push token, which is no person to put on the admin row.
 */
describe("an app's own builder writes a named environment (#4482)", () => {
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const BUILDER = 'x-test-builder';
  const acme = tenantId.parse(ulid());
  const beta = tenantId.parse(ulid());
  const person = platformActorId.parse(ulid());
  const pushActor = platformActorId.parse(ulid());
  const stranger = platformActorId.parse(ulid());
  const builders: Record<string, { actor: typeof person; tenantId: typeof acme; tenantSlug: string; person?: { id: string } }> = {
    person: { actor: person, tenantId: acme, tenantSlug: 'acme', person: { id: 'person-1' } },
    push: { actor: pushActor, tenantId: acme, tenantSlug: 'acme' },
    stranger: { actor: stranger, tenantId: beta, tenantSlug: 'beta', person: { id: 'person-2' } },
  };
  const APP = 'acme/desk';
  const prod = scopeId.parse(ulid());
  const staging = scopeId.parse(ulid());
  const copy = scopeId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const fakeVertical = {
    exportScope: async (): Promise<ScopeDumpTable[]> => [],
    ...NO_SERVICE_ACCOUNTS,
    restoreScope: async (_t: string, _s: string, tables: ScopeDumpTable[]) => ({ tables: tables.length }),
    deleteScope: async () => undefined,
    configureInstance: async () => ({ ok: true }),
  } as unknown as VerticalClient;

  const as = (who: string, path: string, method: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { [BUILDER]: who, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const base = (slug = 'desk') => `/verticals/${encodeURIComponent(slug)}/environments`;
  const recording = { version: 1, scrubbed: true, calls: [] };
  const connector = { version: 1, scrubbed: true, calls: [{ request: { method: 'GET', url: 'https://box.example/me', headers: {}, body: null }, response: { status: 200, headers: {}, body: null } }] };
  /** Each of the four routes' write and undo, at one environment of one app. */
  const writes = (env: string, slug?: string): [string, string, unknown?][] => [
    ['PUT', `${base(slug)}/${env}/settings/API_KEY`, { value: 'SECRET-builder' }],
    ['DELETE', `${base(slug)}/${env}/settings/API_KEY`],
    ['PUT', `${base(slug)}/${env}/peer-pairs/acme/ledger`, { environment: 'qa' }],
    ['DELETE', `${base(slug)}/${env}/peer-pairs/acme/ledger`],
    ['PUT', `${base(slug)}/${env}/peer-recordings/acme/ledger`, { recording }],
    ['DELETE', `${base(slug)}/${env}/peer-recordings/acme/ledger`],
    ['PUT', `${base(slug)}/${env}/connector-recordings/acme.box`, { recording: connector }],
    ['DELETE', `${base(slug)}/${env}/connector-recordings/acme.box`],
  ];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-environment-builder-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req: Request) => builders[req.headers.get(BUILDER) ?? ''] ?? null,
      verticals: { [APP]: fakeVertical },
      platformBaseDomains: ['global.substrat.run'],
      environmentPeerPairs: true,
    });
    await host.admin.createTenant(staff, { id: acme, slug: 'acme', name: 'acme' });
    await host.admin.createTenant(staff, { id: beta, slug: 'beta', name: 'beta' });
    await host.admin.registerVertical(staff, { slug: APP, name: 'desk', source: 'cli', ownerTenant: acme });
    const versionId = ulid();
    await host.admin.publishVersion(staff, await heldVersion({
      id: versionId, verticalSlug: APP, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      manifestJson: JSON.stringify({
        version: '1.0.0', entry: 'worker.ts', compatibilityDate: '2026-01-01',
        envSpec: [{ key: 'API_KEY', description: 'Credential', secret: true }],
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
      }),
    }));
    await host.admin.admitVersion(staff, versionId);
    await host.provisionScope(staff, { tenantId: acme, scopeId: prod, vertical: APP });
    await host.admin.activateScope(staff, acme, prod);
    // `staging` is a clean-room preview; `copy` is a preview forked from production, so it holds its data.
    for (const [scope, slug, forkedFrom] of [[staging, 'desk--staging', undefined], [copy, 'desk--copy', prod]] as const) {
      await host.provisionScope(staff, { tenantId: acme, scopeId: scope, vertical: APP, kind: 'preview', slug, ...(forkedFrom ? { forkedFrom } : {}) });
      await host.admin.activateScope(staff, acme, scope);
      await host.admin.bindScopeVersion(staff, acme, scope, versionId);
    }
    for (const name of ['staging', 'copy']) {
      expect((await app.request(base(APP), { method: 'POST', headers: asStaff, body: JSON.stringify({ name }) })).status).toBe(201);
    }
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lets the signed-in builder set and undo each of the four, audited under their name, and never answers the secret', async () => {
    for (const [method, path, body] of writes('staging')) {
      const res = await as('person', path, method, body);
      expect([method, path, res.status]).toEqual([method, path, 200]);
      expect(await res.text()).not.toContain('SECRET-');
    }
    // Set again and left set, so the read below has a secret to keep to itself.
    expect((await as('person', `${base()}/staging/settings/API_KEY`, 'PUT', { value: 'SECRET-builder' })).status).toBe(200);
    const listed = await as('person', base(), 'GET');
    const text = await listed.text();
    expect(text).not.toContain('SECRET-');
    expect((JSON.parse(text) as AppEnvironmentView[]).find((e) => e.name === 'staging')).toMatchObject({ secrets: ['API_KEY'] });

    const actions = ['setEnvironmentSetting', 'setEnvironmentPeerPair', 'setEnvironmentPeerRecording', 'setEnvironmentConnectorRecording'];
    const rows = (await host.admin.auditLog(staff, { limit: 500 })).filter((r) => actions.includes(r.action));
    expect(new Set(rows.map((r) => r.action))).toEqual(new Set(actions));
    expect(new Set(rows.map((r) => r.actor))).toEqual(new Set([person]));
    expect(JSON.stringify(rows)).not.toContain('SECRET-');
  });

  it('refuses production, an environment that holds a copy of production, a push token and another team', async () => {
    const before = (await host.admin.auditLog(staff, { limit: 500 })).length;
    for (const [who, env, slug, status] of [
      ['person', 'prod', undefined, 404],
      ['person', 'copy', undefined, 403],
      ['push', 'staging', undefined, 403],
      ['stranger', 'staging', APP, 404],
    ] as const) {
      for (const [method, path, body] of writes(env, slug)) {
        const res = await as(who, path, method, body);
        expect([who, method, path, res.status]).toEqual([who, method, path, status]);
      }
    }
    expect((await host.admin.auditLog(staff, { limit: 500 })).length).toBe(before);
    expect(await (await as('person', `${base()}/copy/settings/API_KEY`, 'DELETE')).text()).toContain("copy of production's data");
    expect(await (await as('push', `${base()}/staging/settings/API_KEY`, 'DELETE')).text()).toContain('substrat login');
    // Staff keep the door they had, the copy included.
    expect((await app.request(`${base(APP)}/copy/peer-pairs/acme/ledger`, { method: 'PUT', headers: asStaff, body: JSON.stringify({ environment: 'qa' }) })).status).toBe(200);
  });
});
