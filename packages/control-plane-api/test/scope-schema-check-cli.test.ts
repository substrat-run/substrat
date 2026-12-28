// `scripts/scope-schema-check.mjs` as it is run: the command itself, against a control plane served
// over HTTP, for scopes a host of their own holds. One of them is loaded from a dump without objects.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { testOperations } from '@substrat-run/contract-tests';
import { migrationDigestOf, moduleId, moduleManifest, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { UNSAFE_allowAllChecker, ulid, type OperationHandler } from '@substrat-run/kernel';
import { UNSAFE_devPlatformActorAuth, VerticalClient } from '../src/index.js';
import { createControlPlaneApi } from './setup/build-fixtures.js';

const SCRIPT = fileURLToPath(new URL('../../../scripts/scope-schema-check.mjs', import.meta.url));
const SESSION = 'a-session-nobody-may-see';
const staff = platformActorId.parse(ulid());
const NOTES = moduleId.parse('@test/notes');
const TABLE = 'CREATE TABLE notes (id TEXT PRIMARY KEY, owner TEXT);';
const FIRST = { version: '0001', sql: `${TABLE} CREATE INDEX notes_owner ON notes (owner); CREATE UNIQUE INDEX notes_one ON notes (owner) WHERE id > 'm';` };
const LATER = [
  { version: '0002', sql: 'CREATE INDEX notes_later ON notes (id, owner); CREATE INDEX notes_brief ON notes (id);' },
  { version: '0003', sql: 'DROP INDEX notes_brief;' },
];
const LONG = { version: '0004', sql: `CREATE TABLE big (id TEXT); -- ${'x'.repeat(256 * 1024)}` };

describe('the scope schema check, run as a command', () => {
  const t = tenantId.parse(ulid());
  let dir: string;
  let directory: SqliteScopeHost;
  let server: Server;
  let cp: string;
  /** Which host answers for a scope, standing in for the app's own deployment. */
  const appOf = new Map<string, SqliteScopeHost>();
  const apps: SqliteScopeHost[] = [];
  let down = false;
  const scopes = {} as Record<'healthy' | 'loaded' | 'other' | 'long', string>;

  const app = (name: string, migrations: { version: string; sql: string }[]) => {
    const host = new SqliteScopeHost({ dir: join(dir, name), checker: UNSAFE_allowAllChecker });
    host.registerModule({
      manifest: moduleManifest.parse({
        id: NOTES, version: '1.0.0', kernelContract: '^0.0.1', permissions: [], events: { emits: [], consumes: [] },
        migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [], entitlementKey: 'notes',
      }),
      migrations,
      ...testOperations({ 'notes/look': (async () => null) as OperationHandler<never, unknown> }),
    });
    apps.push(host);
    return host;
  };
  const publish = async (migrations: { version: string; sql: string }[]) => {
    const id = ulid();
    const stored = migrations.map((m) => ({ moduleId: NOTES, ...m }));
    await directory.admin.publishVersion(staff, {
      id, verticalSlug: 'notes', version: `1.0.${id.toLowerCase()}`, manifestDigest: id, permissionDigest: 'p', deploymentRef: null,
      migrationDigest: await migrationDigestOf({ doClasses: [], migrations: stored }), manifestJson: JSON.stringify({ migrations: stored }),
    });
    await directory.admin.admitVersion(staff, id);
    return id;
  };
  const scopeOn = async (version: string) => {
    const s = scopeId.parse(ulid());
    await directory.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'notes' });
    await directory.admin.activateScope(staff, t, s);
    await directory.admin.bindScopeVersion(staff, t, s, version);
    return s;
  };
  const holds = async (host: SqliteScopeHost, s: string) => {
    const existing = await host.admin.getTenant(staff, t);
    if (!existing) {
      await host.admin.createTenant(staff, { id: t, name: 'Acme', slug: 'acme' });
      await host.admin.grantEntitlement(staff, t, 'notes');
    }
    const id = scopeId.parse(s);
    if (!(await host.admin.getScopeRecord(staff, t, id))) {
      await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical: 'notes' });
      await host.admin.activateScope(staff, t, id);
    }
    // A wake, which runs what the journal does not name.
    await (await host.getScope(principalId.parse(ulid()), t, id)).invoke('notes/look' as never, {});
    appOf.set(s, host);
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-schema-cli-'));
    mkdirSync(join(dir, '.substrat'));
    directory = new SqliteScopeHost({ dir: join(dir, 'directory') });
    await directory.admin.createTenant(staff, { id: t, name: 'Acme', slug: 'acme' });
    await directory.admin.registerVertical(staff, { slug: 'notes', name: 'Notes', source: 'builtin' });
    const version = await publish([FIRST, ...LATER]);
    scopes.healthy = await scopeOn(version);
    scopes.loaded = await scopeOn(version);
    scopes.other = await scopeOn(version);
    scopes.long = await scopeOn(await publish([FIRST, ...LATER, LONG]));

    const whole = app('whole', [FIRST, ...LATER]);
    await holds(whole, scopes.healthy);
    await holds(whole, scopes.long);
    // Its first migration never made the index the version says it did: a cause no load explains.
    await holds(app('other', [{ version: '0001', sql: FIRST.sql.replace(/CREATE INDEX notes_owner[^;]*;/, '') }, ...LATER]), scopes.other);
    // Loaded from a dump without objects after its first migration, then migrated on.
    const early = app('loaded', [FIRST]);
    await holds(early, scopes.loaded);
    const s = scopeId.parse(scopes.loaded);
    const dump = await early.admin.exportScope(staff, t, s);
    const bare = { ...dump, tables: dump.tables.map(({ objects: _, ...table }) => table) };
    // Such a load is refused now unless a person accepts the loss (`loadSchemaLoss`): the fixture does.
    await early.restoreScope(staff, t, s, bare, { acceptSchemaLoss: { reason: 'a load from before objects were carried' } });
    await directory.restoreScope(staff, t, s, { ...bare, tables: [] });
    await early.close();
    const migrated = app('loaded', [FIRST, ...LATER]);
    await holds(migrated, scopes.loaded);

    const api = createControlPlaneApi({
      host: directory,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVerticalVersion: async () =>
        new VerticalClient({
          platformSecret: 'test-secret',
          fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const asked = Object.values(scopes).find((id) => url.includes(id) || String(init?.body).includes(id))!;
            const host = appOf.get(asked)!;
            if (url.includes('/internal/migrations')) return Response.json(await host.admin.scopeAppliedMigrations(staff, t, scopeId.parse(asked)));
            const { sql } = JSON.parse(String(init?.body)) as { sql: string };
            return Response.json(await host.admin.queryScope(staff, t, scopeId.parse(asked), { sql }));
          },
        }),
    });
    server = createServer((req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const signedIn = req.headers.authorization === `Bearer ${SESSION}` && !req.headers['x-service-token'];
        // A plane that quotes the request back, to see that the command does not print it on.
        const answer = down || !signedIn
          ? Response.json({ detail: `refused ${req.headers.authorization}` }, { status: down ? 503 : 401 })
          : await api.request(req.url!.replace(/^\/api/, ''), {
              method: req.method!,
              headers: { 'x-platform-actor': staff, 'content-type': 'application/json' },
              ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
            });
        res.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text());
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cp = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    for (const host of [directory, ...apps]) await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const signIn = (login: object) =>
    writeFileSync(join(dir, '.substrat', 'config.json'), JSON.stringify({ environments: { [cp]: { controlPlaneUrl: `${cp}/api`, ...login } } }));
  beforeEach(() => {
    down = false;
    signIn({ bearerToken: SESSION });
  });

  // These loads happen now, so the time before which a dump carried no indexes is moved past them.
  const run = (...args: string[]) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      const env = { PATH: process.env.PATH, HOME: dir };
      execFile(process.execPath, [SCRIPT, ...args], { env }, (error, stdout, stderr) => {
        expect(stdout + stderr).not.toContain(SESSION);
        expect(stdout + stderr).not.toMatch(/create (unique )?(index|table)/i);
        resolve({ code: error ? Number(error.code) : 0, out: stdout + stderr });
      });
    });
  const one = (scope: string) => run('--cp', cp, '--tenant', t, '--scope', scope, '--loads-before', '2100-01-01T00:00:00Z');
  const listOf = (name: string, ...ids: string[]) => {
    const file = join(dir, name);
    writeFileSync(file, `# scopes\n${ids.map((s) => `${t} ${s}`).join('\n')}\n`);
    return file;
  };

  it('reports nothing for a healthy scope, one index a later migration drops on purpose included', async () => {
    const { code, out } = await one(scopes.healthy);
    expect(code).toBe(0);
    expect(out).toContain('Missing: 0\nDifferent: 0\nExtra: 0');
    expect(out).toContain('The two answers AGREE.');
    expect(out).not.toContain('notes_brief');
  });

  it('names what a load from a dump without objects removed, and the log foretells the same', async () => {
    const { code, out } = await one(scopes.loaded);
    expect(code).toBe(1);
    expect(out).toContain('Missing: 2\n  unique index  notes_one  on notes\n  index  notes_owner  on notes\nDifferent: 0\nExtra: 0');
    expect(out).toMatch(/Last load without indexes: restoreScope at .*, of a dump taken at .*\n.*missing should be: 2\nThe two answers AGREE\./);
  });

  it('says the answers differ where no load explains what is missing', async () => {
    const { code, out } = await one(scopes.other);
    expect(code).toBe(1);
    expect(out).toContain('The two answers DIFFER, so that load is not the only cause.\nMissing, and not explained by it: 1\n  index  notes_owner');
  });

  it('counts a scope over the limit as NOT CHECKED, and goes on where it stopped', async () => {
    const list = listOf('all', scopes.healthy, scopes.long, scopes.loaded);
    const first = await run('--cp', cp, '--list', list);
    expect(first.code).toBe(1);
    expect(first.out).toContain('NOT CHECKED: over the limit: the control plane shows only part of this version’s 4 migrations');
    expect(first.out).toContain('Healthy: 1\nLacking: 1\nNOT CHECKED: 1\nNot reached: 0');
    const kept = readFileSync(`${list}.done`, 'utf8');
    down = true; // nothing is asked again
    const again = await run('--cp', cp, '--list', list);
    expect(again).toMatchObject({ code: 1, out: expect.stringContaining('3 done before') });
    expect(again.out).toContain('Healthy: 1\nLacking: 1\nNOT CHECKED: 1\nNot reached: 0');
    expect(readFileSync(`${list}.done`, 'utf8')).toBe(kept);
  });

  it('stops after three failures in a row, and asks those again the next time', async () => {
    const list = listOf('failing', scopes.healthy, scopes.loaded, scopes.other, scopes.long);
    down = true;
    const stopped = await run('--cp', cp, '--list', list);
    expect(stopped.code).toBe(4);
    expect(stopped.out).toContain('the scope: 503 (refused Bearer [credential])');
    expect(stopped.out).toContain('Healthy: 0\nLacking: 0\nNOT CHECKED: 3, of which 3 because a request failed\nNot reached: 1');
    expect(existsSync(`${list}.done`)).toBe(false);
    down = false;
    expect((await run('--cp', cp, '--list', list)).out).toContain('Healthy: 1\nLacking: 2\nNOT CHECKED: 1\nNot reached: 0');
  });

  it.each([
    ['no control plane', () => ['--tenant', t, '--scope', scopes.healthy], /--cp is needed/],
    ['no scope', () => ['--cp', cp, '--tenant', t], /give --tenant and --scope, or --list/],
    ['a plain http one elsewhere', () => ['--cp', 'http://cp.example', '--tenant', t, '--scope', scopes.healthy], /https/],
    ['a sign-in for another one only', () => ['--cp', 'https://cp.example', '--tenant', t, '--scope', scopes.healthy], /no sign-in stored for https:\/\/cp\.example/],
  ])('does not start with %s', async (_, args, why) => {
    expect(await run(...args())).toMatchObject({ code: 2, out: expect.stringMatching(why) });
  });

  it('does not start on a stored service token', async () => {
    signIn({ serviceToken: 'a-machine-credential' });
    expect(await one(scopes.healthy)).toMatchObject({ code: 2, out: expect.stringContaining('no sign-in stored') });
  });
});
