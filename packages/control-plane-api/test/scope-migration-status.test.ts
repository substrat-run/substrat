/**
 * How far one scope has migrated, asked of its app when a page opens: the app's journal against the
 * list the running version was pushed with. The rule under test is that "all applied" is only said
 * when both halves are established; everything else is unknown, with its reason.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { migrationDigestOf, platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { UNSAFE_devPlatformActorAuth, VerticalClient } from '../src/index.js';
import { MIGRATION_STATUS_DEADLINE_MS, scopeMigrationStatus } from '../src/scope-migration-status.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';

const staff = platformActorId.parse(ulid());
const auth = { 'x-platform-actor': staff };

const DECLARED = [
  { moduleId: '@test/notes', version: '0001-init', sql: 'CREATE TABLE notes (id TEXT)' },
  { moduleId: '@test/notes', version: '0002-title', sql: 'ALTER TABLE notes ADD title TEXT' },
  { moduleId: '@test/tags', version: '0001-init', sql: 'CREATE TABLE tags (id TEXT)' },
];
const journalOf = (entries: { moduleId: string; version: string }[]) =>
  Response.json(entries.map(({ moduleId, version }) => ({ moduleId, version, appliedAt: null })));

describe('a scope’s migration status', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const t1 = tenantId.parse(ulid());
  const t2 = tenantId.parse(ulid());
  /** What the app answers its journal read with, per test. */
  let answer: () => Response | Promise<Response>;
  const asked: string[] = [];
  const client = new VerticalClient({
    platformSecret: 'test-secret',
    fetch: async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return answer();
    },
  });
  let listed: ScopeId;
  let unlisted: ScopeId;
  let unbound: ScopeId;

  const scopeOn = async (versionId: string | null) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: 'notes' });
    await host.admin.activateScope(staff, t1, s);
    if (versionId) await host.admin.bindScopeVersion(staff, t1, s, versionId);
    return s;
  };
  /** A directory row in a state no door of this host writes. */
  const plant = (column: 'vertical' | 'scope_type', value: string, s: ScopeId) =>
    (host as unknown as { directory: { prepare(q: string): { run(...args: unknown[]): void } } }).directory
      .prepare(`UPDATE scopes SET ${column} = ? WHERE scope_id = ?`)
      .run(value, s);
  const publish = async (label: string, migrations: typeof DECLARED | null, slug = 'notes', registry?: object) => {
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: slug,
      version: label,
      manifestDigest: `m-${label}`,
      permissionDigest: 'p',
      migrationDigest: await migrationDigestOf({ doClasses: [], migrations: migrations ?? [] }),
      deploymentRef: null,
      ...(migrations ? { manifestJson: JSON.stringify({ migrations, ...(registry ? { registry } : {}) }) } : {}),
    });
    await host.admin.admitVersion(staff, id);
    return id;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-migration-status-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t1, name: 'Acme', slug: 'acme' });
    await host.admin.createTenant(staff, { id: t2, name: 'Other', slug: 'other' });
    await host.admin.registerVertical(staff, { slug: 'notes', name: 'Notes', source: 'builtin' });
    listed = await scopeOn(await publish('1.4.0', DECLARED));
    unlisted = await scopeOn(await publish('0.9.0', null));
    unbound = await scopeOn(null);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const delegated = () =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVerticalVersion: async () => client,
      // Short, for the app that never answers.
      migrationStatusDeadlineMs: 50,
    });
  const read = async (app: ReturnType<typeof delegated>, s: ScopeId) => {
    const res = await app.request(`/tenants/${t1}/scopes/${s}/migration-status`, { headers: auth });
    expect(res.status).toBe(200);
    return res.json();
  };

  it('counts the version’s list against the journal, and names what is not recorded in run order', async () => {
    const app = delegated();
    // An entry the list no longer holds counts for nothing, either way.
    answer = () => journalOf([...DECLARED, { moduleId: '@test/gone', version: '0001-init' }]);
    expect(await read(app, listed)).toMatchObject({ known: true, version: '1.4.0', applied: 3, total: 3, missing: [] });
    expect(asked.at(-1)).toContain(`/internal/migrations?scopeId=${listed}`);

    // The same version string under another module is another migration.
    answer = () => journalOf([DECLARED[0]!]);
    expect(await read(app, listed)).toMatchObject({
      applied: 1,
      total: 3,
      missing: [
        { moduleId: '@test/notes', version: '0002-title' },
        { moduleId: '@test/tags', version: '0001-init' },
      ],
    });
  });

  it.each([
    ['never answers', () => new Promise<Response>(() => {}), 'app-no-answer'],
    ['cannot be reached', () => Promise.reject(new Error('dispatch failed')), 'app-no-answer'],
    ['refuses', () => Response.json({ error: 'unknown scope' }, { status: 404 }), 'app-refused'],
    ['fails', () => new Response('boom', { status: 500 }), 'app-refused'],
  ])('is unknown when the app %s', async (_, respond, reason) => {
    answer = respond;
    expect(await read(delegated(), listed)).toEqual({ known: false, reason });
  });

  it('is unknown, without asking the app, when there is nothing to compare its answer with', async () => {
    const app = delegated();
    answer = () => journalOf([]);
    const before = asked.length;
    expect(await read(app, unlisted)).toEqual({ known: false, reason: 'no-migration-list' });
    expect(await read(app, unbound)).toEqual({ known: false, reason: 'no-deployment' });
    // Reached by the slug alone: the platform cannot name the version that deployment runs.
    const bySlug = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { notes: client } });
    expect(await read(bySlug, listed)).toEqual({ known: false, reason: 'version-unnamed' });
    expect(asked.length).toBe(before);
  });

  it.each(['bound version', 'serving script'])(
    'reads the registry under the prefixed id for a scope naming it bare, reached by the %s (#417)',
    async (rung) => {
      const name = `todo-${rung.split(' ')[0]}`;
      const slug = `acme/${name}`;
      await host.admin.registerVertical(staff, { slug, name: 'Todo', source: 'cli', ownerTenant: t1 });
      const versionId = await publish('2.0.0', DECLARED, slug);
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: name });
      await host.admin.activateScope(staff, t1, s);
      await host.admin.bindScopeVersion(staff, t1, s, versionId);
      if (rung === 'serving script') {
        await host.admin.setVerticalServing(staff, slug, { ref: name, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' });
        await host.admin.setScopeServingRef(staff, t1, s, name);
      }
      // A bind writes the registry id onto the row, so the bare spelling is planted: a row the
      // resolution ladder and the export walk both still answer for.
      plant('vertical', name, s);
      // As the worker's resolver does: a version resolves under its own slug and no other.
      const app = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        resolveVerticalVersion: async (asked, id) => (asked === slug && id === versionId ? client : undefined),
        resolveVerticalRef: async (ref) => (ref === name ? client : undefined),
      });
      answer = () => journalOf(DECLARED);
      expect(await read(app, s)).toMatchObject({ known: true, versionId, version: '2.0.0', applied: 3, total: 3 });
    },
  );

  // #2993: a scope runs only its type's modules, so another type's migrations are not owed to it.
  it.each([
    ['home', 2],
    ['record', 1],
  ])('counts only the migrations a %s scope’s type runs', async (type, total) => {
    const versionId = await publish(`3.0.0-${type}`, DECLARED, 'notes', {
      scopeTypes: [
        { name: 'home', modules: ['@test/notes'] },
        { name: 'record', modules: ['@test/tags'] },
      ],
    });
    const s = await scopeOn(versionId);
    if (type !== 'home') plant('scope_type', type, s);
    const app = delegated();
    answer = () => journalOf([]);
    expect(await read(app, s)).toMatchObject({ known: true, applied: 0, total });
  });

  it.each([
    ['is no list', () => Response.json({})],
    ['holds no rows', () => Response.json([null])],
    ['holds a row without a module', () => Response.json([{ version: '0001-init' }])],
    ['is not JSON', () => new Response('<html>', { status: 200 })],
  ])('is unknown, not an error of ours, when the app’s journal %s', async (_, respond) => {
    answer = respond;
    expect(await read(delegated(), listed)).toEqual({ known: false, reason: 'app-refused' });
  });

  it('is read by a builder of the scope’s own tenant and nobody else’s', async () => {
    answer = () => journalOf(DECLARED);
    const as = (tenant: typeof t1, slug: string) =>
      createControlPlaneApi({
        host,
        authenticate: () => null,
        authenticateBuilder: () => ({ actor: staff, tenantId: tenant, tenantSlug: slug }),
        resolveVerticalVersion: async () => client,
      }).request(`/tenants/${t1}/scopes/${listed}/migration-status`);
    expect((await as(t1, 'acme')).status).toBe(200);
    expect((await as(t2, 'other')).status).toBe(404);
  });

  // The serving-script rung, against the function: the pointer is the only thing that names it.
  it.each([
    ['the pointer names the script', 'script-a', { known: true, applied: 3, total: 3 }],
    ['the pointer names another script', 'script-b', { known: false, reason: 'version-unnamed' }],
  ])('on a serving script where %s', async (_, ref, expected) => {
    answer = () => journalOf(DECLARED);
    const status = await scopeMigrationStatus(
      {
        verticalServing: async () => ({ ref, versionId: 'v-served' }) as never,
        versionMigrations: async () => DECLARED,
        versionManifest: async () => null,
        getVersion: async () => ({ version: '2.0.0' }) as never,
      },
      staff,
      { id: listed, vertical: 'notes', verticalVersionId: 'v-bound', servingRef: 'script-a' },
      { client, via: 'serving-script' },
    );
    expect(status).toMatchObject(expected);
  });

  it('gives the app five seconds by default', () => {
    expect(MIGRATION_STATUS_DEADLINE_MS).toBe(5_000);
  });
});
